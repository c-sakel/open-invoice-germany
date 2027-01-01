/**
 * Beleganhaenge (Phase 4b, Lastenheft §38): Anlage/Entfernung/Auflistung, jeweils
 * org- UND belegzugehoerigkeits-geprueft (assertDocExists, src/domain/relations.ts).
 *
 * Ein Anhang an einem festgeschriebenen Beleg ist Unterlage zu diesem Beleg: Entfernen blendet ihn nur aus
 * (`removedAt`), die Datei bleibt aufbewahrt und fuer den Inhaber lesbar. An Entwuerfen, Abos und an der Kundenkarte
 * wird wirklich geloescht. Hinzufuegen, Entfernen, Loeschen und Zurueckholen stehen im Aenderungsprotokoll.
 *
 * Datei-IO (storeFile) laeuft bewusst AUSSERHALB der Prisma-Transaktion — analog
 * sendDocumentEmail (kein Netz-/Dateisystemaufruf innerhalb einer SQLite-Sperre).
 */
import { Prisma } from "@/generated/prisma/client";
import { dbInternal } from "@/lib/db";
import { appendChangeLog } from "@/domain/audit";
import { logActivity, type ActivityEntityType } from "@/domain/activity/log";
import { assertDocExists, RelationError } from "@/domain/relations";
import { NotFoundError } from "@/domain/errors";
import { attachmentUploadSchema, DocRefType } from "@/schemas";
import { storeFile, readFile, deleteFileIfUnreferenced } from "@/lib/attachments/storage";
import { MAX_ATTACHMENT_TOTAL_BYTES_PER_DOC } from "@/lib/attachments/mime";
import { z } from "zod";
import type { DocumentAttachment } from "@/generated/prisma/client";
import { recordedTx } from "@/domain/audit/record";
import { isChangeLogChainConflict } from "@/lib/chain-retry";

/** Belegtypen plus `CUSTOMER` (Dateien an der Kundenkarte). REST, MCP, Tags und E-Mail kennen nur die Belegtypen. */
export const AttachmentDocType = z.enum([...DocRefType.options, "CUSTOMER"]);
export type AttachmentDocType = z.infer<typeof AttachmentDocType>;

type Db = Prisma.TransactionClient | typeof dbInternal;

async function assertOwner(orgId: string, docType: AttachmentDocType, docId: string): Promise<void> {
  if (docType !== "CUSTOMER") return assertDocExists(dbInternal, orgId, docType, docId);
  const customer = await dbInternal.customer.findFirst({ where: { id: docId, orgId }, select: { id: true } });
  if (!customer) throw new RelationError("Kunde nicht gefunden.");
}

/** Ist der Beleg festgeschrieben, ausgestellt oder verschickt? Dann bleiben seine Anhaenge aufbewahrt. */
async function keepsAttachments(db: Db, orgId: string, docType: AttachmentDocType, docId: string): Promise<boolean> {
  const where = { where: { id: docId, orgId }, select: { status: true } } as const;
  // Ohne Beleg (verworfener Entwurf) gibt es nichts, wozu die Datei gehoert.
  const issued = (row: { status: string } | null): boolean => row !== null && row.status !== "DRAFT";
  switch (docType) {
    case "INVOICE":
      return issued(await db.invoice.findFirst(where));
    case "QUOTE":
      return issued(await db.quote.findFirst(where));
    case "DELIVERY_NOTE":
      return issued(await db.deliveryNote.findFirst(where));
    case "DUNNING":
      return true;
    case "RECURRING":
    case "CUSTOMER":
      return false;
  }
}

/** DUNNING ist kein ActivityLog-Entitaetstyp (INVOICE|QUOTE|DELIVERY_NOTE|CUSTOMER|
 *  RECURRING) — Anhang-Aktivitaet an einer Mahnung wird deshalb nicht protokolliert. */
function activityEntityTypeFor(docType: AttachmentDocType): ActivityEntityType | null {
  return docType === "DUNNING" ? null : docType;
}

export interface AddAttachmentFile {
  filename: string;
  mime: string;
  buffer: Buffer;
}

export interface AttachmentForSend {
  filename: string;
  contentType: string;
  content: Buffer;
}

/**
 * Fuegt einem Beleg einen Anhang hinzu. Prueft Belegzugehoerigkeit (org+doc), Whitelist/
 * Groesse (Zod, attachmentUploadSchema), das 50-MB-Limit je Beleg und (ueber storeFile)
 * Magic-Bytes + Dateiendung. Dedup per SHA-256: existiert fuer DIESEN Beleg bereits ein
 * Anhang mit identischem Inhalt, wird die bestehende Zeile unveraendert zurueckgegeben
 * (idempotent, kein zweiter ChangeLog-Eintrag) statt die Unique-Constraint zu verletzen.
 */
export async function addAttachment(
  orgId: string,
  docType: AttachmentDocType,
  docId: string,
  file: AddAttachmentFile,
  actor: string,
): Promise<DocumentAttachment> {
  await assertOwner(orgId, docType, docId);

  const parsed = attachmentUploadSchema.parse({ filename: file.filename, mime: file.mime, sizeBytes: file.buffer.length });

  const existing = await dbInternal.documentAttachment.findMany({ where: { orgId, docType, docId } });
  const existingTotal = existing.reduce((sum, a) => sum + (a.removedAt === null ? a.sizeBytes : 0), 0);
  if (existingTotal + parsed.sizeBytes > MAX_ATTACHMENT_TOTAL_BYTES_PER_DOC) {
    throw new Error(`Anhänge überschreiten insgesamt ${MAX_ATTACHMENT_TOTAL_BYTES_PER_DOC / (1024 * 1024)} MB je Beleg.`);
  }

  // storeFile prueft Magic-Bytes/Endung und wirft AttachmentValidationError bei Ablehnung.
  const stored = await storeFile(orgId, file.buffer, parsed.mime, parsed.filename);

  const dupe = existing.find((a) => a.sha256 === stored.sha256);
  if (dupe && dupe.removedAt === null) return dupe;

  const now = new Date();
  if (dupe) return restore(orgId, dupe, actor, now);
  // G4: zwei gleichzeitige Uploads desselben Inhalts fuer denselben Beleg koennen BEIDE
  // die obige find()-Pruefung ohne Treffer passieren (kein Row-Lock zwischen Lesen und
  // Schreiben) — der zweite create() verletzt dann die Unique-Constraint
  // (orgId, sha256, docType, docId). Statt den Fehler durchzureichen, wird idempotent
  // die inzwischen vom Gewinner angelegte Zeile geladen und zurueckgegeben (wie beim
  // regulaeren Dedup-Fall oben).
  try {
    return await recordedTx(orgId, async (tx) => {
      const row = await tx.documentAttachment.create({
        data: {
          orgId,
          docType,
          docId,
          filename: parsed.filename,
          mime: parsed.mime,
          sizeBytes: stored.sizeBytes,
          sha256: stored.sha256,
          storagePath: stored.storagePath,
          uploadedBy: actor,
        },
      });
      await log(tx, orgId, row, "ADD", "ATTACHMENT_ADDED", actor, now);
      return row;
    });
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002" && !isChangeLogChainConflict(e)) {
      const winner = await dbInternal.documentAttachment.findFirst({ where: { orgId, sha256: stored.sha256, docType, docId } });
      if (winner) return winner;
    }
    throw e;
  }
}

/** Dieselbe Datei wird noch einmal hochgeladen, nachdem sie entfernt wurde: der aufbewahrte Anhang gilt wieder. */
async function restore(orgId: string, row: DocumentAttachment, actor: string, now: Date): Promise<DocumentAttachment> {
  return recordedTx(orgId, async (tx) => {
    await tx.documentAttachment.updateMany({ where: { id: row.id, orgId }, data: { removedAt: null, removedBy: null } });
    await log(tx, orgId, row, "RESTORE", "ATTACHMENT_ADDED", actor, now);
    return { ...row, removedAt: null, removedBy: null };
  });
}

async function log(tx: Prisma.TransactionClient, orgId: string, row: DocumentAttachment, action: string, type: "ATTACHMENT_ADDED" | "ATTACHMENT_REMOVED", actor: string, at: Date): Promise<void> {
  const { docId, filename, sizeBytes, sha256 } = row;
  const docType = row.docType as AttachmentDocType;
  await appendChangeLog(tx, { orgId, entity: "ATTACHMENT", entityId: row.id, action, actor, at, diff: { filename, sizeBytes, sha256, docType, docId } });
  const entityType = activityEntityTypeFor(docType);
  if (entityType) await logActivity(tx, { orgId, entityType, entityId: docId, type, actor, at, data: { filename } });
}

/**
 * Entfernt einen Anhang. An einem festgeschriebenen Beleg wird er nur ausgeblendet (`kept: true`), sonst geloescht;
 * die physische Datei dann nur, wenn keine andere Zeile (auch ueber Belege und Organisationen hinweg) auf sie zeigt.
 */
export async function removeAttachment(orgId: string, docType: AttachmentDocType, docId: string, attachmentId: string, actor: string): Promise<{ kept: boolean }> {
  const row = await dbInternal.documentAttachment.findFirst({ where: { id: attachmentId, orgId, docType, docId, removedAt: null } });
  if (!row) throw new NotFoundError(`Anhang ${attachmentId} nicht gefunden.`);

  const now = new Date();
  const kept = await recordedTx(orgId, async (tx) => {
    const keep = await keepsAttachments(tx, orgId, docType, docId);
    if (keep) {
      const res = await tx.documentAttachment.updateMany({ where: { id: row.id, orgId, removedAt: null }, data: { removedAt: now, removedBy: actor } });
      if (res.count !== 1) throw new NotFoundError(`Anhang ${attachmentId} nicht gefunden.`);
    } else await tx.documentAttachment.delete({ where: { id: row.id } });
    await log(tx, orgId, row, keep ? "REMOVE" : "DELETE", "ATTACHMENT_REMOVED", actor, now);
    return keep;
  });
  if (kept) return { kept };

  await deleteFileIfUnreferenced(row.storagePath, async (storagePath) => {
    const count = await dbInternal.documentAttachment.count({ where: { storagePath } });
    return count > 0;
  });
  return { kept };
}

/** Listet die Anhaenge eines Belegs, org- und belegzugehoerigkeits-geprueft; entfernte stehen nicht dabei. */
export async function listAttachments(orgId: string, docType: AttachmentDocType, docId: string): Promise<DocumentAttachment[]> {
  await assertOwner(orgId, docType, docId);
  return dbInternal.documentAttachment.findMany({ where: { orgId, docType, docId, removedAt: null }, orderBy: { createdAt: "asc" } });
}

export interface AttachmentPanelData {
  initial: { id: string; filename: string; mime: string; sizeBytes: number }[];
  /** Entfernen blendet hier nur aus. */
  keepsFiles: boolean;
  /** Entfernte, aufbewahrte Dateien; nur fuer den Inhaber gefuellt. */
  removed: { id: string; filename: string; sizeBytes: number; removedAt: string }[];
}

/** Alles fuer den Kasten „Anhänge“ auf einer Belegseite. `showRemoved`: nur fuer den Inhaber (siehe `maySeeRemovedAttachments`). */
export async function attachmentPanelData(orgId: string, docType: AttachmentDocType, docId: string, showRemoved: boolean): Promise<AttachmentPanelData> {
  const [active, keepsFiles, removed] = await Promise.all([
    listAttachments(orgId, docType, docId),
    keepsAttachments(dbInternal, orgId, docType, docId),
    showRemoved ? dbInternal.documentAttachment.findMany({ where: { orgId, docType, docId, removedAt: { not: null } }, orderBy: { removedAt: "asc" } }) : [],
  ]);
  return {
    initial: active.map((a) => ({ id: a.id, filename: a.filename, mime: a.mime, sizeBytes: a.sizeBytes })),
    keepsFiles,
    removed: removed.flatMap((a) => (a.removedAt === null ? [] : [{ id: a.id, filename: a.filename, sizeBytes: a.sizeBytes, removedAt: a.removedAt.toISOString() }])),
  };
}

/** Entfernte Anhaenge sehen nur der Inhaber und der Zugang fuer die Betriebspruefung. */
export const maySeeRemovedAttachments = (role: string | null | undefined): boolean => role === "INHABER" || role === "PRUEFUNG";

/**
 * Laedt ausgewaehlte Beleganhaenge fuer den Mailversand (src/domain/email/send.ts) —
 * org- UND beleggeprueft: jede id MUSS zu genau diesem (orgId, docType, docId) gehoeren,
 * sonst wird verworfen statt still gefiltert (fremde/erfundene IDs sind ein Fehler, kein
 * regulaerer Fall).
 */
export async function loadAttachmentForSend(orgId: string, docType: AttachmentDocType, docId: string, ids: readonly string[]): Promise<AttachmentForSend[]> {
  if (ids.length === 0) return [];
  const uniqueIds = [...new Set(ids)];
  const rows = await dbInternal.documentAttachment.findMany({ where: { id: { in: uniqueIds }, orgId, docType, docId, removedAt: null } });
  if (rows.length !== uniqueIds.length) {
    throw new NotFoundError("Ein oder mehrere Beleganhänge wurden nicht gefunden oder gehören nicht zu diesem Beleg.");
  }
  return Promise.all(rows.map(async (r) => ({ filename: r.filename, contentType: r.mime, content: await readFile(r.storagePath) })));
}
