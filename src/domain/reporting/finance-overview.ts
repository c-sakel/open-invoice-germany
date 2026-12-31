/**
 * Finanzübersicht eines Jahres: Einnahmen, Ausgaben, Ergebnis je Monat, voraussichtliche Umsatzsteuer je Zeitraum,
 * größte Lieferanten und Vorbereitung des Jahresabschlusses (EÜR). Rein lesend, je Firma, Aggregation in JavaScript.
 *
 * Bewusst unabhängig von der Buchhaltung (`src/domain/accounting`): Grundlage sind Belege und Zahlungen, nicht das Journal.
 * Die Übersicht ist deshalb eine Schätzung und keine Anlage EÜR oder Voranmeldung (`FINANCE_NOTE`).
 *
 * - Einnahmen: Zahlungen des Jahres nach Zahltag (§ 11 EStG), netto; der Steueranteil folgt dem Verhältnis Steuer/Brutto der
 *   Rechnung. Skonto und Verrechnungen mit Gutschriften sind kein Geld und zählen nicht (wie `cash-in.ts`).
 * - Einnahmen ohne eigene Rechnung (Rechnungen anderer Programme, Marktplatz, Zinsen, Zuschuesse): gebuchte zaehlen nach derselben
 *   Regel mit, Korrekturen und zurueckgenommene Zahlungen mindern.
 * - Ausgaben: Eingangsbelege nach BELEGDATUM (der Zahltag ist ohne Buchung nicht bekannt), ohne abgelehnte Belege und
 *   Dubletten; Lieferantengutschriften mindern. Belege ohne Betrag, Datum oder in Fremdwährung zählen nicht mit, sondern
 *   stehen in der Vorbereitungsliste. Ohne Steuerangabe zählt das Brutto (keine Vorsteuer, nie geraten).
 * - Umsatzsteuer: Ist (nach Zahltag) oder Soll (nach Rechnungsdatum); Vorsteuer nach Belegdatum.
 * - Kleinunternehmer: Ausgaben brutto, keine Vorsteuer, keine Umsatzsteuertabelle.
 * - Fremdwährung der Ausgangsseite: mit dem festgeschriebenen Kurs, ohne Kurs nicht gezählt.
 */
import { incomeDocs, incomeReceipts, openIncomes } from "@/domain/income/reporting";
import { z } from "zod";
import { dbInternal } from "@/lib/db";
import { berlinMidnight, berlinParts } from "@/lib/berlin-time";
import { mulDivRoundHalfUp } from "@/lib/money";
import { incomingManualSchema } from "@/schemas/incoming";
import { incomingFxOf } from "@/domain/accounting/incoming/fx-amounts";
import { getAccountingSettings } from "@/domain/accounting/settings";
import { periodMonths, vatReturnDue } from "@/domain/accounting/report/deadlines";
import { toEurCents } from "@/domain/fx/convert";
import { netShareCents } from "./revenue";

export const FINANCE_NOTE =
  "Schätzung aus Rechnungen, Zahlungen und Belegen. Keine Anlage EÜR und keine Voranmeldung: Abschreibungen, private Anteile, Bankgebühren und Zahlungen ohne Beleg fehlen.";

export const FINANCE_BASES = ["IST", "SOLL"] as const;
export type FinanceBasis = (typeof FINANCE_BASES)[number];

export const financeQuerySchema = z.object({
  year: z.coerce.number().int().min(2000).max(2099),
  basis: z.enum(FINANCE_BASES).optional(),
});

export interface FinanceMonth {
  /** 1..12 */
  month: number;
  incomeNetCents: number;
  expenseNetCents: number;
  resultCents: number;
  outputVatCents: number;
  inputVatCents: number;
  receiptCount: number;
}

export interface FinanceVatPeriod {
  /** "01".."12" oder "Q1".."Q4" */
  period: string;
  outputVatCents: number;
  inputVatCents: number;
  /** Positiv = Zahllast, negativ = Erstattung. */
  balanceCents: number;
  dueDate: Date;
  /** Zeitraum abgelaufen? Sonst ist der Wert ein Zwischenstand. */
  ended: boolean;
}

export interface FinanceSupplier {
  name: string;
  netCents: number;
  count: number;
}

export interface FinanceGap {
  supplier: string;
  /** Monate (1..12) ohne Beleg. */
  months: number[];
}

/** Offene Punkte vor dem Jahresabschluss, in der Reihenfolge der Abarbeitung. */
export const FINANCE_TASK_KEYS = [
  "RECEIPTS_WITHOUT_DATA",
  "RECEIPTS_UNCHECKED",
  "RECEIPTS_DUPLICATE",
  "RECEIPTS_WITHOUT_TAX",
  "RECEIPTS_FOREIGN_CURRENCY",
  "RECEIPTS_UNPAID",
  "RECEIPTS_UNBOOKED",
  "INVOICE_DRAFTS",
  "INVOICES_OPEN",
  "INCOMES_UNCHECKED",
  "INCOMES_OPEN",
  "PAYMENTS_WITHOUT_RATE",
  "POSTINGS_OPEN",
] as const;
export type FinanceTaskKey = (typeof FINANCE_TASK_KEYS)[number];

export interface FinanceTask {
  key: FinanceTaskKey;
  count: number;
  /** Summe in EUR, soweit bekannt. */
  cents: number | null;
  /** Bis zu `TASK_EXAMPLES` betroffene Eingangsbelege zum direkten Öffnen. */
  examples: { id: string; label: string; month: number | null }[];
}

export interface FinanceOverview {
  year: number;
  basis: FinanceBasis;
  smallBusiness: boolean;
  accountingEnabled: boolean;
  months: FinanceMonth[];
  totals: Omit<FinanceMonth, "month">;
  /** Leer bei Kleinunternehmern und ohne Voranmeldung. */
  vat: FinanceVatPeriod[];
  suppliers: FinanceSupplier[];
  gaps: FinanceGap[];
  tasks: FinanceTask[];
}

const TOP_SUPPLIERS = 10;
const TASK_EXAMPLES = 5;

const RECEIPT_SELECT = {
  id: true, status: true, originalFileName: true, docType: true, typeCode: true, duplicateOfId: true, receivedAt: true, issueDate: true, currency: true,
  netCents: true, taxCents: true, grossCents: true, supplierName: true, manualJson: true, bookedEntryId: true,
  fxCurrency: true, fxRateMicros: true, fxRateDate: true, fxRateSource: true,
} as const;

interface ReceiptRow {
  id: string;
  status: string;
  originalFileName: string;
  docType: string;
  typeCode: string | null;
  duplicateOfId: string | null;
  receivedAt: Date;
  issueDate: Date | null;
  currency: string | null;
  netCents: number | null;
  taxCents: number | null;
  grossCents: number | null;
  supplierName: string | null;
  manualJson: string | null;
  bookedEntryId: string | null;
  fxCurrency: string | null;
  fxRateMicros: number | null;
  fxRateDate: Date | null;
  fxRateSource: string | null;
}

interface Receipt {
  row: ReceiptRow;
  day: { year: number; month: number } | null;
  currency: string | null;
  grossCents: number | null;
  taxCents: number | null;
  supplier: string | null;
}

function manualOf(json: string | null): z.infer<typeof incomingManualSchema> | null {
  if (json === null) return null;
  try {
    const r = incomingManualSchema.safeParse(JSON.parse(json));
    return r.success ? r.data : null;
  } catch {
    return null;
  }
}

/** Wirksame Kopfdaten (Datei vor Handeingabe, wie `effectiveHeader`), Gutschriften negativ, mit gespeichertem Kurs in Euro. */
function readReceipt(row: ReceiptRow): Receipt {
  const m = manualOf(row.manualJson);
  const issue = row.issueDate ?? (m ? new Date(`${m.issueDate}T00:00:00.000Z`) : null);
  const grossRaw = row.grossCents ?? m?.grossCents ?? null;
  // Steuer nur aus derselben Quelle wie das Brutto; sonst passt der Anteil nicht zum Betrag.
  const taxRaw = row.grossCents !== null ? (row.taxCents ?? (row.netCents !== null ? row.grossCents - row.netCents : (m?.taxCents ?? null))) : (m?.taxCents ?? (m?.netCents !== undefined && grossRaw !== null ? grossRaw - m.netCents : null));
  const credit = row.docType === "CREDIT_NOTE" || row.typeCode === "381";
  const sign = (v: number | null): number | null => (v === null ? null : credit ? (v === 0 ? 0 : -Math.abs(v)) : v);
  const parts = issue === null ? null : berlinParts(issue);
  const currency = row.currency ?? m?.currency ?? null;
  const fx = incomingFxOf(row, currency, grossRaw);
  const eur = (v: number | null): number | null => (v === null || fx === null ? v : toEurCents(v, fx.rateMicros));
  return {
    row,
    day: parts === null ? null : { year: parts.year, month: parts.month },
    currency: fx === null ? currency : "EUR",
    grossCents: sign(eur(grossRaw)),
    taxCents: sign(eur(taxRaw)),
    supplier: (row.supplierName ?? m?.supplierName ?? "").trim() || null,
  };
}

/** `amount` × `part` / `whole` kaufmännisch gerundet, Vorzeichen von `amount`; Gesamtbetrag 0 ergibt 0. */
function shareOf(amount: number, part: number, whole: number): number {
  if (whole === 0 || part === 0 || amount === 0) return 0;
  const v = mulDivRoundHalfUp(Math.abs(amount), Math.abs(part), Math.abs(whole));
  return amount < 0 ? -v : v;
}

/** Fremdwährung → EUR mit dem Kurs des Belegs (Mikro-Einheiten je 1 EUR); ohne Kurs null. */
function toEur(cents: number, inv: { currency: string; fxRateMicros: number | null; fxOverrideMicros: number | null }): number | null {
  if (inv.currency === "EUR") return cents;
  const rate = inv.fxOverrideMicros ?? inv.fxRateMicros;
  if (rate === null || rate <= 0) return null;
  const v = mulDivRoundHalfUp(Math.abs(cents), 1_000_000, rate);
  return cents < 0 ? -v : v;
}

/**
 * Lieferanten, die in den meisten Monaten einen Beleg haben, aber in einzelnen nicht: vermutlich fehlt dort einer.
 * Regel: mindestens drei Monate mit Beleg und Belege in mindestens 60 % der Monate vom ersten Beleg bis `lastMonth`.
 */
export function findReceiptGaps(monthsBySupplier: ReadonlyMap<string, ReadonlySet<number>>, lastMonth: number): FinanceGap[] {
  const out: FinanceGap[] = [];
  for (const [supplier, set] of monthsBySupplier) {
    const seen = [...set].filter((m) => m <= lastMonth);
    if (seen.length < 3) continue;
    const first = Math.min(...seen);
    const span = lastMonth - first + 1;
    if (seen.length * 10 < span * 6) continue;
    const missing: number[] = [];
    for (let m = first; m <= lastMonth; m++) if (!set.has(m)) missing.push(m);
    if (missing.length > 0) out.push({ supplier, months: missing });
  }
  return out.sort((a, b) => b.months.length - a.months.length || a.supplier.localeCompare(b.supplier, "de"));
}

const sum = (values: readonly number[]): number => values.reduce((a, b) => a + b, 0);

export async function financeOverview(orgId: string, raw: { year: number; basis?: FinanceBasis }, now: Date = new Date()): Promise<FinanceOverview> {
  const { year, basis: wantedBasis } = financeQuerySchema.parse(raw);
  const from = berlinMidnight(year, 1, 1);
  const to = berlinMidnight(year + 1, 1, 1);
  const invoiceSelect = { currency: true, fxRateMicros: true, fxOverrideMicros: true, netTotalCents: true, taxTotalCents: true, grossTotalCents: true, payableCents: true, roundingCents: true } as const;

  const [org, settings, fiscalYear, payments, invoices, receiptRows, drafts, openInvoices, openTasks, incomes, incomePaid, incomeOpen, incomeDrafts] = await Promise.all([
    dbInternal.organization.findUnique({ where: { id: orgId }, select: { smallBusiness: true } }),
    getAccountingSettings(orgId),
    dbInternal.fiscalYear.findUnique({ where: { orgId_year: { orgId, year } }, select: { taxation: true, vatPeriod: true, permanentExtension: true } }),
    dbInternal.payment.findMany({
      where: { invoice: { orgId, status: { not: "DRAFT" } }, paidAt: { gte: from, lt: to }, isSkonto: false, method: { notIn: ["CREDIT_NOTE", "SKONTO"] } },
      select: { amountCents: true, paidAt: true, invoice: { select: invoiceSelect } },
    }),
    dbInternal.invoice.findMany({
      where: { orgId, status: { not: "DRAFT" }, issueDate: { gte: from, lt: to } },
      select: { ...invoiceSelect, issueDate: true, type: true },
    }),
    // Belegdatum kann nur in der Handeingabe stehen: ohne Datum aus der Datei alle ab Jahresbeginn eingegangenen lesen.
    dbInternal.incomingInvoice.findMany({
      where: { orgId, status: { not: "REJECTED" }, OR: [{ issueDate: { gte: from, lt: to } }, { issueDate: null, receivedAt: { gte: from } }] },
      select: RECEIPT_SELECT,
    }),
    dbInternal.invoice.count({ where: { orgId, status: "DRAFT", issueDate: { gte: from, lt: to } } }),
    dbInternal.invoice.findMany({
      where: { orgId, status: { in: ["FINALIZED", "SENT", "PARTIALLY_PAID"] }, type: { not: "CREDIT_NOTE" }, issueDate: { gte: from, lt: to } },
      select: { currency: true, grossTotalCents: true, payableCents: true, paidAmountCents: true, fxRateMicros: true, fxOverrideMicros: true },
    }),
    dbInternal.postingTask.count({ where: { orgId, status: { in: ["PENDING", "BLOCKED"] } } }),
    incomeDocs(orgId, { gte: from, lt: to }),
    incomeReceipts(orgId, { gte: from, lt: to }),
    openIncomes(orgId, { gte: from, lt: to }),
    // Ohne erkanntes Datum zaehlt der Tag des Hochladens.
    dbInternal.externalIncome.count({ where: { orgId, status: "DRAFT", OR: [{ issueDate: { gte: from, lt: to } }, { issueDate: null, createdAt: { gte: from, lt: to } }] } }),
  ]);

  const smallBusiness = org?.smallBusiness ?? false;
  const accountingEnabled = settings.enabled;
  const basis: FinanceBasis = wantedBasis ?? (fiscalYear?.taxation === "IST" ? "IST" : "SOLL");
  const months: FinanceMonth[] = Array.from({ length: 12 }, (_, i) => ({ month: i + 1, incomeNetCents: 0, expenseNetCents: 0, resultCents: 0, outputVatCents: 0, inputVatCents: 0, receiptCount: 0 }));

  let paymentsWithoutRate = 0;
  for (const p of payments) {
    const eur = toEur(p.amountCents, p.invoice);
    if (eur === null) {
      paymentsWithoutRate++;
      continue;
    }
    const tax = shareOf(eur, p.invoice.taxTotalCents, p.invoice.grossTotalCents);
    const m = months[berlinParts(p.paidAt).month - 1];
    m.incomeNetCents += eur - tax;
    if (basis === "IST") m.outputVatCents += tax;
  }
  if (basis === "SOLL") {
    for (const inv of invoices) {
      // Schlussrechnung: nur der Anteil, der nicht schon auf den Abschlägen steht (gleiche Regel wie der Umsatz).
      const share = netShareCents(inv);
      const tax = toEur(shareOf(share, inv.taxTotalCents, inv.netTotalCents), inv);
      if (tax === null) continue;
      months[berlinParts(inv.issueDate).month - 1].outputVatCents += inv.type === "CREDIT_NOTE" ? (tax === 0 ? 0 : -Math.abs(tax)) : tax;
    }
  }

  for (const p of incomePaid) {
    const tax = shareOf(p.amountCents, p.taxCents, p.grossCents);
    const m = months[berlinParts(p.paidAt).month - 1];
    m.incomeNetCents += p.amountCents - tax;
    if (basis === "IST") m.outputVatCents += tax;
  }
  if (basis === "SOLL") for (const d of incomes) months[berlinParts(d.issueDate).month - 1].outputVatCents += d.taxCents;

  // Belege ohne Datum gehören für die Vorbereitungsliste zum Eingangsjahr.
  const receipts = receiptRows.map(readReceipt).filter((r) => (r.day !== null ? r.day.year === year : berlinParts(r.row.receivedAt).year === year));
  const tasks = new Map<FinanceTaskKey, FinanceTask>();
  const add = (key: FinanceTaskKey, count: number, cents: number | null = null, receipt?: Receipt): void => {
    if (count === 0) return;
    const t = tasks.get(key) ?? { key, count: 0, cents: null, examples: [] };
    t.count += count;
    if (cents !== null) t.cents = (t.cents ?? 0) + cents;
    if (receipt !== undefined && t.examples.length < TASK_EXAMPLES) t.examples.push({ id: receipt.row.id, label: receipt.supplier ?? receipt.row.originalFileName, month: receipt.day?.month ?? null });
    tasks.set(key, t);
  };

  const suppliers = new Map<string, FinanceSupplier>();
  const monthsBySupplier = new Map<string, Set<number>>();
  for (const r of receipts) {
    if (r.row.duplicateOfId !== null) {
      add("RECEIPTS_DUPLICATE", 1, null, r);
      continue;
    }
    if (r.row.docType === "OTHER") continue;
    if (r.row.status === "NEW") add("RECEIPTS_UNCHECKED", 1, null, r);
    if (r.day === null || r.grossCents === null || r.currency === null) {
      add("RECEIPTS_WITHOUT_DATA", 1, null, r);
      continue;
    }
    const m = months[r.day.month - 1];
    m.receiptCount++;
    if (r.supplier !== null) {
      const set = monthsBySupplier.get(r.supplier) ?? new Set<number>();
      set.add(r.day.month);
      monthsBySupplier.set(r.supplier, set);
    }
    if (r.currency !== "EUR") {
      add("RECEIPTS_FOREIGN_CURRENCY", 1, null, r);
      continue;
    }
    if (accountingEnabled && r.row.bookedEntryId === null) add("RECEIPTS_UNBOOKED", 1, null, r);
    if (r.row.status === "APPROVED") add("RECEIPTS_UNPAID", 1, r.grossCents, r);
    // Ein Eigenbeleg ist keine Rechnung und trägt nie Vorsteuer.
    const ownReceipt = r.row.docType === "OWN_RECEIPT";
    if (r.taxCents === null && !smallBusiness && !ownReceipt) add("RECEIPTS_WITHOUT_TAX", 1, r.grossCents, r);
    const inputVat = smallBusiness || ownReceipt ? 0 : (r.taxCents ?? 0);
    const net = r.grossCents - inputVat;
    m.expenseNetCents += net;
    m.inputVatCents += inputVat;
    const name = r.supplier ?? "Ohne Lieferant";
    const s = suppliers.get(name) ?? { name, netCents: 0, count: 0 };
    s.netCents += net;
    s.count++;
    suppliers.set(name, s);
  }
  for (const inv of openInvoices) {
    const open = toEur((inv.payableCents ?? inv.grossTotalCents) - inv.paidAmountCents, inv);
    if (open !== null && open <= 0) continue;
    add("INVOICES_OPEN", 1, open);
  }
  for (const i of incomeOpen) add("INCOMES_OPEN", 1, i.openCents);
  add("INCOMES_UNCHECKED", incomeDrafts);
  add("INVOICE_DRAFTS", drafts);
  add("PAYMENTS_WITHOUT_RATE", paymentsWithoutRate);
  if (accountingEnabled) add("POSTINGS_OPEN", openTasks);
  for (const m of months) m.resultCents = m.incomeNetCents - m.expenseNetCents;

  const vatPeriod = fiscalYear?.vatPeriod ?? settings.vatPeriod;
  const extension = fiscalYear?.permanentExtension ?? settings.permanentExtension;
  const today = berlinParts(now);
  // Letzter abgelaufener Monat des Jahres (0 = noch keiner).
  const lastEnded = year < today.year ? 12 : year > today.year ? 0 : today.month - 1;
  const periods = smallBusiness || vatPeriod === "NONE" ? [] : vatPeriod === "MONTH" ? months.map((m) => String(m.month).padStart(2, "0")) : ["Q1", "Q2", "Q3", "Q4"];
  const vat = periods.map((period): FinanceVatPeriod => {
    const { firstMonth, lastMonth } = periodMonths(period);
    const slice = months.slice(firstMonth - 1, lastMonth);
    const outputVatCents = sum(slice.map((m) => m.outputVatCents));
    const inputVatCents = sum(slice.map((m) => m.inputVatCents));
    return { period, outputVatCents, inputVatCents, balanceCents: outputVatCents - inputVatCents, dueDate: vatReturnDue(year, period, extension), ended: lastMonth <= lastEnded };
  });

  const total = (pick: (m: FinanceMonth) => number): number => sum(months.map(pick));
  return {
    year,
    basis,
    smallBusiness,
    accountingEnabled,
    months,
    totals: {
      incomeNetCents: total((m) => m.incomeNetCents),
      expenseNetCents: total((m) => m.expenseNetCents),
      resultCents: total((m) => m.resultCents),
      outputVatCents: total((m) => m.outputVatCents),
      inputVatCents: total((m) => m.inputVatCents),
      receiptCount: total((m) => m.receiptCount),
    },
    vat,
    suppliers: [...suppliers.values()].sort((a, b) => b.netCents - a.netCents || a.name.localeCompare(b.name, "de")).slice(0, TOP_SUPPLIERS),
    gaps: findReceiptGaps(monthsBySupplier, lastEnded),
    tasks: FINANCE_TASK_KEYS.flatMap((key) => tasks.get(key) ?? []),
  };
}

/** Jahre mit Rechnungen, Zahlungen oder Belegen (aufsteigend), immer mit dem laufenden Jahr; höchstens die letzten zehn. */
export async function financeYears(orgId: string, now: Date = new Date()): Promise<number[]> {
  const current = berlinParts(now).year;
  const [inv, inc, rec] = await Promise.all([
    dbInternal.invoice.findFirst({ where: { orgId, status: { not: "DRAFT" } }, orderBy: { issueDate: "asc" }, select: { issueDate: true } }),
    dbInternal.externalIncome.findFirst({ where: { orgId, status: "CONFIRMED", issueDate: { not: null } }, orderBy: { issueDate: "asc" }, select: { issueDate: true } }),
    dbInternal.incomingInvoice.findFirst({ where: { orgId, issueDate: { not: null } }, orderBy: { issueDate: "asc" }, select: { issueDate: true } }),
  ]);
  const starts = [inv?.issueDate, inc?.issueDate, rec?.issueDate].flatMap((d) => (d ? [berlinParts(d).year] : []));
  const first = Math.max(Math.min(current, ...starts), current - 9);
  return Array.from({ length: current - first + 1 }, (_, i) => first + i);
}
