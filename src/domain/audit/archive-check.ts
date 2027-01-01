/**
 * Regelmaessige Pruefung des Belegarchivs: jede abgelegte Datei gegen ihre gespeicherte Pruefsumme.
 *
 * Ein Durchgang laeuft in Haeppchen ueber die Hintergrundaufgabe `audit` (Cursor in `ArchiveCheckRun`), damit auch grosse Archive
 * den Betrieb nicht stoeren, und beginnt eine Woche nach dem Ende des letzten neu. Jede fehlende, veraenderte oder nicht lesbare
 * Datei steht im Ergebnis und loest den Pflicht-Alarm ARCHIVE_TAMPERED aus. Ist das Archiv als Ganzes nicht erreichbar, wartet der
 * Durchgang mit einer einzigen Meldung, statt jede Datei als fehlend zu melden.
 */
import { dbInternal } from "@/lib/db";
import { archiveReachable, hashArchiveFile } from "@/lib/archive/storage";
import { onArchiveCheckProblems, onArchiveTampered, onIncomeArchiveTampered, onIncomingArchiveTampered } from "@/domain/notifications/hooks";

export const ARCHIVE_CHECK_INTERVAL_MS = 7 * 24 * 60 * 60 * 1000;
/** Haeppchen je Firma und Lauf der Hintergrundaufgabe. */
export const ARCHIVE_CHECK_FILES_PER_RUN = 500;
export const ARCHIVE_CHECK_MS_PER_RUN = 60_000;
const BLOCK = 50;
/** So viele Befunde stehen einzeln im Ergebnis; gezaehlt werden alle. */
const MAX_FINDINGS = 200;
/** Einzelmeldungen je Durchgang; darueber hinaus fasst eine Meldung zusammen. */
const MAX_ALARMS = 20;

export const ARCHIVE_SOURCES = ["INVOICE", "DUNNING", "INCOMING", "INCOME", "BANK", "DATEV", "PROCEDURE_DOC"] as const;
export type ArchiveSource = (typeof ARCHIVE_SOURCES)[number];

export type ArchiveProblem = "MISSING" | "CHANGED" | "UNREADABLE";

export interface ArchiveFinding {
  source: ArchiveSource | "ARCHIVE";
  /** Id des Belegs (bei Rechnung und Mahnung die der Rechnung). */
  id: string;
  kind: string;
  problem: ArchiveProblem;
}

export interface ArchiveFile {
  id: string;
  kind: string;
  path: string;
  sha256: string;
  /** Zeitpunkt, der das Jahr der Aufbewahrung bestimmt (Ausstellung, Eingang, Erstellung). */
  at: Date;
}

/** Ein Block einer Quelle: Dateien und die Id, ab der es weitergeht (`null` = Quelle fertig). */
export type ArchiveBlock = { files: ArchiveFile[]; next: string | null };
type Block = ArchiveBlock;

const page = <T extends { id: string }>(rows: readonly T[], map: (row: T) => ArchiveFile[]): Block => ({
  files: rows.flatMap(map),
  next: rows.length < BLOCK ? null : rows[rows.length - 1]!.id,
});

function parseStatements(json: string | null): { sha256: string; path: string }[] {
  try {
    const v: unknown = JSON.parse(json ?? "[]");
    return Array.isArray(v) ? v.filter((f): f is { sha256: string; path: string } => typeof f?.sha256 === "string" && typeof f?.path === "string") : [];
  } catch {
    return [];
  }
}

const READ: Readonly<Record<ArchiveSource, (orgId: string, after: string) => Promise<Block>>> = {
  INVOICE: async (orgId, after) =>
    page(
      await dbInternal.archivedDocument.findMany({ where: { invoice: { orgId }, id: { gt: after } }, orderBy: { id: "asc" }, take: BLOCK, select: { id: true, invoiceId: true, kind: true, path: true, sha256: true, invoice: { select: { issueDate: true } } } }),
      (r) => [{ id: r.invoiceId, kind: r.kind, path: r.path, sha256: r.sha256, at: r.invoice.issueDate }],
    ),
  DUNNING: async (orgId, after) =>
    page(
      await dbInternal.dunning.findMany({ where: { invoice: { orgId }, pdfPath: { not: null }, id: { gt: after } }, orderBy: { id: "asc" }, take: BLOCK, select: { id: true, invoiceId: true, pdfPath: true, pdfSha256: true, createdAt: true } }),
      (r) => [{ id: r.invoiceId, kind: "MAHNUNG-PDF", path: r.pdfPath!, sha256: r.pdfSha256 ?? "", at: r.createdAt }],
    ),
  INCOMING: async (orgId, after) =>
    page(
      await dbInternal.incomingInvoice.findMany({ where: { orgId, id: { gt: after } }, orderBy: { id: "asc" }, take: BLOCK, select: { id: true, originalPath: true, originalSha256: true, xmlPath: true, xmlSha256: true, receivedAt: true } }),
      (r) => [
        { id: r.id, kind: "ORIGINAL", path: r.originalPath, sha256: r.originalSha256, at: r.receivedAt },
        ...(r.xmlPath !== null && r.xmlSha256 !== null ? [{ id: r.id, kind: "XML", path: r.xmlPath, sha256: r.xmlSha256, at: r.receivedAt }] : []),
      ],
    ),
  INCOME: async (orgId, after) =>
    page(
      await dbInternal.externalIncome.findMany({ where: { orgId, originalPath: { not: null }, id: { gt: after } }, orderBy: { id: "asc" }, take: BLOCK, select: { id: true, originalPath: true, originalSha256: true, createdAt: true } }),
      (r) => [{ id: r.id, kind: "ORIGINAL", path: r.originalPath!, sha256: r.originalSha256 ?? "", at: r.createdAt }],
    ),
  BANK: async (orgId, after) =>
    page(
      await dbInternal.bankStatementImport.findMany({ where: { orgId, archiveJson: { not: null }, id: { gt: after } }, orderBy: { id: "asc" }, take: BLOCK, select: { id: true, archiveJson: true, createdAt: true } }),
      (r) => parseStatements(r.archiveJson).map((f) => ({ id: r.id, kind: "KONTOAUSZUG", path: f.path, sha256: f.sha256, at: r.createdAt })),
    ),
  DATEV: async (orgId, after) =>
    page(
      await dbInternal.datevExport.findMany({ where: { orgId, id: { gt: after } }, orderBy: { id: "asc" }, take: BLOCK, select: { id: true, archivePath: true, sha256: true, createdAt: true } }),
      (r) => [{ id: r.id, kind: "DATEV-ZIP", path: r.archivePath, sha256: r.sha256, at: r.createdAt }],
    ),
  PROCEDURE_DOC: async (orgId, after) =>
    page(
      await dbInternal.procedureDocVersion.findMany({ where: { orgId, id: { gt: after } }, orderBy: { id: "asc" }, take: BLOCK, select: { id: true, path: true, sha256: true, approvedAt: true } }),
      (r) => [{ id: r.id, kind: "VERFAHRENSDOKUMENTATION", path: r.path, sha256: r.sha256, at: r.approvedAt }],
    ),
};

/** Die naechsten Dateien einer Quelle; auch das zweite Archiv liest hierueber, damit beide dieselben Dateien kennen. */
export const readArchiveBlock = (source: ArchiveSource, orgId: string, after: string): Promise<ArchiveBlock> => READ[source](orgId, after);

async function checkFile(f: ArchiveFile): Promise<ArchiveProblem | null> {
  try {
    const sha = await hashArchiveFile(f.path);
    return sha === null ? "MISSING" : sha === f.sha256 ? null : "CHANGED";
  } catch (e) {
    console.error("Archivpruefung: Datei nicht lesbar", e instanceof Error ? e.message : "unbekannt");
    return "UNREADABLE";
  }
}

async function alarm(orgId: string, f: ArchiveFinding, at: Date): Promise<void> {
  if (f.source === "INVOICE" || f.source === "DUNNING") await onArchiveTampered(orgId, { invoiceId: f.id, kind: f.kind, at });
  else if (f.source === "INCOMING") await onIncomingArchiveTampered(orgId, { incomingInvoiceId: f.id, kind: f.kind, at });
  else if (f.source === "INCOME") await onIncomeArchiveTampered(orgId, { incomeId: f.id, at });
  // Kontoauszuege, DATEV-Uebergaben und Verfahrensdokumentation nennt die Zusammenfassung am Ende.
}

function parseFindings(json: string): ArchiveFinding[] {
  try {
    const v: unknown = JSON.parse(json);
    return Array.isArray(v) ? (v as ArchiveFinding[]) : [];
  } catch {
    return [];
  }
}

const isSource = (s: string): s is ArchiveSource => (ARCHIVE_SOURCES as readonly string[]).includes(s);

function parseCursor(cursor: string | null): { source: number; after: string } {
  const [name = "", after = ""] = (cursor ?? "").split(":");
  return isSource(name) ? { source: ARCHIVE_SOURCES.indexOf(name), after } : { source: 0, after: "" };
}

export interface ArchiveCheckOptions {
  now?: Date;
  trigger?: "SCHEDULER" | "UI";
  /** Auch beginnen, wenn der letzte Durchgang noch keine Woche her ist. */
  force?: boolean;
  maxFiles?: number;
  maxMs?: number;
}

export interface ArchiveCheckResult {
  /** `false`: nichts faellig. */
  ran: boolean;
  /** In diesem Aufruf geprueft. */
  slice: number;
  /** Im ganzen Durchgang bisher. */
  files: number;
  problems: number;
  complete: boolean;
}

/** Setzt den laufenden Durchgang fort oder beginnt einen faelligen; hoechstens ein Haeppchen je Aufruf. */
export async function runArchiveCheck(orgId: string, options: ArchiveCheckOptions = {}): Promise<ArchiveCheckResult> {
  const now = options.now ?? new Date();
  const maxFiles = options.maxFiles ?? ARCHIVE_CHECK_FILES_PER_RUN;
  const deadline = Date.now() + (options.maxMs ?? ARCHIVE_CHECK_MS_PER_RUN);

  const last = await dbInternal.archiveCheckRun.findFirst({ where: { orgId }, orderBy: [{ startedAt: "desc" }, { id: "desc" }] });
  const open = last !== null && last.finishedAt === null ? last : null;
  if (!open && !options.force && last?.finishedAt && last.finishedAt.getTime() > now.getTime() - ARCHIVE_CHECK_INTERVAL_MS) {
    return { ran: false, slice: 0, files: last.files, problems: last.problems, complete: true };
  }
  const run = open ?? (await dbInternal.archiveCheckRun.create({ data: { orgId, trigger: options.trigger ?? "SCHEDULER", startedAt: now } }));

  // Befund „Archiv nicht erreichbar“ gilt nur fuer den letzten Versuch.
  const stored = parseFindings(run.problemsJson);
  const findings = stored.filter((f) => f.source !== "ARCHIVE");
  let problems = run.problems - (stored.length - findings.length);
  let files = run.files;
  let slice = 0;
  let { source, after } = parseCursor(run.cursor);

  const save = (data: { finishedAt?: Date; cursor: string | null; extra?: ArchiveFinding }) =>
    dbInternal.archiveCheckRun.update({
      where: { id: run.id },
      data: {
        files,
        problems: problems + (data.extra ? 1 : 0),
        problemsJson: JSON.stringify([...findings, ...(data.extra ? [data.extra] : [])]),
        cursor: data.cursor,
        ...(data.finishedAt ? { finishedAt: data.finishedAt } : {}),
      },
    });

  let reachable: boolean | null = null;
  while (source < ARCHIVE_SOURCES.length) {
    const name = ARCHIVE_SOURCES[source]!;
    if (slice >= maxFiles || Date.now() >= deadline) return { ran: true, slice, files, problems, complete: false };
    const block = await READ[name](orgId, after);
    if (block.files.length > 0) {
      reachable ??= await archiveReachable();
      if (!reachable) {
        await save({ cursor: `${name}:${after}`, extra: { source: "ARCHIVE", id: "", kind: "", problem: "UNREADABLE" } });
        await onArchiveCheckProblems(orgId, { count: 1, unreachable: true, at: now });
        return { ran: true, slice, files, problems: problems + 1, complete: false };
      }
    }
    for (const f of block.files) {
      files++;
      slice++;
      const problem = await checkFile(f);
      if (!problem) continue;
      problems++;
      const finding: ArchiveFinding = { source: name, id: f.id, kind: f.kind, problem };
      if (findings.length < MAX_FINDINGS) findings.push(finding);
      if (problems <= MAX_ALARMS) await alarm(orgId, finding, now);
    }
    if (block.next === null) {
      source++;
      after = "";
    } else after = block.next;
    if (source < ARCHIVE_SOURCES.length) await save({ cursor: `${ARCHIVE_SOURCES[source]}:${after}` });
  }

  // Erst melden, dann abschliessen: Ein beendeter Durchgang ist unveraenderlich.
  if (problems > 0) await onArchiveCheckProblems(orgId, { count: problems, unreachable: false, at: now });
  await save({ finishedAt: new Date(Math.max(now.getTime(), run.startedAt.getTime())), cursor: null });
  return { ran: true, slice, files, problems, complete: true };
}

export interface ArchiveCheckStatus {
  /** Ende des letzten vollstaendigen Durchgangs. */
  checkedAt: Date | null;
  files: number;
  problems: number;
  /** false, solange noch kein Durchgang fertig ist oder der laufende schon Abweichungen gefunden hat. */
  complete: boolean;
}

/** Stand fuer die Uebersicht „Prüfung“. Ein laufender Durchgang zaehlt erst, wenn er fertig ist oder etwas gefunden hat. */
export async function archiveCheckStatus(orgId: string): Promise<ArchiveCheckStatus> {
  const select = { finishedAt: true, files: true, problems: true } as const;
  const [last, done] = await Promise.all([
    dbInternal.archiveCheckRun.findFirst({ where: { orgId }, orderBy: [{ startedAt: "desc" }, { id: "desc" }], select }),
    dbInternal.archiveCheckRun.findFirst({ where: { orgId, finishedAt: { not: null } }, orderBy: { finishedAt: "desc" }, select }),
  ]);
  if (last && last.finishedAt === null && (last.problems > 0 || !done)) {
    return { checkedAt: done?.finishedAt ?? null, files: last.files, problems: last.problems, complete: false };
  }
  return { checkedAt: done?.finishedAt ?? null, files: done?.files ?? 0, problems: done?.problems ?? 0, complete: done !== null };
}
