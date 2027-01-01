/**
 * Was ins zweite Archiv gehoert und dort noch fehlt. Legt dafuer Zeilen `PENDING` an; die Uebertragung macht `copy.ts`. Quelle sind
 * dieselben Dateien, die auch die Archivpruefung kennt, dazu Anhaenge ausgestellter Belege, Pruefstaende, Kontrollberichte und die
 * taeglichen Auszuege aus Protokoll und Journal.
 */
import type { ExternalArchive, Prisma } from "@/generated/prisma/client";
import { dbInternal } from "@/lib/db";
import { berlinDateKey, berlinYear } from "@/lib/berlin-time";
import { hashArchiveFile, sha256Hex } from "@/lib/archive/storage";
import { listAnchors } from "@/domain/audit/anchor";
import { ARCHIVE_SOURCES, readArchiveBlock } from "@/domain/audit/archive-check";
import { currentHolds } from "@/domain/audit/retention";
import { buildLog, logPath, nextLogRange, type LogRange, type LogSource } from "./logs";
import { plannedLockEnd } from "./period";
import type { CopySource } from "./types";

const BLOCK = 200;

interface Item {
  source: CopySource;
  sourceId: string;
  kind: string;
  path: string;
  contentType: string;
  sha256: string;
  year: number;
  sizeBytes?: number;
  range?: LogRange;
}

const TYPES: Readonly<Record<string, string>> = { pdf: "application/pdf", xml: "application/xml", json: "application/json", jsonl: "application/x-ndjson", zip: "application/zip", csv: "text/csv", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp" };
const typeOf = (path: string): string => TYPES[/\.([a-z0-9]{1,5})$/i.exec(path)?.[1]?.toLowerCase() ?? ""] ?? "application/octet-stream";

export async function heldYears(orgId: string): Promise<Set<number>> {
  return new Set([...(await currentHolds(orgId)).values()].filter((h) => h.active).map((h) => h.year));
}

/** Zeile fuer die Datenbank: Ordner im Bucket, Sperre bis zum Ende der Frist. Eine abgelaufene Frist laesst sich nicht mehr sperren. */
function rowOf(a: ExternalArchive, i: Item, held: ReadonlySet<number>, now: Date): Prisma.ExternalArchiveCopyCreateManyInput {
  const until = a.lockMode === "NONE" ? null : plannedLockEnd(i.source, i.year, held, now);
  const lock = until !== null && until.getTime() > now.getTime() + 86_400_000;
  return {
    orgId: a.orgId, archiveId: a.id, source: i.source, sourceId: i.sourceId, kind: i.kind, path: i.path,
    objectKey: [a.folder, i.source === "ATTACHMENT" ? "anhaenge" : "archiv", i.path].filter((p) => p !== "").join("/"),
    contentType: i.contentType, sha256: i.sha256, sizeBytes: i.sizeBytes ?? null, rangeFrom: i.range?.from ?? null, rangeTo: i.range?.to ?? null,
    year: i.year, lockMode: lock ? a.lockMode : "NONE", lockUntil: lock ? until : null, plannedAt: now,
  };
}

/** Nur was es in diesem Archiv noch nicht gibt. */
async function addMissing(a: ExternalArchive, items: readonly Item[], held: ReadonlySet<number>, now: Date): Promise<number> {
  let added = 0;
  for (const source of new Set(items.map((i) => i.source))) {
    const mine = new Map(items.filter((i) => i.source === source).map((i) => [i.path, i]));
    const have = await dbInternal.externalArchiveCopy.findMany({ where: { archiveId: a.id, source, path: { in: [...mine.keys()] } }, select: { path: true } });
    for (const h of have) mine.delete(h.path);
    if (mine.size === 0) continue;
    added += (await dbInternal.externalArchiveCopy.createMany({ data: [...mine.values()].map((i) => rowOf(a, i, held, now)) })).count;
  }
  return added;
}

/** Anhaenge ausgestellter Belege. Anhaenge an Entwuerfen und Kunden sind keine Unterlagen und bleiben loeschbar. */
async function attachmentItems(orgId: string, after: string): Promise<{ items: Item[]; next: string | null }> {
  const rows = await dbInternal.documentAttachment.findMany({ where: { orgId, docType: { in: ["INVOICE", "QUOTE", "DELIVERY_NOTE", "DUNNING"] }, id: { gt: after } }, orderBy: { id: "asc" }, take: BLOCK, select: { id: true, docType: true, docId: true, mime: true, sha256: true, storagePath: true, createdAt: true } });
  const ids = (t: string): string[] => rows.filter((r) => r.docType === t).map((r) => r.docId);
  const issued = { orgId, status: { not: "DRAFT" } } as const;
  const [invoices, quotes, notes] = await Promise.all([
    dbInternal.invoice.findMany({ where: { ...issued, id: { in: ids("INVOICE") } }, select: { id: true } }),
    dbInternal.quote.findMany({ where: { ...issued, id: { in: ids("QUOTE") } }, select: { id: true } }),
    dbInternal.deliveryNote.findMany({ where: { ...issued, id: { in: ids("DELIVERY_NOTE") } }, select: { id: true } }),
  ]);
  const done = new Set([...invoices, ...quotes, ...notes].map((r) => r.id));
  return {
    items: rows
      .filter((r) => r.docType === "DUNNING" || done.has(r.docId))
      .map((r) => ({ source: "ATTACHMENT", sourceId: r.id, kind: r.docType, path: r.storagePath, contentType: r.mime, sha256: r.sha256, year: berlinYear(r.createdAt) })),
    next: rows.length < BLOCK ? null : rows[rows.length - 1]!.id,
  };
}

/** Kontrollbericht als Datei: genau der gespeicherte Inhalt, dessen Pruefsumme im Aenderungsprotokoll steht. */
export const controlReportPath = (orgId: string, year: number, id: string): string => `auszuege/${orgId}/kontrollberichte/${year}/${id}.json`;

async function reportItems(orgId: string): Promise<Item[]> {
  const rows = await dbInternal.controlReport.findMany({ where: { orgId }, select: { id: true, kind: true, createdAt: true, contentJson: true } });
  return rows.map((r) => {
    const year = berlinYear(r.createdAt);
    return { source: "CONTROL_REPORT", sourceId: r.id, kind: r.kind, path: controlReportPath(orgId, year, r.id), contentType: TYPES.json!, sha256: sha256Hex(Buffer.from(r.contentJson, "utf8")), year };
  });
}

async function anchorItems(a: ExternalArchive): Promise<Item[]> {
  const have = new Set((await dbInternal.externalArchiveCopy.findMany({ where: { archiveId: a.id, source: "ANCHOR" }, select: { path: true } })).map((r) => r.path));
  const out: Item[] = [];
  for (const x of await listAnchors(a.orgId)) {
    if (have.has(x.path)) continue;
    const sha256 = await hashArchiveFile(x.path);
    if (sha256 !== null) out.push({ source: "ANCHOR", sourceId: x.lastHash, kind: x.confirmation ? "BESTAETIGUNG" : "PRUEFSTAND", path: x.path, contentType: TYPES.json!, sha256, year: berlinYear(x.at) });
  }
  return out;
}

/** Sucht alle Dateien, die noch keine Kopie haben. */
export async function planFiles(a: ExternalArchive, now: Date): Promise<number> {
  const held = await heldYears(a.orgId);
  let added = 0;
  for (const source of ARCHIVE_SOURCES) {
    for (let after: string | null = ""; after !== null; ) {
      const block = await readArchiveBlock(source, a.orgId, after);
      // Ohne Pruefsumme laesst sich eine Kopie nicht pruefen; die Archivpruefung meldet solche Dateien.
      added += await addMissing(a, block.files.filter((f) => f.sha256 !== "").map((f) => ({ source, sourceId: f.id, kind: f.kind, path: f.path, contentType: typeOf(f.path), sha256: f.sha256, year: berlinYear(f.at) })), held, now);
      after = block.next;
    }
  }
  for (let after: string | null = ""; after !== null; ) {
    const block = await attachmentItems(a.orgId, after);
    added += await addMissing(a, block.items, held, now);
    after = block.next;
  }
  added += await addMissing(a, await reportItems(a.orgId), held, now);
  added += await addMissing(a, await anchorItems(a), held, now);
  await dbInternal.externalArchive.update({ where: { id: a.id }, data: { plannedAt: now } });
  return added;
}

async function addLogs(a: ExternalArchive, sources: readonly LogSource[], range: LogRange, year: number, held: ReadonlySet<number>, now: Date): Promise<number> {
  const items: Item[] = [];
  for (const source of sources) {
    const body = await buildLog(source, a.orgId, a.id, range);
    if (body !== null) items.push({ source, sourceId: `${range.from}-${range.to}`, kind: "AUSZUG", path: logPath(source, a.orgId, year, range), contentType: TYPES.jsonl!, sha256: sha256Hex(body), sizeBytes: body.length, year, range });
  }
  // Protokoll und Journal desselben Bereichs gemeinsam: sonst fehlte nach einem Abbruch der Journalteil fuer immer.
  return (await dbInternal.externalArchiveCopy.createMany({ data: items.map((i) => rowOf(a, i, held, now)) })).count;
}

/** Taegliche Auszuege: was seit dem letzten Auszug ins Protokoll kam, die zugehoerigen Buchungen, und am Ende das Verzeichnis. */
export async function planLogs(a: ExternalArchive, now: Date): Promise<number> {
  const today = berlinDateKey(now);
  if (a.logDay === today) return 0;
  const held = await heldYears(a.orgId);
  const year = berlinYear(now);
  let added = 0;
  for (let r = await nextLogRange("CHANGE_LOG", a.orgId, a.id); r !== null; r = await nextLogRange("CHANGE_LOG", a.orgId, a.id)) added += await addLogs(a, ["CHANGE_LOG", "JOURNAL"], r, year, held, now);
  for (let r = await nextLogRange("INDEX", a.orgId, a.id); r !== null; r = await nextLogRange("INDEX", a.orgId, a.id)) added += await addLogs(a, ["INDEX"], r, year, held, now);
  await dbInternal.externalArchive.update({ where: { id: a.id }, data: { logDay: today } });
  return added;
}
