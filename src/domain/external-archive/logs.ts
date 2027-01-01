/**
 * Auszuege fuer das zweite Archiv: Aenderungsprotokoll, Buchungsjournal, Verzeichnis der abgelegten Dateien. Jeder Auszug umfasst einen
 * festen Bereich fortlaufender Nummern und laesst sich jederzeit gleich neu erzeugen: kein Zeitstempel, keine Programmversion.
 * Eine Zeile ist ein JSON-Objekt. Weicht ein neu erzeugter Auszug von seiner Pruefsumme ab, wurden Daten in der Datenbank veraendert.
 */
import { dbInternal } from "@/lib/db";
import { JOURNAL_CONTENT_HEAD_SELECT, JOURNAL_CONTENT_LINE_SELECT } from "@/domain/accounting/journal/content";

export const LOG_ROWS = 5000;
export const INDEX_ROWS = 20_000;
const BLOCK = 500;

export type LogSource = "CHANGE_LOG" | "JOURNAL" | "INDEX";
export interface LogRange {
  from: number;
  to: number;
}

const lines = (rows: readonly unknown[]): string => rows.map((r) => `${JSON.stringify(r)}\n`).join("");
const head = (name: string, orgId: string, r: LogRange): string => lines([{ format: `openinvoice-${name}`, version: 1, orgId, from: r.from, to: r.to }]);

/** Protokolleintraege unveraendert samt Ketten-Hash: damit laesst sich die Kette ohne das Programm nachrechnen. */
async function changeLogText(orgId: string, r: LogRange): Promise<string> {
  let out = head("aenderungsprotokoll", orgId, r);
  for (let after = r.from - 1; ; ) {
    const rows = await dbInternal.changeLog.findMany({
      where: { orgId, id: { gt: after, lte: r.to } }, orderBy: { id: "asc" }, take: BLOCK,
      select: { id: true, entity: true, entityId: true, action: true, actor: true, at: true, diffJson: true, prevHash: true, hash: true },
    });
    out += lines(rows);
    if (rows.length < BLOCK) return out;
    after = rows[rows.length - 1]!.id;
  }
}

/** Alle Buchungen, deren Protokolleintrag im selben Bereich liegt: jede genau einmal, mit Zeilen. */
async function journalText(orgId: string, r: LogRange): Promise<{ text: string; entries: number }> {
  let text = head("journal", orgId, r);
  let entries = 0;
  for (let after = r.from - 1; ; ) {
    const logs = await dbInternal.changeLog.findMany({ where: { orgId, entity: "JOURNAL_ENTRY", id: { gt: after, lte: r.to } }, orderBy: { id: "asc" }, take: BLOCK, select: { id: true, entityId: true } });
    const rows = await dbInternal.journalEntry.findMany({
      where: { orgId, id: { in: logs.map((l) => l.entityId) } },
      select: { id: true, contentSha256: true, ...JOURNAL_CONTENT_HEAD_SELECT, lines: { orderBy: { lineNo: "asc" }, select: JOURNAL_CONTENT_LINE_SELECT } },
    });
    const byId = new Map(rows.map((e) => [e.id, e]));
    const found = logs.flatMap((l) => (byId.has(l.entityId) ? [{ logId: l.id, ...byId.get(l.entityId)! }] : []));
    text += lines(found);
    entries += found.length;
    if (logs.length < BLOCK) return { text, entries };
    after = logs[logs.length - 1]!.id;
  }
}

/** Was wo liegt: Beleg, Pruefsumme, Frist. Nur Angaben, die beim Planen feststehen. */
async function indexText(orgId: string, archiveId: string, r: LogRange): Promise<string> {
  let out = head("verzeichnis", orgId, r);
  for (let after = r.from - 1; ; ) {
    const rows = await dbInternal.externalArchiveCopy.findMany({
      where: { archiveId, source: { not: "INDEX" }, id: { gt: after, lte: r.to } }, orderBy: { id: "asc" }, take: BLOCK,
      select: { id: true, source: true, sourceId: true, kind: true, objectKey: true, sha256: true, year: true },
    });
    out += lines(rows);
    if (rows.length < BLOCK) return out;
    after = rows[rows.length - 1]!.id;
  }
}

/** Inhalt eines Auszugs; `null`, wenn es in dem Bereich nichts gibt. */
export async function buildLog(source: LogSource, orgId: string, archiveId: string, r: LogRange): Promise<Buffer | null> {
  if (source === "CHANGE_LOG") return Buffer.from(await changeLogText(orgId, r), "utf8");
  if (source === "INDEX") return Buffer.from(await indexText(orgId, archiveId, r), "utf8");
  const j = await journalText(orgId, r);
  return j.entries === 0 ? null : Buffer.from(j.text, "utf8");
}

const FOLDER: Readonly<Record<LogSource, string>> = { CHANGE_LOG: "aenderungsprotokoll", JOURNAL: "journal", INDEX: "verzeichnis" };
const pad = (n: number): string => String(n).padStart(9, "0");
export const logPath = (source: LogSource, orgId: string, year: number, r: LogRange): string => `auszuege/${orgId}/${FOLDER[source]}/${year}/${pad(r.from)}-${pad(r.to)}.jsonl`;

/** Naechster noch nicht abgelegter Bereich; `null`, wenn alles abgelegt ist. */
export async function nextLogRange(source: "CHANGE_LOG" | "INDEX", orgId: string, archiveId: string): Promise<LogRange | null> {
  const last = await dbInternal.externalArchiveCopy.findFirst({ where: { archiveId, source }, orderBy: { rangeTo: "desc" }, select: { rangeTo: true } });
  const after = last?.rangeTo ?? 0;
  const ids =
    source === "CHANGE_LOG"
      ? await dbInternal.changeLog.findMany({ where: { orgId, id: { gt: after } }, orderBy: { id: "asc" }, take: LOG_ROWS, select: { id: true } })
      : await dbInternal.externalArchiveCopy.findMany({ where: { archiveId, source: { not: "INDEX" }, id: { gt: after } }, orderBy: { id: "asc" }, take: INDEX_ROWS, select: { id: true } });
  return ids.length === 0 ? null : { from: ids[0]!.id, to: ids[ids.length - 1]!.id };
}
