/**
 * Write-once-Belegarchiv (Phase 16a, GoBD; Spec-Ruling R2/R3). Eine festgeschriebene
 * Rechnung wird beim ERSTEN Ausgabeweg (oder nachts durch den Scheduler) eingefroren:
 * CII einmal bauen, das PDF mit genau diesem CII rendern, UBL bauen, alle drei Dateien
 * unter `ARCHIVE_DIR` ablegen und in EINER Transaktion drei `ArchivedDocument`-Zeilen,
 * `Invoice.xmlHash` (nur wenn noch leer) und den ChangeLog-Eintrag `ARCHIVE` schreiben.
 * Danach liefert jeder Ausgabeweg ausschliesslich die archivierten Bytes
 * (`archive-read.ts#getArchivedInvoiceFile`). Entwuerfe werden nie archiviert.
 *
 * Nebenlaeufigkeit: zwei gleichzeitige Erstabrufe rendern beide; der Unique-Index
 * `(invoiceId, kind)` bzw. die Kette `(orgId, prevHash)` laesst genau einen gewinnen. Der
 * Verlierer loescht seine nicht referenzierten Dateien und gibt den Satz des Gewinners
 * zurueck. Ein reiner Kettenkonflikt (anderer ChangeLog-Schreiber, kein Satz vorhanden)
 * wird genau einmal wiederholt.
 *
 * Einzige Archiv-Schreibstelle an `Invoice` (neben den Zahlstand-Updates von recordPayment
 * und payment-reversal.ts): `xmlHash` per `updateMany({ where: { id, xmlHash: null } })` —
 * ein bereits gesetzter Hash bleibt.
 */
import { berlinYear } from "@/lib/berlin-time";
import { isChangeLogChainConflict } from "@/lib/chain-retry";
import { Prisma } from "@/generated/prisma/client";
import { dbInternal } from "@/lib/db";
import { appendChangeLog } from "@/domain/audit";
import { ArchiveTamperedError, InvalidOperationError, NotFoundError } from "@/domain/errors";
import { onArchiveTampered } from "@/domain/notifications/hooks";
import { describeError } from "@/lib/safe-error";
import { loadPdfTheme } from "@/domain/settings/theme";
import { invoiceTypeToLayoutDocType } from "@/domain/settings/layout";
import { loadEInvoiceData } from "@/lib/einvoice/load";
import { buildFacturXCII } from "@/lib/einvoice/cii";
import { buildXRechnungUBL } from "@/lib/einvoice/xrechnung";
import { renderZugferdPdf } from "@/lib/einvoice/zugferd";
import { removeArchiveFile, sha256Hex, writeArchiveFile } from "@/lib/archive/storage";

export type ArchiveKind = "PDF" | "CII" | "UBL";
export type ArchiveSource = "OUTPUT" | "SCHEDULER";

export interface ArchivedEntry {
  path: string;
  sha256: string;
  source: string;
  createdAt: Date;
}

export type ArchivedSet = Record<ArchiveKind, ArchivedEntry>;

export const ARCHIVE_KINDS: readonly ArchiveKind[] = ["PDF", "CII", "UBL"];

const EXTENSIONS: Record<ArchiveKind, string> = { PDF: "pdf", CII: "cii.xml", UBL: "ubl.xml" };

const ARCHIVE_EPOCH_KEY = "archive-epoch";

function isArchiveKind(kind: string): kind is ArchiveKind {
  return (ARCHIVE_KINDS as readonly string[]).includes(kind);
}

function isUniqueConflict(e: unknown): boolean {
  return e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002";
}

function safeFileStem(number: string): string {
  return number.replace(/[^A-Za-z0-9._-]/g, "_");
}

/**
 * Liest den vollstaendigen Archivsatz; `null`, wenn keine Zeile existiert. Ein nur teilweise
 * vorhandener Satz bedeutet geloeschte oder manipulierte Zeilen: Pflicht-Alarm
 * `ARCHIVE_TAMPERED` und `ArchiveTamperedError` (nie Neuerzeugung).
 */
async function loadArchivedSet(orgId: string, invoiceId: string): Promise<ArchivedSet | null> {
  const rows = await dbInternal.archivedDocument.findMany({
    where: { invoiceId },
    select: { kind: true, path: true, sha256: true, source: true, createdAt: true },
  });
  if (rows.length === 0) return null;
  const set: Partial<ArchivedSet> = {};
  for (const r of rows) {
    if (isArchiveKind(r.kind)) set[r.kind] = { path: r.path, sha256: r.sha256, source: r.source, createdAt: r.createdAt };
  }
  const missing = ARCHIVE_KINDS.filter((k) => !set[k]);
  const firstMissing = missing[0];
  if (firstMissing) {
    await onArchiveTampered(orgId, { invoiceId, kind: firstMissing });
    throw new ArchiveTamperedError(invoiceId, firstMissing, "incomplete");
  }
  return set as ArchivedSet;
}

interface RenderedFile {
  kind: ArchiveKind;
  path: string;
  sha256: string;
  bytes: Buffer;
  /** true, wenn dieser Aufruf die Datei neu angelegt hat (sonst lag sie schon vor). */
  created: boolean;
}

async function resolveSource(finalizedAt: Date | null, issueDate: Date, requested: ArchiveSource): Promise<string> {
  const marker = await dbInternal.systemMarker.findUnique({ where: { key: ARCHIVE_EPOCH_KEY }, select: { at: true } });
  const fixedAt = finalizedAt ?? issueDate;
  if (marker && fixedAt.getTime() < marker.at.getTime()) return "BACKFILL";
  return requested;
}

/**
 * Nur im P2002-Fall mit gelesenem Gewinner-Satz: raeumt die Dateien des Verlierers auf —
 * geloescht wird nur, was dieser Aufruf selbst neu angelegt hat (`created`) und was der
 * Gewinner-Satz nicht referenziert. CII/UBL sind deterministisch und liegen beim Gewinner oft unter demselben
 * Pfad — eine bereits vorhandene Datei gehoert dann einem anderen Aufruf.
 */
async function removeUnreferenced(files: RenderedFile[], keep: ArchivedSet): Promise<void> {
  const kept = new Set(ARCHIVE_KINDS.map((k) => keep[k].path));
  for (const f of files) {
    if (!f.created || kept.has(f.path)) continue;
    try {
      await removeArchiveFile(f.path);
    } catch (e) {
      console.error("archive: verwaiste Datei konnte nicht entfernt werden", f.path, e);
    }
  }
}

/**
 * Fehlerpfad ohne committeten Gewinner-Satz: nur protokollieren (ohne rohen Fehlertext) und den
 * Fehler weiterreichen. Die Benachrichtigung `ARCHIVE_FAILED` kommt erst vom Nachlauf, wenn
 * der Beleg nach 60 Minuten noch nicht archiviert ist (`archive-job`): der Anfragepfad und
 * der erste Nachlauf heilen die meisten Fehler selbst. Bewusst KEIN Loeschen (Koordinator-Ruling):
 * ein paralleler Aufruf koennte denselben deterministischen Pfad gerade committen — eine
 * verwaiste Datei ist harmlos, eine geloeschte referenzierte waere ein GoBD-Verlust.
 */
async function failArchive(invoiceId: string, e: unknown): Promise<never> {
  console.error("archive: Archivierung fehlgeschlagen", invoiceId, describeError(e));
  throw e;
}

/**
 * Stellt sicher, dass die festgeschriebene Rechnung der Organisation archiviert ist, und
 * liefert den Satz. Wirft `NotFoundError` (unbekannte ID oder fremde Organisation),
 * `InvalidOperationError` (Entwurf); Render-, Ablage- und Transaktionsfehler werden protokolliert
 * und weitergereicht (Alarm `ARCHIVE_FAILED` erst im Nachlauf nach 60 min); dabei bleiben geschriebene Dateien liegen.
 */
export async function ensureInvoiceArchive(orgId: string, invoiceId: string, source: ArchiveSource, now: Date = new Date()): Promise<ArchivedSet> {
  const ref = await dbInternal.invoice.findUnique({ where: { id: invoiceId }, select: { orgId: true, status: true, number: true } });
  if (!ref || ref.orgId !== orgId) throw new NotFoundError("Rechnung nicht gefunden.");
  if (ref.status === "DRAFT" || !ref.number) {
    throw new InvalidOperationError("Entwuerfe werden nicht archiviert. Zuerst finalisieren.");
  }

  const existing = await loadArchivedSet(orgId, invoiceId);
  if (existing) return existing;

  // Kein Archivsatz, aber die Kette traegt bereits ein ARCHIVE: die Zeilen wurden an der
  // Anwendung vorbei geloescht. Nie still neu rendern (GoBD) — Pflicht-Alarm und 500.
  const archivedBefore = await dbInternal.changeLog.findFirst({
    where: { orgId, entity: "INVOICE", entityId: invoiceId, action: "ARCHIVE" },
    select: { id: true },
  });
  if (archivedBefore) {
    await onArchiveTampered(orgId, { invoiceId, kind: "PDF" });
    throw new ArchiveTamperedError(invoiceId, "PDF", "record-missing");
  }

  const loaded = await loadEInvoiceData(invoiceId);
  if (!loaded) throw new NotFoundError("Rechnung nicht gefunden.");
  const { invoice, data } = loaded;
  const number = invoice.number ?? ref.number;

  const files: RenderedFile[] = [];
  try {
    const theme = await loadPdfTheme(orgId, invoice.printOptionsJson, invoiceTypeToLayoutDocType(invoice.type), { issued: true });
    const cii = buildFacturXCII(data);
    const ubl = buildXRechnungUBL(data);
    const pdf = await renderZugferdPdf(data, theme, cii);
    const dir = `${orgId}/${berlinYear(invoice.issueDate)}`;
    const stem = safeFileStem(number);
    const parts: Array<[ArchiveKind, Buffer]> = [
      ["PDF", pdf],
      ["CII", Buffer.from(cii, "utf8")],
      ["UBL", Buffer.from(ubl, "utf8")],
    ];
    for (const [kind, bytes] of parts) {
      const sha256 = sha256Hex(bytes);
      const file: RenderedFile = { kind, bytes, sha256, path: `${dir}/${stem}-${sha256.slice(0, 12)}.${EXTENSIONS[kind]}`, created: false };
      files.push(file);
      file.created = await writeArchiveFile(file.path, bytes);
    }
  } catch (e) {
    return failArchive(invoiceId, e);
  }

  const effectiveSource = await resolveSource(invoice.finalizedAt, invoice.issueDate, source);
  const byKind = Object.fromEntries(files.map((f) => [f.kind, f])) as Record<ArchiveKind, RenderedFile>;
  const xmlHash = invoice.xmlFormat === "ZUGFERD" ? byKind.CII.sha256 : byKind.UBL.sha256;

  for (let attempt = 0; ; attempt++) {
    try {
      await dbInternal.$transaction(async (tx) => {
        for (const f of files) {
          await tx.archivedDocument.create({
            data: { invoiceId, kind: f.kind, path: f.path, sha256: f.sha256, source: effectiveSource, createdAt: now },
            select: { id: true },
          });
        }
        await tx.invoice.updateMany({ where: { id: invoiceId, xmlHash: null }, data: { xmlHash } });
        await appendChangeLog(tx, {
          orgId,
          entity: "INVOICE",
          entityId: invoiceId,
          action: "ARCHIVE",
          actor: "system",
          at: now,
          diff: { pdf: byKind.PDF.sha256, cii: byKind.CII.sha256, ubl: byKind.UBL.sha256, source: effectiveSource },
        });
      });
      return {
        PDF: { path: byKind.PDF.path, sha256: byKind.PDF.sha256, source: effectiveSource, createdAt: now },
        CII: { path: byKind.CII.path, sha256: byKind.CII.sha256, source: effectiveSource, createdAt: now },
        UBL: { path: byKind.UBL.path, sha256: byKind.UBL.sha256, source: effectiveSource, createdAt: now },
      };
    } catch (e) {
      if (!isUniqueConflict(e)) return failArchive(invoiceId, e);
      // Gewinner-Satz nicht sicher lesbar (z. B. unvollstaendig) -> nichts loeschen, Fehler melden.
      let winner: ArchivedSet | null;
      try {
        winner = await loadArchivedSet(orgId, invoiceId);
      } catch (readErr) {
        if (readErr instanceof ArchiveTamperedError) throw readErr;
        return failArchive(invoiceId, readErr);
      }
      if (winner) {
        await removeUnreferenced(files, winner);
        return winner;
      }
      // Kettenkonflikt mit einem anderen ChangeLog-Schreiber, noch kein Satz: begrenzt mit Wartezeit wiederholen (Satz wird je Runde neu geprueft).
      if (attempt >= 5 || !isChangeLogChainConflict(e)) return failArchive(invoiceId, e);
      await new Promise((r) => setTimeout(r, 5 + Math.random() * 35 * (attempt + 1)));
    }
  }
}
