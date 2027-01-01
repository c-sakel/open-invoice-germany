/**
 * Checkliste zum Jahreswechsel. Was sich aus den Daten ergibt, wird bei jedem Aufruf geprueft (nur Zaehlabfragen und vorhandene
 * Auswertungen, nichts wird gespeichert); gespeichert sind allein die Haken von Hand (`YearEndCheck`, je Firma und Jahr).
 * Offene Posten zaehlen bis zum 31.12. des Jahres, auch aeltere. Punkte der Buchhaltung gibt es nur, wenn sie eingeschaltet ist
 * und das Jahr zur Buchfuehrung gehoert.
 */
import { dbInternal } from "@/lib/db";
import { berlinDateKey, berlinParts, berlinYearStart } from "@/lib/berlin-time";
import { ValidationError } from "@/domain/errors";
import { countMissingReceipts } from "@/domain/accounting/bank/receipts";
import { previewDepreciation } from "@/domain/accounting/asset/depreciation-run";
import { listCashBooks } from "@/domain/accounting/cash/read";
import { readFiscalYearVat } from "@/domain/accounting/fiscal-year";
import { effectiveHeader, INCOMING_DOC_SELECT } from "@/domain/accounting/incoming/read";
import { specialPrepaymentDue } from "@/domain/accounting/report/deadlines";
import { listVatElsewhere } from "@/domain/accounting/report/vat/elsewhere";
import { openVatReturns, type OpenVatReturn } from "@/domain/accounting/report/vat/open-returns";
import { accountingScope, paymentsToAssignWhere, receiptsToBookWhere, receiptsToCheckWhere } from "@/domain/dashboard/todo";
import { invoiceStatusWhere } from "@/domain/invoice/list";
import { loadOssConfig } from "@/domain/oss/config";
import { openOssReturns, type OpenOssReturn } from "@/domain/oss/report";
import { stockInUse } from "@/domain/stock/levels";
import { readBackupStatus } from "@/domain/system/health";
import { WATCHDOG_BACKUP_MAX_AGE_MS } from "@/domain/system/watchdog";
import { openSupplierInvoices } from "@/domain/transfer/payables";
import { recordedChange } from "@/domain/audit/record";

/** Reihenfolge = Reihenfolge der Liste. */
export const YEAR_END_KEYS = [
  "DRAFTS",
  "INCOME_DRAFTS",
  "OVERDUE",
  "PRICES",
  "RECEIPTS",
  "SUPPLIERS_UNPAID",
  "PAYMENTS",
  "MISSING_RECEIPTS",
  "CASH",
  "TRAVEL",
  "STOCK",
  "WITHDRAWAL",
  "DEPRECIATION",
  "VAT_RETURNS",
  "OSS_RETURNS",
  "EXTENSION",
  "TAX_RETURNS",
  "NEW_YEAR",
  "BACKUP",
  "ARCHIVE_EXPORT",
] as const;
export type YearEndKey = (typeof YEAR_END_KEYS)[number];

/** LATER = geht noch nicht (z. B. Kasse zaehlen vor dem 31.12.), zaehlt weder als offen noch als erledigt. */
export type YearEndState = "DONE" | "OPEN" | "LATER";

export interface YearEndItem {
  key: YearEndKey;
  state: YearEndState;
  /** true = aus den Daten nicht pruefbar, nur von Hand abzuhaken. */
  manual: boolean;
  /** Anzahl der offenen (bei WITHDRAWAL der gebuchten) Vorgaenge. */
  count: number;
  /** Von Hand abgehakt (Berliner Tag); nur, wenn der Punkt nicht ohnehin erledigt ist. */
  checkedOn: string | null;
  /** Nur VAT_RETURNS: die Meldung mit der aeltesten Frist. */
  vat?: OpenVatReturn;
  /** Nur OSS_RETURNS: die Meldung mit der aeltesten Frist. */
  oss?: OpenOssReturn;
  /** Genauer Grund, den die Oberflaeche ausschreibt. */
  detail?: "ASSET_CANDIDATES" | "EXTENSION_OFF" | "NEXT_YEAR_MISSING" | "PREPAYMENT";
  /** Tag zum Punkt: Frist (EXTENSION) bzw. letzte Sicherung (BACKUP), JJJJ-MM-TT. */
  day?: string;
}

export interface YearEndChecklist {
  year: number;
  /** Buchhaltungspunkte dabei? */
  accounting: boolean;
  /** Buchhaltung an, das Jahr liegt aber vor ihrem Beginn (Berliner Tag des Beginns). */
  accountingFrom: string | null;
  /** Das Jahr ist vorbei; vorher kommen noch Vorgaenge dazu. */
  yearOver: boolean;
  items: YearEndItem[];
  done: number;
}

export const YEAR_END_MIN = 2000;
export const YEAR_END_MAX = 2999;

/** Ohne Angabe: ab Juli das laufende Jahr, davor das vergangene. */
export function defaultYearEndYear(now: Date): number {
  const { year, month } = berlinParts(now);
  return month >= 7 ? year : year - 1;
}

type Auto = Omit<YearEndItem, "checkedOn" | "manual">;
const open = (key: YearEndKey, count: number): Auto => ({ key, count, state: count > 0 ? "OPEN" : "DONE" });

/** Ungebuchte bzw. ungepruefte Belege bis Jahresende. Von Hand erfasste tragen ihr Datum nur in der Erfassung; ohne jedes Datum zaehlt der Eingang. */
async function openReceipts(where: ReturnType<typeof receiptsToBookWhere>, end: Date): Promise<number> {
  const [dated, late] = await Promise.all([
    dbInternal.incomingInvoice.count({ where: { AND: [where, { OR: [{ issueDate: { lt: end } }, { issueDate: null, receivedAt: { lt: end } }] }] } }),
    dbInternal.incomingInvoice.findMany({ where: { AND: [where, { issueDate: null, receivedAt: { gte: end } }] }, select: { ...INCOMING_DOC_SELECT, receivedAt: true } }),
  ]);
  // Im Januar hochgeladen und noch ohne Datum: kann ins alte Jahr gehoeren, also nicht "alles erledigt" melden.
  const unclearUntil = new Date(end.getTime() + 31 * 86_400_000);
  return dated + late.filter((r) => { const day = effectiveHeader(r).issueDate; return day ? day < end : r.receivedAt < unclearUntil; }).length;
}

/** Einnahmen, die noch Entwurf sind (hochgeladen oder angefangen); ohne Rechnungsdatum zaehlt der Tag, an dem sie dazukamen. Null = die Firma nutzt das nicht. */
async function incomeDrafts(orgId: string, end: Date): Promise<number | null> {
  const drafts = await dbInternal.externalIncome.count({ where: { orgId, status: "DRAFT", OR: [{ issueDate: { lt: end } }, { issueDate: null, createdAt: { lt: end } }] } });
  return drafts > 0 || (await dbInternal.externalIncome.findFirst({ where: { orgId }, select: { id: true } })) ? drafts : null;
}

/** Benutzte Kassen, die nach ihrer letzten Bewegung des Jahres (und vor der ersten im neuen) nicht gezaehlt wurden. */
async function uncountedCashBooks(orgId: string, end: Date): Promise<{ used: number; uncounted: number }> {
  let used = 0;
  let uncounted = 0;
  for (const book of await listCashBooks(orgId)) {
    if (book.archived) continue;
    const where = { orgId, cashBookId: book.id };
    const [last, next] = await Promise.all([
      dbInternal.cashEntry.findFirst({ where: { ...where, entryDate: { lt: end } }, orderBy: { entryDate: "desc" }, select: { entryDate: true } }),
      dbInternal.cashEntry.findFirst({ where: { ...where, entryDate: { gte: end }, kind: { not: "COUNT_DIFF" } }, orderBy: { entryDate: "asc" }, select: { entryDate: true } }),
    ]);
    if (!last) continue;
    used += 1;
    const counted = await dbInternal.cashCount.findFirst({ where: { ...where, countDate: { gte: last.entryDate, ...(next ? { lt: next.entryDate } : {}) } }, select: { id: true } });
    if (!counted) uncounted += 1;
  }
  return { used, uncounted };
}

async function bookedWithdrawals(orgId: string, year: number): Promise<number> {
  const keys = (await dbInternal.bookingCategory.findMany({ where: { orgId, direction: "WITHDRAWAL" }, select: { key: true } })).map((c) => c.key);
  if (keys.length === 0) return 0;
  return dbInternal.journalEntry.count({ where: { orgId, fiscalYear: year, reversesEntryId: null, reversedBy: { is: null }, lines: { some: { categoryKey: { in: keys } } } } });
}

async function depreciation(orgId: string, year: number, now: Date): Promise<Auto> {
  const p = await previewDepreciation(orgId, year, { now });
  if (p.candidates.length > 0) return { ...open("DEPRECIATION", p.candidates.length), detail: "ASSET_CANDIDATES" };
  const item = open("DEPRECIATION", p.items.filter((i) => i.reason !== "ALREADY_BOOKED" && i.reason !== "DISPOSED" && i.reason !== "CANCELLED").length);
  // Der Lauf bucht zum 31.12. und geht fruehestens am Tag davor.
  return item.state === "OPEN" && berlinDateKey(now) < `${year}-12-30` ? { ...item, state: "LATER" } : item;
}

/** Dauerfristverlaengerung des neuen Jahres: monatlich braucht sie jedes Jahr die Sondervorauszahlung, vierteljaehrlich gilt sie weiter. */
async function extension(orgId: string, nextYear: number, now: Date): Promise<Auto | null> {
  const exists = await dbInternal.fiscalYear.findUnique({ where: { orgId_year: { orgId, year: nextYear } }, select: { id: true } });
  if (!exists) return { ...open("EXTENSION", 1), detail: "NEXT_YEAR_MISSING" };
  const vat = await readFiscalYearVat(dbInternal, orgId, nextYear);
  if (vat.vatPeriod === "NONE") return null;
  if (!vat.permanentExtension) return { ...open("EXTENSION", 1), detail: "EXTENSION_OFF" };
  if (vat.vatPeriod !== "MONTH") return open("EXTENSION", 0);
  const marked = await dbInternal.taxReportSnapshot.findFirst({ where: { orgId, year: nextYear, kind: "SVZ" }, select: { id: true } });
  if (marked || (await listVatElsewhere(orgId, [nextYear])).some((e) => e.kind === "SVZ")) return open("EXTENSION", 0);
  return { key: "EXTENSION", count: 1, state: now < berlinYearStart(nextYear) ? "LATER" : "OPEN", detail: "PREPAYMENT", day: specialPrepaymentDue(nextYear).toISOString().slice(0, 10) };
}

async function vatReturns(orgId: string, year: number, yearOver: boolean, now: Date): Promise<Auto | null> {
  if ((await readFiscalYearVat(dbInternal, orgId, year)).vatPeriod === "NONE") return null;
  const rows = (await openVatReturns(orgId, now, [year])).filter((r) => r.kind === "USTVA");
  if (rows.length > 0) return { ...open("VAT_RETURNS", rows.length), vat: rows[0] };
  return { key: "VAT_RETURNS", count: 0, state: yearOver ? "DONE" : "LATER" };
}

/** OSS-Meldungen des Jahres; null ohne One-Stop-Shop in diesem Jahr. Braucht keine Buchhaltung. */
async function ossReturns(orgId: string, year: number, yearOver: boolean, now: Date): Promise<Auto | null> {
  const { since } = await loadOssConfig(orgId);
  if (since === null || since >= berlinYearStart(year + 1)) return null;
  const rows = (await openOssReturns(orgId, now)).filter((r) => r.year === year);
  if (rows.length > 0) return { ...open("OSS_RETURNS", rows.length), oss: rows[0] };
  return { key: "OSS_RETURNS", count: 0, state: yearOver ? "DONE" : "LATER" };
}

/** Sicherung: nur pruefbar, wenn der Server sie meldet (BACKUP_STATUS_FILE), sonst von Hand. */
async function backup(now: Date): Promise<Auto & { manual: boolean }> {
  if (!process.env.BACKUP_STATUS_FILE) return { key: "BACKUP", count: 0, state: "OPEN", manual: true };
  const status = await readBackupStatus();
  const last = status ? new Date(status.lastOkAt) : null;
  const fresh = last !== null && now.getTime() - last.getTime() <= WATCHDOG_BACKUP_MAX_AGE_MS;
  return { ...open("BACKUP", fresh ? 0 : 1), manual: false, ...(last ? { day: berlinDateKey(last) } : {}) };
}

export async function yearEndChecklist(orgId: string, year: number, now: Date = new Date()): Promise<YearEndChecklist> {
  if (!Number.isInteger(year) || year < YEAR_END_MIN || year > YEAR_END_MAX) throw new ValidationError("Dieses Jahr geht nicht.");
  const end = berlinYearStart(year + 1);
  const yearOver = now >= end;
  const [scope, fiscalYear, checks] = await Promise.all([
    accountingScope(orgId),
    dbInternal.fiscalYear.findUnique({ where: { orgId_year: { orgId, year } }, select: { id: true } }),
    dbInternal.yearEndCheck.findMany({ where: { orgId, year }, select: { key: true, doneAt: true } }),
  ]);
  const books = scope.on && fiscalYear !== null && (scope.start === null || scope.start < end);
  /** Buchhaltung an, aber nicht fuer dieses Jahr: Belege und Zahlungen von damals sind hier nicht zu bearbeiten. */
  const beforeStart = scope.on && !books;
  const manual = (key: YearEndKey): Auto & { manual: true } => ({ key, count: 0, state: "OPEN", manual: true });
  const found: (Auto & { manual?: boolean })[] = [];

  const [drafts, overdue, stock, unpaid, incomes, oss] = await Promise.all([
    dbInternal.invoice.count({ where: { orgId, status: "DRAFT", issueDate: { lt: end } } }),
    dbInternal.invoice.count({ where: { AND: [{ orgId, issueDate: { lt: end } }, invoiceStatusWhere("overdue", now) ?? {}] } }),
    stockInUse(orgId),
    openSupplierInvoices(orgId),
    incomeDrafts(orgId, end),
    ossReturns(orgId, year, yearOver, now),
  ]);
  found.push(open("DRAFTS", drafts), open("OVERDUE", overdue), manual("PRICES"), manual("TAX_RETURNS"), manual("ARCHIVE_EXPORT"), await backup(now));
  if (stock) found.push(manual("STOCK"));
  if (oss) found.push(oss);
  if (incomes !== null) found.push(open("INCOME_DRAFTS", incomes));

  if (!beforeStart) {
    const [receipts, payments] = await Promise.all([
      openReceipts(books ? receiptsToBookWhere(orgId, scope.start) : receiptsToCheckWhere(orgId), end),
      // Buchungstage der Bank sind Kalendertage als UTC-Mitternacht.
      dbInternal.bankTransaction.count({ where: { AND: [paymentsToAssignWhere(orgId, scope), { bookingDate: { lt: new Date(Date.UTC(year + 1, 0, 1)) } }] } }),
    ]);
    // Mit Buchhaltung zaehlen ungebuchte Belege schon unter RECEIPTS.
    const due = unpaid.filter((r) => (!books || r.booked) && r.issueDate !== null && r.issueDate < end && (scope.start === null || r.issueDate >= scope.start));
    found.push(open("RECEIPTS", receipts), open("PAYMENTS", payments), open("SUPPLIERS_UNPAID", due.length));
  }

  if (books) {
    const [missing, cash, withdrawals, vat, ext, next] = await Promise.all([
      countMissingReceipts(orgId, 0, yearOver ? new Date(end.getTime() - 1) : now),
      uncountedCashBooks(orgId, end),
      bookedWithdrawals(orgId, year),
      vatReturns(orgId, year, yearOver, now),
      extension(orgId, year + 1, now),
      dbInternal.fiscalYear.findUnique({ where: { orgId_year: { orgId, year: year + 1 } }, select: { id: true } }),
    ]);
    found.push(open("MISSING_RECEIPTS", missing), manual("TRAVEL"), open("NEW_YEAR", next ? 0 : 1), await depreciation(orgId, year, now));
    if (cash.used > 0) found.push(berlinDateKey(now) < `${year}-12-31` ? { key: "CASH", count: cash.used, state: "LATER" } : open("CASH", cash.uncounted));
    found.push({ key: "WITHDRAWAL", count: withdrawals, state: withdrawals > 0 ? "DONE" : "OPEN" });
    if (vat) found.push(vat);
    if (ext) found.push(ext);
  }

  const checked = new Map(checks.map((c) => [c.key, berlinDateKey(c.doneAt)]));
  const items = found
    .map((f): YearEndItem => {
      const checkedOn = f.state === "DONE" ? null : (checked.get(f.key) ?? null);
      return { ...f, manual: f.manual === true, checkedOn, state: checkedOn === null ? f.state : "DONE" };
    })
    .sort((a, b) => YEAR_END_KEYS.indexOf(a.key) - YEAR_END_KEYS.indexOf(b.key));
  return { year, accounting: books, accountingFrom: beforeStart && scope.start ? berlinDateKey(scope.start) : null, yearOver, items, done: items.filter((i) => i.state === "DONE").length };
}

/** Haken von Hand setzen oder entfernen. */
export async function setYearEndCheck(orgId: string, year: number, key: YearEndKey, done: boolean, actor: string, now: Date = new Date()): Promise<void> {
  const id = { orgId, year, key };
  await recordedChange({ orgId, actor, at: now }, { table: "YEAR_END_CHECK", where: id }, async (tx) => {
    if (done) await tx.yearEndCheck.upsert({ where: { orgId_year_key: id }, create: { ...id, doneBy: actor, doneAt: now }, update: {} });
    else await tx.yearEndCheck.deleteMany({ where: id });
  });
}
