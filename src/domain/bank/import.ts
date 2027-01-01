/**
 * Kontoauszug-Import (CAMT.052/.053/.054 oder CSV, `csv/parse.ts`) mit Vorschau. Schutz vor Doppelimport ueber den Datei-Hash
 * (je Organisation) und je Umsatz ueber Fingerabdruck und Gegenpartei (`import-match.ts`). Es wird nichts gebucht; Umsaetze landen
 * als OPEN (bzw. RETURN bei Rueckgaben) in der Warteschlange.
 *
 * Nur bei eingeschalteter Buchhaltung (`AccountingSettings.enabled`, gelesen im Import) werden zusaetzlich Belastungen,
 * Rueckgaben eigener Zahlungen (`kind OWN_RETURN`) und Salden uebernommen und die Auszugsdatei vor der Transaktion
 * write-once archiviert (fail-closed). Bei ausgeschalteter Buchhaltung bleibt das Ergebnis exakt wie bisher.
 */
import { createHash } from "node:crypto";
import { Prisma } from "@/generated/prisma/client";
import { dbInternal } from "@/lib/db";
import { isChangeLogChainConflict } from "@/lib/chain-retry";
import { lockOrganization } from "@/lib/db-lock";
import { maskIban, normalizeIban } from "@/lib/iban";
import { rateLimit } from "@/lib/rate-limit";
import { appendChangeLog } from "@/domain/audit";
import { logActivity } from "@/domain/activity/log";
import { sanitizeFileName } from "@/domain/import/types";
import { decodeCamtBytes } from "./camt-xml";
import { parseCsvStatement, type ParseCsvOptions } from "./csv/parse";
import { PAYPAL_ACCOUNT_ID } from "./csv/paypal";
import { decodeCsvText } from "./csv/table";
import { parseCamt, type ParsedCamt, type ParsedTransaction } from "./camt-parse";
import { fingerprintOf } from "./fingerprint";
import type { DoubtfulTransaction } from "./doubtful";
import { baseCounts, selectNewTransactions, type DoubtfulTx, type ImportSelection, type PlannedTx, type StoredByBase, type StoredFullTx, type StoredTx } from "./import-match";
import { CamtFormatError, MAX_CAMT_BYTES, MAX_CAMT_TOTAL_BYTES, MAX_STORED_TX } from "./errors";
import { linkRecordedPayments } from "./recorded";
import { archiveStatementFile, type ArchivedStatement } from "./statement-archive";
import { berlinDateKey, berlinYear } from "@/lib/berlin-time";

export const MAX_IMPORT_DOCUMENTS = 400;

export class BankImportDuplicateError extends Error {
  readonly status = 409;
  constructor(
    readonly importId: string,
    readonly importedAt: Date,
    /** Nachlese moeglich: Buchhaltung an und die Ersterfassung enthielt keine Belastungen. */
    readonly supplementPossible: boolean = false,
  ) {
    super("Diese Datei wurde bereits importiert.");
    this.name = "BankImportDuplicateError";
  }
}

export class BankImportConflictError extends Error {
  readonly status = 409;
  constructor() {
    super("Der Import kollidiert mit einem parallelen Import. Bitte erneut versuchen.");
    this.name = "BankImportConflictError";
  }
}

/** Nachlese ist nur bei eingeschalteter Buchhaltung moeglich (feste Meldung, kein Dateiinhalt); 409. */
export class BankSupplementNotEnabledError extends Error {
  readonly status = 409;
  readonly code = "SUPPLEMENT_NOT_ENABLED";
  constructor() {
    super("Die Nachlese ist nur bei eingeschalteter Buchhaltung möglich.");
    this.name = "BankSupplementNotEnabledError";
  }
}

export type BankImportMode = "NORMAL" | "SUPPLEMENT";

/** Abgeleiteter Datei-Hash einer Nachlese: eindeutig je Quelldatei und laufender Nummer (der Unique-Index bleibt unveraendert). */
export function supplementFileSha256(sourceSha256: string, n: number): string {
  return createHash("sha256").update(`supplement\n${sourceSha256}\n${n}`).digest("hex");
}

export type BankImportWarning = "UNKNOWN_ACCOUNT" | "MULTIPLE_ACCOUNTS" | "NOTHING_NEW" | "NON_EUR" | "RETURNS" | "BALANCE_OUT_OF_RANGE" | "BATCH_MERGED" | "DOUBTFUL_SKIPPED" | "DOUBTFUL_IMPORTED"
  | "ACCOUNT_WITHOUT_IBAN" | "IMPACT_UNKNOWN" | "DATE_ORDER_ASSUMED";

/** Hoechstens so viele zweifelhafte Umsaetze werden einzeln genannt (`doubtfulCount` zaehlt alle). */
export const MAX_DOUBTFUL_LISTED = 100;

/** So viele gelesene Umsaetze zeigt die Vorschau einer CSV-Datei (Kontrolle von Tag, Vorzeichen und Text). */
const SAMPLE_SIZE = 5;

export interface BankImportSample {
  bookingDate: string;
  amountCents: number;
  currency: string;
  direction: "CRDT" | "DBIT";
  counterpartyName: string | null;
  remittance: string;
}

export interface BankImportResult {
  status: "preview" | "imported";
  importId: string | null;
  format: string;
  schemaVersion: string;
  /** Maskiert (Konto der ersten Meldung). */
  accountIban: string;
  entryCount: number;
  importedCount: number;
  /** Als bereits bekannt uebersprungen (einschliesslich der zweifelhaften). */
  duplicateCount: number;
  /** Zweifelhafte Umsaetze (uebersprungen oder als moegliche Dublette angelegt); `doubtful` nennt sie einzeln. */
  doubtfulCount: number;
  doubtful: DoubtfulTransaction[];
  skippedCount: number;
  /** Verworfene Umsaetze je Grund. */
  skippedReasons: Record<string, number>;
  /** Rueckbuchungen/Rueckgaben in der Datei (nur zur Pruefung, nie buchbar). */
  returnCount: number;
  warnings: BankImportWarning[];
  /** Vorschau einer bereits importierten Datei. */
  duplicateOf?: { importId: string; importedAt: Date; supplementPossible: boolean };
  /** Nur bei Nachlese: neu ergaenzte (bzw. in der Vorschau neue) Umsaetze je Art. */
  supplement?: { debits: number; credits: number; ownReturns: number };
  /** Nur Vorschau einer CSV-Datei: die ersten gelesenen Umsaetze. */
  sample?: BankImportSample[];
}

export interface BankImportOptions {
  actor: string;
  source: "UI" | "API" | "MCP";
  fileName?: string;
  dryRun?: boolean;
  now?: Date;
  /** NORMAL (Standard) oder SUPPLEMENT (Nachlese derselben Datei, nur bei eingeschalteter Buchhaltung). */
  mode?: BankImportMode;
  /** Nur CSV: eigenes Konto, falls die Datei keines nennt, und Zuordnung der Spalten von Hand. */
  accountIban?: string;
  mapping?: ParseCsvOptions["mapping"];
}

/** Formate des Abrufs ueber einen Dienst; sie heissen wie die Herkunft des Imports. */
const FEED_FORMATS = ["ONLINE", "PAYPAL"] as const;
type FeedFormat = (typeof FEED_FORMATS)[number];
const isFeedFormat = (format: string): format is FeedFormat => (FEED_FORMATS as readonly string[]).includes(format);

const BLOCK = 500;
const TX_OPTIONS = { timeout: 60_000, maxWait: 10_000 } as const;

function chunks<T>(arr: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

type Db = Pick<typeof dbInternal, "bankTransaction" | "bankStatementImport" | "organization" | "paymentMethod" | "accountingSettings" | "ledgerAccount">;

/** Belastungen, Rueckgaben eigener Zahlungen, Salden und Archiv nur bei eingeschalteter Buchhaltung (Datenminimierung). */
async function debitsEnabled(db: Db, orgId: string): Promise<boolean> {
  const s = await db.accountingSettings.findUnique({ where: { orgId }, select: { enabled: true } });
  return s?.enabled === true;
}

/**
 * Jahr des Archivordners aus dem Inhalt (deterministisch je Datei): spaetestes Periodenende, sonst spaetester
 * Buchungstag, sonst spaetester Saldotag, sonst das Berliner Jahr des Imports.
 */
function archiveYear(parsed: ParsedCamt, now: Date): number {
  let latest: Date | null = null;
  const take = (d: Date | null): void => {
    if (d && (!latest || d > latest)) latest = d;
  };
  for (const st of parsed.statements) take(st.periodTo);
  if (!latest) for (const st of parsed.statements) for (const t of st.transactions) take(t.bookingDate);
  if (!latest) for (const st of parsed.statements) for (const b of st.balances) take(b.balanceDate);
  // Tage sind als UTC-Mitternacht des Berliner Kalendertags gespeichert.
  return latest ? (latest as Date).getUTCFullYear() : berlinYear(now);
}

/** Bestand je Merkmalsfolge: Zaehler ab 1 bis zur ersten Luecke (Umsaetze werden nie geloescht, die Folge ist lueckenlos). */
async function loadStored(db: Db, orgId: string, planned: readonly PlannedTx[]): Promise<StoredByBase> {
  const stored = new Map<string, StoredTx[]>();
  let probes = [...baseCounts(planned)].map(([base, count]) => ({ base, from: 1, size: count + 1 }));
  while (probes.length > 0) {
    const found = new Map<string, StoredTx>();
    const keys = probes.flatMap((p) => Array.from({ length: p.size }, (_, i) => fingerprintOf(p.base, p.from + i)));
    for (const block of chunks(keys, BLOCK)) {
      const rows = await db.bankTransaction.findMany({
        where: { orgId, fingerprint: { in: block } },
        select: { fingerprint: true, currency: true, counterpartyName: true, counterpartyIban: true },
      });
      for (const r of rows) found.set(r.fingerprint, r);
    }
    const more: typeof probes = [];
    for (const p of probes) {
      const list = stored.get(p.base) ?? [];
      let i = 0;
      for (; i < p.size; i++) {
        const row = found.get(fingerprintOf(p.base, p.from + i));
        if (!row) break;
        list.push(row);
      }
      if (list.length > 0) stored.set(p.base, list);
      if (i === p.size) more.push({ base: p.base, from: p.from + p.size, size: p.size * 2 });
    }
    probes = more;
  }
  return stored;
}

/**
 * Bestand der jeweils anderen Quelle im Zeitraum der Datei: fuer eine CSV-Datei und den Abruf ueber einen Dienst alle Umsaetze
 * der Konten ausser denen aus demselben Format (dort genuegt die Merkmalsfolge), fuer CAMT und FinTS nur, was aus CSV oder
 * einem Dienst stammt (CAMT gegen CAMT bleibt unveraendert).
 */
async function loadOthers(db: Db, orgId: string, planned: readonly PlannedTx[], source: Pick<ParsedCamt, "format" | "schemaVersion">): Promise<StoredFullTx[]> {
  if (planned.length === 0) return [];
  const accounts = [...new Set(planned.map((p) => p.accountIban))];
  let [from, to] = [planned[0]!.tx.bookingDate, planned[0]!.tx.bookingDate];
  for (const { tx } of planned) {
    if (tx.bookingDate < from) from = tx.bookingDate;
    if (tx.bookingDate > to) to = tx.bookingDate;
  }
  const importWhere: Prisma.BankStatementImportWhereInput =
    source.format === "CSV" ? { NOT: { format: "CSV", schemaVersion: source.schemaVersion } } : isFeedFormat(source.format) ? { format: { not: source.format } } : { format: { in: ["CSV", ...FEED_FORMATS] } };
  const out: StoredFullTx[] = [];
  for (const block of chunks(accounts, BLOCK)) {
    out.push(
      ...(await db.bankTransaction.findMany({
        where: { orgId, accountIban: { in: block }, bookingDate: { gte: from, lte: to }, import: importWhere },
        select: {
          fingerprint: true, currency: true, counterpartyName: true, counterpartyIban: true, accountIban: true,
          bookingDate: true, amountCents: true, direction: true, remittance: true, endToEndId: true,
        },
        orderBy: [{ bookingDate: "asc" }, { id: "asc" }],
      })),
    );
  }
  return out;
}

/** Namen, unter denen die eigene Firma im Auszug steht (nie eine Gegenpartei). */
async function ownNames(db: Db, orgId: string): Promise<string[]> {
  const org = await db.organization.findUnique({ where: { id: orgId }, select: { legalName: true, accountHolder: true, ownerName: true } });
  return [org?.legalName, org?.accountHolder, org?.ownerName].filter((n): n is string => !!n?.trim());
}

async function knownIbans(db: Db, orgId: string): Promise<Set<string>> {
  const org = await db.organization.findUnique({ where: { id: orgId }, select: { iban: true } });
  const methods = await db.paymentMethod.findMany({
    where: { orgId, isActive: true, bankIban: { not: null } },
    select: { bankIban: true },
  });
  const ledger = await db.ledgerAccount.findMany({ where: { orgId, iban: { not: null } }, select: { iban: true } });
  const out = new Set<string>();
  if (org?.iban) out.add(normalizeIban(org.iban));
  for (const l of ledger) if (l.iban) out.add(normalizeIban(l.iban));
  for (const m of methods) if (m.bankIban) out.add(normalizeIban(m.bankIban));
  return out;
}

export interface BankDocumentsImportOptions {
  actor: string;
  source: "FINTS";
  now?: Date;
  expectedIban: string;
  /** SUPPLEMENT: manueller Abruf ab Buchfuehrungsbeginn, nur Fehlendes ergaenzen (nur bei eingeschalteter Buchhaltung). */
  mode?: BankImportMode;
}

interface ImportMeta {
  origin: "UPLOAD" | "FINTS" | FeedFormat;
  fileName?: string;
  source: "UI" | "API" | "MCP" | "FINTS" | FeedFormat;
  actor: string;
  now?: Date;
  dryRun?: boolean;
  /** Mit `debitsEnabled` gelesen und dem Parser uebergeben; wird in der Transaktion erneut geprueft. */
  includeDebits: boolean;
  /** Nachlese: SHA-256 der Quelle (Datei bzw. Dokumentsatz); der Datei-Hash wird unter der Org-Sperre daraus abgeleitet. */
  supplementSource?: string;
  /** Nachlese ohne neue Umsaetze legt keinen Import-Eintrag an (Kontoabruf: Ergebnis "nichts fehlt"). */
  skipEmptySupplement?: boolean;
  /** Abruf ueber einen Dienst: ohne neue Umsaetze weder Import-Eintrag noch Archivdatei. */
  skipEmpty?: boolean;
  /** Originalbytes je Dokument (gleiche Reihenfolge wie die gelesenen Dokumente), fuer das Archiv. */
  documents: readonly Uint8Array[];
}

/**
 * CSV oder CAMT? Entscheidet allein der Inhalt: XML beginnt mit „<“. Andere bekannte Formate erhalten eine eigene Meldung;
 * zu grosse Dateien und ZIP meldet `decodeCamtBytes`.
 */
function isCsvBytes(bytes: Uint8Array): boolean {
  if (bytes.length > MAX_CAMT_BYTES || (bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04)) return false;
  const head = decodeCsvText(bytes.subarray(0, 400)).replace(/^\ufeff/, "").trimStart();
  if (head.startsWith("<")) return false;
  if (head.startsWith("%PDF")) throw new CamtFormatError("Das ist eine PDF-Datei. Bitte den Kontoauszug im Onlinebanking als CAMT oder CSV herunterladen.", "NOT_CAMT");
  if (/^(?::20:|\{1:)/.test(head)) throw new CamtFormatError("MT940 wird nicht unterstützt. Bitte den Kontoauszug im Onlinebanking als CAMT oder CSV herunterladen.", "NOT_CAMT");
  if (head.includes("\u0000")) throw new CamtFormatError("Die Datei ist weder ein CAMT-Kontoauszug noch eine CSV-Datei mit Umsätzen.", "MALFORMED");
  return true;
}

export async function importBankStatement(
  orgId: string,
  bytes: Uint8Array,
  opts: BankImportOptions,
): Promise<BankImportResult> {
  rateLimit(`bank-import:${orgId}`, { limit: 10, windowMs: 60_000 });

  const csv = isCsvBytes(bytes);
  const fileSha256 = createHash("sha256").update(bytes).digest("hex");
  const includeDebits = await debitsEnabled(dbInternal, orgId);
  const supplement = opts.mode === "SUPPLEMENT";
  if (supplement && !includeDebits) throw new BankSupplementNotEnabledError();
  const parsed = csv
    ? parseCsvStatement(decodeCsvText(bytes), { includeDebits, fileName: opts.fileName, accountIban: opts.accountIban, mapping: opts.mapping })
    : parseCamt(decodeCamtBytes(bytes), { includeDebits });
  return importParsed(orgId, [parsed], fileSha256, {
    origin: "UPLOAD",
    fileName: opts.fileName,
    source: opts.source,
    actor: opts.actor,
    now: opts.now,
    dryRun: opts.dryRun,
    includeDebits,
    documents: [bytes],
    ...(supplement ? { supplementSource: fileSha256 } : {}),
  });
}

/**
 * Mehrere abgerufene CAMT-Dokumente eines Kontos als EIN Import: Umsaetze in Dokumentreihenfolge
 * zusammenfuehren, Fingerabdruecke einmal ueber die ganze Folge bilden.
 */
export async function importBankDocuments(
  orgId: string,
  docs: readonly Uint8Array[],
  opts: BankDocumentsImportOptions,
): Promise<BankImportResult> {
  if (docs.length > MAX_IMPORT_DOCUMENTS) {
    throw new CamtFormatError("Zu viele Dokumente in einem Abruf.", "TOO_MANY_DOCUMENTS");
  }
  let totalBytes = 0;
  for (const d of docs) totalBytes += d.length;
  if (totalBytes > MAX_CAMT_TOTAL_BYTES) {
    throw new CamtFormatError("Die Dokumente eines Abrufs sind zusammen zu groß.", "DOCUMENTS_TOO_LARGE");
  }
  if (docs.length === 0) {
    return {
      status: "imported",
      importId: null,
      format: "",
      schemaVersion: "",
      accountIban: maskIban(opts.expectedIban),
      entryCount: 0,
      importedCount: 0,
      duplicateCount: 0,
      doubtfulCount: 0,
      doubtful: [],
      skippedCount: 0,
      skippedReasons: {},
      returnCount: 0,
      warnings: ["NOTHING_NEW"],
    };
  }
  const expected = normalizeIban(opts.expectedIban);
  const includeDebits = await debitsEnabled(dbInternal, orgId);
  const supplement = opts.mode === "SUPPLEMENT";
  if (supplement && !includeDebits) throw new BankSupplementNotEnabledError();
  const parsedList: ParsedCamt[] = [];
  const hashes: string[] = [];
  for (const bytes of docs) {
    const parsed = parseCamt(decodeCamtBytes(bytes), { includeDebits });
    for (const st of parsed.statements) {
      if (normalizeIban(st.accountIban) !== expected) {
        throw new CamtFormatError("Ein Dokument gehört nicht zum abgerufenen Konto.", "ACCOUNT_MISMATCH");
      }
    }
    parsedList.push(parsed);
    hashes.push(createHash("sha256").update(bytes).digest("hex"));
  }
  const fileSha256 = createHash("sha256")
    .update("fints\n" + hashes.map((h) => `${h}\n`).join(""))
    .digest("hex");
  let from: Date | null = null;
  let to: Date | null = null;
  for (const p of parsedList) {
    for (const st of p.statements) {
      if (st.periodFrom && (!from || st.periodFrom < from)) from = st.periodFrom;
      if (st.periodTo && (!to || st.periodTo > to)) to = st.periodTo;
    }
  }
  const day = (d: Date | null): string => (d ? d.toISOString().slice(0, 10) : "unbekannt");
  return importParsed(orgId, parsedList, fileSha256, {
    origin: "FINTS",
    fileName: `kontoabruf-${maskIban(expected).replace(/\s+/g, "")}-${day(from)}-${day(to)}.xml`,
    source: opts.source,
    actor: opts.actor,
    now: opts.now,
    includeDebits,
    documents: docs,
    ...(supplement ? { supplementSource: fileSha256, skipEmptySupplement: true } : {}),
  });
}

export interface FeedStatementImportOptions {
  actor: string;
  format: FeedFormat;
  accountIban: string;
  /** Abgerufener Zeitraum, Tage YYYY-MM-DD. */
  from: string;
  to: string;
  includeDebits: boolean;
  entryCount: number;
  skippedReasons: Record<string, number>;
  /** Angaben des Dienstes; bei eingeschalteter Buchhaltung Beleg im Archiv. */
  raw: unknown;
  balance: { amountCents: number; at: Date } | null;
  now?: Date;
}

/** Liest der Import gerade Belastungen mit? (Der Dienst wird vorher gefragt, der Import prueft es erneut.) */
export async function importsDebits(orgId: string): Promise<boolean> {
  return debitsEnabled(dbInternal, orgId);
}

/** Umsaetze eines Kontos aus dem Abruf ueber einen Dienst; derselbe Weg wie eine CSV-Datei, ohne Neues bleibt keine Spur. */
export async function importFeedStatement(orgId: string, transactions: ParsedTransaction[], opts: FeedStatementImportOptions): Promise<BankImportResult> {
  const day = (d: string): Date => new Date(`${d}T00:00:00.000Z`);
  const bytes = Buffer.from(JSON.stringify(opts.raw, null, 1), "utf8");
  const balanceDay = opts.balance === null ? null : berlinDateKey(opts.balance.at);
  const parsed: ParsedCamt = {
    format: opts.format,
    schemaVersion: "1",
    statements: [
      {
        accountIban: normalizeIban(opts.accountIban),
        statementId: null,
        seqNo: null,
        periodFrom: day(opts.from),
        periodTo: day(opts.to),
        transactions,
        balances: opts.includeDebits && opts.balance !== null && balanceDay !== null ? [{ code: "ITBD", amountCents: opts.balance.amountCents, currency: "EUR", balanceDate: day(balanceDay) }] : [],
      },
    ],
    entryCount: opts.entryCount,
    skippedCount: Object.values(opts.skippedReasons).reduce((a, b) => a + b, 0),
    skippedReasons: opts.skippedReasons,
    balanceOutOfRange: 0,
    mergedBatches: 0,
  };
  return importParsed(orgId, [parsed], createHash("sha256").update(bytes).digest("hex"), {
    origin: opts.format,
    fileName: `${opts.format === "PAYPAL" ? "paypal" : "kontoabruf"}-${opts.from}-${opts.to}.json`,
    source: opts.format,
    actor: opts.actor,
    now: opts.now,
    includeDebits: opts.includeDebits,
    documents: [bytes],
    skipEmpty: true,
  });
}

/** Import und danach, beim PayPal-Konto, die Verbindung mit schon eingetragenen Zahlungen (Onlineshop, Zahlungsanbieter). */
async function importParsed(orgId: string, parsedList: readonly ParsedCamt[], fileSha256: string, opts: ImportMeta): Promise<BankImportResult> {
  const result = await importParsedFiles(orgId, parsedList, fileSha256, opts);
  if (!opts.dryRun && parsedList.some((p) => p.statements.some((st) => st.accountIban === PAYPAL_ACCOUNT_ID))) await linkRecordedPayments(orgId, { now: opts.now });
  return result;
}

async function importParsedFiles(
  orgId: string,
  parsedList: readonly ParsedCamt[],
  fileSha256: string,
  opts: ImportMeta,
): Promise<BankImportResult> {
  const firstDoc = parsedList[0]!;
  const parsed = {
    // Format und Schemaversion des Importprotokolls stammen vom ersten Dokument (gemischte 052/053 werden als erstes gefuehrt).
    format: firstDoc.format,
    schemaVersion: firstDoc.schemaVersion,
    statements: parsedList.flatMap((p) => p.statements),
    entryCount: parsedList.reduce((n, p) => n + p.entryCount, 0),
    skippedCount: parsedList.reduce((n, p) => n + p.skippedCount, 0),
    skippedReasons: parsedList.reduce<Record<string, number>>((acc, p) => {
      for (const [k, v] of Object.entries(p.skippedReasons)) acc[k] = (acc[k] ?? 0) + v;
      return acc;
    }, {}),
    balanceOutOfRange: parsedList.reduce((n, p) => n + p.balanceOutOfRange, 0),
    mergedBatches: parsedList.reduce((n, p) => n + p.mergedBatches, 0),
  };
  const { includeDebits } = opts;
  const csv = firstDoc.format === "CSV";
  // Salden nur mit Belastungen (der Parser liefert sonst keine).
  const balances = includeDebits
    ? parsed.statements.flatMap((st) =>
        st.balances.map((b) => ({ accountIban: normalizeIban(st.accountIban), statementRef: st.statementId, ...b })),
      )
    : [];

  // Umsaetze je Konto ueber alle Meldungen.
  const byAccount = new Map<string, ParsedTransaction[]>();
  for (const st of parsed.statements) {
    const list = byAccount.get(st.accountIban) ?? [];
    list.push(...st.transactions);
    byAccount.set(st.accountIban, list);
  }
  const planned: PlannedTx[] = [];
  for (const [accountIban, txs] of byAccount) {
    for (const tx of txs) planned.push({ accountIban: normalizeIban(accountIban), tx });
  }

  const accounts = [...byAccount.keys()];
  const firstIban = parsed.statements[0]?.accountIban ?? "";
  const first = parsed.statements[0];
  let periodFrom = first?.periodFrom ?? null;
  let periodTo = first?.periodTo ?? null;
  if (opts.origin === "FINTS") {
    for (const st of parsed.statements) {
      if (st.periodFrom && (!periodFrom || st.periodFrom < periodFrom)) periodFrom = st.periodFrom;
      if (st.periodTo && (!periodTo || st.periodTo > periodTo)) periodTo = st.periodTo;
    }
  }

  const buildResult = (
    status: "preview" | "imported",
    importId: string | null,
    importedCount: number,
    duplicateCount: number,
    known: Set<string>,
    doubtful: readonly DoubtfulTx[] = [],
  ): BankImportResult => {
    const warnings: BankImportWarning[] = [];
    if (accounts.length > 1) warnings.push("MULTIPLE_ACCOUNTS");
    if (accounts.includes(PAYPAL_ACCOUNT_ID)) warnings.push("ACCOUNT_WITHOUT_IBAN");
    else if (accounts.some((a) => !known.has(normalizeIban(a)))) warnings.push("UNKNOWN_ACCOUNT");
    if (importedCount === 0) warnings.push("NOTHING_NEW");
    if (planned.some((p) => p.tx.currency !== "EUR")) warnings.push("NON_EUR");
    if (planned.some((p) => p.tx.isReturn)) warnings.push("RETURNS");
    if (parsed.balanceOutOfRange > 0) warnings.push("BALANCE_OUT_OF_RANGE");
    if (parsed.mergedBatches > 0) warnings.push("BATCH_MERGED");
    warnings.push(...(firstDoc.notes ?? []));
    if (doubtful.some((d) => !d.imported)) warnings.push("DOUBTFUL_SKIPPED");
    if (doubtful.some((d) => d.imported)) warnings.push("DOUBTFUL_IMPORTED");
    return {
      status,
      importId,
      format: parsed.format,
      schemaVersion: parsed.schemaVersion,
      accountIban: firstIban ? maskIban(firstIban) : "",
      entryCount: parsed.entryCount,
      importedCount,
      duplicateCount,
      doubtfulCount: doubtful.length,
      doubtful: doubtful.slice(0, MAX_DOUBTFUL_LISTED).map(({ tx, ...d }) => ({
        bookingDate: tx.bookingDate.toISOString().slice(0, 10),
        amountCents: tx.amountCents,
        currency: tx.currency,
        direction: tx.direction,
        ...d,
      })),
      skippedCount: parsed.skippedCount,
      skippedReasons: parsed.skippedReasons,
      returnCount: planned.filter((p) => p.tx.isReturn).length,
      warnings,
      ...(csv && status === "preview"
        ? {
            sample: planned.slice(0, SAMPLE_SIZE).map(({ tx }) => ({
              bookingDate: tx.bookingDate.toISOString().slice(0, 10),
              amountCents: tx.amountCents,
              currency: tx.currency,
              direction: tx.direction,
              counterpartyName: tx.counterpartyName,
              remittance: tx.remittance,
            })),
          }
        : {}),
    };
  };

  const select = async (db: Db): Promise<ImportSelection> =>
    selectNewTransactions(planned, await loadStored(db, orgId, planned), await ownNames(db, orgId), await loadOthers(db, orgId, planned, firstDoc));

  const supplementMode = opts.supplementSource !== undefined;
  const existingImport = async (db: Db): Promise<{ id: string; createdAt: Date; debitsIncluded: boolean } | null> =>
    db.bankStatementImport.findUnique({
      where: { orgId_fileSha256: { orgId, fileSha256 } },
      select: { id: true, createdAt: true, debitsIncluded: true },
    });
  const duplicateError = (prior: { id: string; createdAt: Date; debitsIncluded: boolean }): BankImportDuplicateError =>
    new BankImportDuplicateError(prior.id, prior.createdAt, includeDebits && !prior.debitsIncluded);
  const supplementCounts = (list: readonly PlannedTx[]): { debits: number; credits: number; ownReturns: number } => ({
    debits: list.filter((p) => p.tx.direction === "DBIT").length,
    credits: list.filter((p) => p.tx.direction === "CRDT" && p.tx.kind !== "OWN_RETURN").length,
    ownReturns: list.filter((p) => p.tx.kind === "OWN_RETURN").length,
  });

  if (opts.dryRun) {
    const known = await knownIbans(dbInternal, orgId);
    const prior = supplementMode ? null : await existingImport(dbInternal);
    if (prior) {
      return {
        ...buildResult("preview", null, 0, planned.length, known),
        duplicateOf: { importId: prior.id, importedAt: prior.createdAt, supplementPossible: includeDebits && !prior.debitsIncluded },
      };
    }
    const { fresh, doubtful } = await select(dbInternal);
    if (fresh.length > MAX_STORED_TX) {
      throw new CamtFormatError("Zu viele neue Umsätze in einer Datei.", "TOO_MANY_ENTRIES");
    }
    const preview = buildResult("preview", null, fresh.length, planned.length - fresh.length, known, doubtful);
    return supplementMode ? { ...preview, supplement: supplementCounts(fresh) } : preview;
  }

  // Auszugsdatei(en) VOR der Transaktion write-once archivieren; jeder Archivfehler bricht den Import ab (fail-closed).
  // Eine bereits importierte Datei wird gar nicht erst angefasst. Scheitert die Transaktion danach (Konflikt, Grenzen),
  // bleibt die inhaltsadressierte Datei bewusst liegen (write-once, kein Loeschpfad); ein spaeterer Import derselben
  // Datei verwendet sie wieder ("gleicher Inhalt = vorhanden").
  let archived: ArchivedStatement[] | null = null;
  if (opts.skipEmpty === true) {
    const { fresh, doubtful } = await select(dbInternal);
    if (fresh.length === 0) return buildResult("imported", null, 0, planned.length, await knownIbans(dbInternal, orgId), doubtful);
  }
  if (includeDebits) {
    const prior = supplementMode ? null : await existingImport(dbInternal);
    if (prior) throw duplicateError(prior);
    archived = [];
    const now = opts.now ?? new Date();
    for (const [i, bytes] of opts.documents.entries()) {
      const { sha256, path, size } = await archiveStatementFile(orgId, bytes, archiveYear(parsedList[i]!, now), csv ? "csv" : isFeedFormat(firstDoc.format) ? "json" : "xml");
      archived.push({ sha256, path, size });
    }
  }

  const run = (): Promise<BankImportResult> =>
    dbInternal.$transaction(async (tx) => {
      await lockOrganization(tx, orgId);
      let importHash = fileSha256;
      if (opts.supplementSource !== undefined) {
        // Nachlese: laufende Nummer unter der Org-Sperre; der Hash ist je Quelle und Nummer eindeutig.
        const n = (await tx.bankStatementImport.count({ where: { orgId, sourceSha256: opts.supplementSource } })) + 1;
        importHash = supplementFileSha256(opts.supplementSource, n);
      } else {
        const prior = await existingImport(tx);
        if (prior) throw duplicateError(prior);
      }
      // Schalter zwischenzeitlich umgelegt: nicht mit dem falschen Umfang importieren.
      if ((await debitsEnabled(tx, orgId)) !== includeDebits) throw new BankImportConflictError();

      const { fresh, doubtful } = await select(tx);
      if (fresh.length > MAX_STORED_TX) {
        throw new CamtFormatError("Zu viele neue Umsätze in einer Datei.", "TOO_MANY_ENTRIES");
      }
      const duplicateCount = planned.length - fresh.length;
      const known = await knownIbans(tx, orgId);
      const result = buildResult("imported", null, fresh.length, duplicateCount, known, doubtful);
      if (supplementMode) result.supplement = supplementCounts(fresh);
      if (supplementMode && opts.skipEmptySupplement === true && fresh.length === 0) return result;

      const created = await tx.bankStatementImport.create({
        data: {
          orgId,
          fileSha256: importHash,
          ...(supplementMode ? { mode: "SUPPLEMENT", sourceSha256: opts.supplementSource } : {}),
          fileName: sanitizeFileName(opts.fileName),
          format: parsed.format,
          schemaVersion: parsed.schemaVersion,
          accountIban: firstIban ? normalizeIban(firstIban) : null,
          statementId: first?.statementId ?? null,
          seqNo: first?.seqNo ?? null,
          periodFrom: periodFrom ?? null,
          periodTo: periodTo ?? null,
          origin: opts.origin,
          ...(includeDebits ? { debitsIncluded: true, archiveJson: JSON.stringify(archived ?? []) } : {}),
          entryCount: result.entryCount,
          importedCount: result.importedCount,
          duplicateCount,
          skippedCount: result.skippedCount,
          warningsJson: result.warnings.length > 0 ? JSON.stringify(result.warnings) : null,
          createdBy: opts.actor,
        },
        select: { id: true },
      });

      for (const block of chunks(fresh, BLOCK)) {
        await tx.bankTransaction.createMany({
          data: block.map(({ accountIban, fingerprint, tx: t }) => ({
            orgId,
            importId: created.id,
            accountIban: normalizeIban(accountIban),
            fingerprint,
            bookingDate: t.bookingDate,
            valueDate: t.valueDate,
            amountCents: t.amountCents,
            currency: t.currency,
            direction: t.direction,
            counterpartyName: t.counterpartyName,
            counterpartyIban: t.counterpartyIban ? normalizeIban(t.counterpartyIban) : null,
            remittance: t.remittance,
            endToEndId: t.endToEndId,
            acctSvcrRef: t.acctSvcrRef,
            bankTxCode: t.bankTxCode,
            returnReason: t.returnReason,
            status: t.isReturn ? "RETURN" : "OPEN",
            kind: t.kind,
          })),
        });
      }
      for (const block of chunks(balances, BLOCK)) {
        await tx.bankStatementBalance.createMany({
          data: block.map((b) => ({
            orgId,
            importId: created.id,
            accountIban: b.accountIban,
            statementRef: b.statementRef,
            code: b.code,
            balanceDate: b.balanceDate,
            amountCents: b.amountCents,
            currency: b.currency,
          })),
        });
      }

      await appendChangeLog(tx, {
        orgId,
        entity: "BANK_IMPORT",
        entityId: created.id,
        action: "IMPORT",
        actor: opts.actor,
        at: opts.now ?? new Date(),
        diff: {
          name: sanitizeFileName(opts.fileName),
          sha256: importHash,
          format: result.format,
          accountIban: result.accountIban,
          periodFrom: periodFrom ?? null,
          periodTo: periodTo ?? null,
          importedCount: result.importedCount,
          duplicateCount,
          skippedCount: result.skippedCount,
          source: opts.source,
          ...(supplementMode ? { mode: "SUPPLEMENT" } : {}),
        },
      });
      await logActivity(tx, {
        orgId,
        entityType: "BANK_IMPORT",
        entityId: created.id,
        type: "BANK_STATEMENT_IMPORTED",
        actor: opts.actor,
        at: opts.now,
        data: {
          format: result.format,
          schemaVersion: result.schemaVersion,
          accountIban: result.accountIban,
          entryCount: result.entryCount,
          importedCount: result.importedCount,
          duplicateCount,
          skippedCount: result.skippedCount,
          ...(result.doubtfulCount > 0 ? { doubtfulCount: result.doubtfulCount, doubtful: result.doubtful } : {}),
          fileName: sanitizeFileName(opts.fileName),
          source: opts.source,
          ...(includeDebits ? { debitsIncluded: true, balanceCount: balances.length } : {}),
          ...(supplementMode ? { mode: "SUPPLEMENT" } : {}),
        },
      });
      return { ...result, importId: created.id };
    }, TX_OPTIONS);

  // Parallele Importe (ohne Zeilensperre, z. B. SQLite): Eindeutigkeit der Datei bzw. des Umsatzes greift.
  // Dieselbe Datei -> Duplikat; ueberlappende Datei -> einmal neu, dann sind die Umsaetze Duplikate.
  for (let attempt = 0; ; attempt++) {
    try {
      return await run();
    } catch (e) {
      if (!(e instanceof Prisma.PrismaClientKnownRequestError) || e.code !== "P2002") throw e;
      // Nur das Protokoll ist zusammengestossen, nicht die Datei: noch einmal.
      if (isChangeLogChainConflict(e) && attempt < 7) continue;
      if (!supplementMode) {
        const prior = await existingImport(dbInternal);
        if (prior) throw duplicateError(prior);
      }
      if (attempt >= (supplementMode ? 3 : 1)) throw new BankImportConflictError();
    }
  }
}
