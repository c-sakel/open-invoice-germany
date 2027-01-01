/**
 * DATEV-Stapel aus dem Journal: baut je Monat den Buchungsstapel aller Buchungen (alle Herkünfte), dazu Debitoren, Kreditoren,
 * Kontenbeschriftungen, Kontensummen und Protokoll. Schreibt nur fehlende Personenkontonummern (in der Transaktion des Aufrufers).
 *
 * Nie doppelt: aufgenommen wird nur, was noch in keinem Export steht (`JournalExportItem`, weder LEGACY noch JOURNAL) und in
 * keinem unvollständigen Geschäftsjahr (PARTIAL) liegt. Nachträge: Monate, die schon ein Stapel enthielt und die wieder
 * unübergebene Buchungen haben, kommen mit jedem Stapel als eigene Datei mit.
 *
 * Steht ein Teil eines Vorgangs schon im bisherigen Export, führt der Stapel dessen Umsatzsteuer wie dort (`legacy-tax.ts`).
 *
 * Interne Angaben (Begründung, interne Notizen) stehen weder im Stapel noch im Protokoll.
 */
import { kost1ByEntry } from "@/domain/cost-center/journal";
import { incomeRefs } from "@/domain/income/refs";
import type { Prisma } from "@/generated/prisma/client";
import { berlinDateKey, berlinMonthKey } from "@/lib/berlin-time";
import { chunkIds } from "@/lib/id-filter";
import { normalizeVatId, vatIdFormatProblem } from "@/lib/vat-id";
import { col, csvTable, CSV_BOM } from "@/domain/export/csv-writer";
import { assignDebtorAccountsWithinTx } from "@/domain/export/datev/debtors";
import { debtorRow } from "@/domain/export/datev/debtor-file";
import { DatevExportError } from "@/domain/export/datev/errors";
import { BOOKING_FIELDS, DEBTOR_FIELDS } from "@/domain/export/datev/fields";
import { amount, belegfeld, datevFile, ddmm, encodeCp1252, headerLine, text, unmappableChars, type CellValue } from "@/domain/export/datev/format";
import { nextMonth } from "@/domain/export/datev/late";
import { buyerOf, monthOf, monthStartOf } from "@/domain/export/datev/load";
import { collectZip, contentSha, EMPTY_SHA, fiscalYearStart, monthLabel, padAccount, sha, type PlannedFile } from "@/domain/export/datev/plan";
import { accountRules, getDatevSettings, toConfig, type DatevSettingsView } from "@/domain/export/datev/settings";
import { storedExportSchema, type StoredExport } from "@/domain/export/datev/stored";
import { parseManual } from "@/domain/incoming/update";
import type { AccountingChart } from "@/schemas/accounting";
import type { JournalBatchRequest } from "@/schemas/accounting-datev";
import { AccountingError } from "../errors";
import { openTaskBuckets } from "../period";
import { taxCodeByValue } from "../tax-code/codes";
import { assignCreditorAccountsWithinTx, creditorSettings, type CreditorSettings } from "./creditors";
import { receiptGuid, receiptNumber } from "./receipts";
import { withLegacyTax } from "./legacy-tax";
import { batchRows, type EntryRows, type RowSourceLine } from "./rows";

type Tx = Prisma.TransactionClient;

export interface BatchCheck {
  code: string;
  level: "ERROR" | "HINT";
  message: string;
}

export interface JournalBatchPlan {
  month: string;
  /** Monate mit Nachträgen, aufsteigend. */
  supplementMonths: string[];
  checks: BatchCheck[];
  entryCount: number;
  supplementCount: number;
  lineCount: number;
  /** Buchungen des Monats, die schon mit dem bisherigen Export übergeben wurden und deshalb fehlen. */
  legacyCount: number;
  newDebtors: number;
  newCreditors: number;
  personCount: number;
  files: PlannedFile[];
}

export interface BuiltBatch {
  plan: JournalBatchPlan;
  entryIds: string[];
  zip: Buffer | null;
  stored: StoredExport;
  settingsJson: string;
}

const ENTRY_SELECT = {
  id: true, seq: true, fiscalYear: true, documentDate: true, bookingDate: true, text: true, origin: true, originId: true, reversesEntryId: true,
  reversesEntry: { select: { seq: true, fiscalYear: true } },
  incomingBooked: { select: { id: true, number: true, manualJson: true, supplierVatId: true } },
  incomingPayment: { select: { incomingInvoice: { select: { number: true, manualJson: true } } } },
  lines: { orderBy: { lineNo: "asc" }, select: { accountNumber: true, side: true, amountCents: true, taxCode: true, vatKz: true, customerId: true, settlesEntry: { select: { origin: true, originId: true, seq: true, fiscalYear: true } } } },
} as const;

type Entry = Prisma.JournalEntryGetPayload<{ select: typeof ENTRY_SELECT }>;

const journalRef = (e: { seq: number; fiscalYear: number }): string => `J${e.fiscalYear}-${e.seq}`;

const LEGACY_ITEM = { kind: "LEGACY" } as const;

/** Mit dem bisherigen Export übergeben. Ein Storno teilt immer das Schicksal seiner Buchung. */
const LEGACY_WHERE: Prisma.JournalEntryWhereInput = {
  OR: [{ exportItems: { some: LEGACY_ITEM } }, { reversesEntry: { is: { exportItems: { some: LEGACY_ITEM } } } }],
};

/**
 * Noch in keinem Export und nicht in einem unvollständigen Geschäftsjahr. Umbuchungen der Umsatzsteuer kennt der bisherige Export
 * nicht: Sie folgen der Rechnung, nicht der Zahlung (übergebene Zahlung zu einer nicht übergebenen Rechnung: Umbuchung offen).
 */
export function openEntryWhere(orgId: string, partialYears: readonly number[]): Prisma.JournalEntryWhereInput {
  const years = [...partialYears];
  return {
    orgId,
    exportItems: { none: { kind: "JOURNAL" } },
    fiscalYear: { notIn: years },
    AND: [
      {
        OR: [
          { origin: { not: "TAX_TRANSFER" }, exportItems: { none: {} }, reversesEntryId: null },
          { origin: { not: "TAX_TRANSFER" }, exportItems: { none: {} }, reversesEntry: { is: { exportItems: { none: LEGACY_ITEM } } } },
          { origin: "TAX_TRANSFER", lines: { some: { settlesEntry: { is: { exportItems: { none: LEGACY_ITEM } } } } } },
        ],
      },
      // Storno zu einer Buchung, die wegen ihres unvollständigen Jahres noch nicht übergeben ist: wartet mit ihr.
      { OR: [{ reversesEntryId: null }, { reversesEntry: { is: { OR: [{ fiscalYear: { notIn: years } }, { exportItems: { some: {} } }] } } }] },
    ],
  };
}

export async function partialYearsOf(tx: Tx, orgId: string): Promise<number[]> {
  return (await tx.fiscalYear.findMany({ where: { orgId, completeness: "PARTIAL" }, select: { year: true } })).map((y) => y.year);
}

/** Monate, die schon in einem Stapel aus dem Journal standen, mit dem ersten Export. */
export async function batchedMonths(tx: Tx, orgId: string): Promise<Map<string, { exportId: string; createdAt: Date }>> {
  const runs = await tx.datevExport.findMany({ where: { orgId, source: "JOURNAL" }, select: { id: true, createdAt: true, filesJson: true }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] });
  const out = new Map<string, { exportId: string; createdAt: Date }>();
  for (const r of runs) {
    // Unlesbares Protokoll bricht ab: ohne die Monatsliste gingen Nachträge verloren.
    for (const m of Object.keys(storedExportSchema.parse(JSON.parse(r.filesJson)).monthHashes)) if (!out.has(m)) out.set(m, { exportId: r.id, createdAt: r.createdAt });
  }
  return out;
}

const monthRange = (month: string) => ({ gte: monthStartOf(month), lt: monthStartOf(nextMonth(month)) });

/** Unübergebene Buchungen je Monat (nur Monate mit Buchungen). */
export async function openEntriesPerMonth(tx: Tx, orgId: string, partialYears: readonly number[]): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  for (const g of await tx.journalEntry.groupBy({ by: ["bookingDate"], where: openEntryWhere(orgId, partialYears), _count: { _all: true } })) {
    const m = monthOf(g.bookingDate);
    out.set(m, (out.get(m) ?? 0) + g._count._all);
  }
  return out;
}

async function loadEntries(tx: Tx, orgId: string, month: string, partialYears: readonly number[]): Promise<Entry[]> {
  const ids = (await tx.journalEntry.findMany({ where: { ...openEntryWhere(orgId, partialYears), bookingDate: monthRange(month) }, select: { id: true } })).map((e) => e.id);
  const out: Entry[] = [];
  for (const part of chunkIds(ids)) out.push(...(await tx.journalEntry.findMany({ where: { orgId, id: { in: part } }, select: ENTRY_SELECT })));
  return out.sort((a, b) => a.bookingDate.getTime() - b.bookingDate.getTime() || a.seq - b.seq);
}

interface InvoiceRef {
  id: string;
  number: string | null;
  vatId: string | null;
}

/** Ausgangsrechnung oder Einnahme ohne eigene Rechnung je Buchung (samt Zahlungen und Umbuchungen). */
async function invoiceRefs(tx: Tx, orgId: string, entries: readonly Entry[]): Promise<Map<string, InvoiceRef>> {
  const select = { id: true, number: true, buyerSnapshotJson: true, customer: { select: { name: true } } } as const;
  const byOrigin = new Map<string, InvoiceRef>();
  const wanted = entries.filter((e) => e.originId !== null && ["INVOICE", "PAYMENT", "TAX_TRANSFER", "INCOME", "INCOME_PAYMENT"].includes(e.origin));
  const ref = (i: { id: string; number: string | null; buyerSnapshotJson: string | null; customer: { name: string } }): InvoiceRef => ({ id: i.id, number: i.number, vatId: buyerOf(i.buyerSnapshotJson, i.customer.name).vatId });
  for (const ids of chunkIds(wanted.flatMap((e) => (e.originId === null ? [] : [e.originId])))) {
    for (const i of await tx.invoice.findMany({ where: { orgId, id: { in: ids } }, select })) byOrigin.set(i.id, ref(i));
    for (const p of await tx.payment.findMany({ where: { id: { in: ids }, invoice: { orgId } }, select: { id: true, invoice: { select } } })) byOrigin.set(p.id, ref(p.invoice));
  }
  for (const [id, r] of await incomeRefs(tx, orgId, wanted.flatMap((e) => (e.originId !== null && !byOrigin.has(e.originId) ? [e.originId] : [])))) byOrigin.set(id, { id: r.id, number: r.number, vatId: r.buyerVatId });
  return new Map(wanted.flatMap((e) => (e.originId !== null && byOrigin.has(e.originId) ? [[e.id, byOrigin.get(e.originId)!]] : [])));
}

/** Einstellungen, die vor jedem Stapel stehen müssen; null = es fehlt etwas (steht in `checks`). */
function checkSettings(s: DatevSettingsView, chart: string | null, checks: BatchCheck[]): { consultantNumber: number; clientNumber: number; chart: AccountingChart } | null {
  const error = (code: string, message: string): void => void checks.push({ code, level: "ERROR", message });
  if (s.consultantNumber === null || s.clientNumber === null) error("MISSING_CONSULTANT", "Beraternummer oder Mandantennummer fehlt (Einstellungen → DATEV).");
  if (!s.confirmed) error("NOT_CONFIRMED", "Die Konten sind nicht als mit der Kanzlei abgestimmt bestätigt (Einstellungen → DATEV).");
  if (chart !== "SKR03" && chart !== "SKR04") throw new AccountingError("NOT_SET_UP");
  if (s.chartOfAccounts !== chart) error("CHART_MISMATCH", `Kontenrahmen in den DATEV-Einstellungen (${s.chartOfAccounts ?? "leer"}) und in der Buchhaltung (${chart}) weichen ab.`);
  return s.consultantNumber === null || s.clientNumber === null ? null : { consultantNumber: s.consultantNumber, clientNumber: s.clientNumber, chart };
}

async function checkMonths(tx: Tx, orgId: string, req: JournalBatchRequest, supplements: readonly string[], batched: ReadonlyMap<string, unknown>, now: Date, checks: BatchCheck[]): Promise<void> {
  const error = (code: string, message: string): void => void checks.push({ code, level: "ERROR", message });
  if (req.month >= berlinMonthKey(now)) error("MONTH_RUNNING", "Nur abgeschlossene Monate können übergeben werden.");
  const { buckets, unresolved } = await openTaskBuckets(tx, orgId);
  for (const m of [req.month, ...supplements]) {
    const [year, month] = m.split("-").map(Number);
    const period = await tx.accountingPeriod.findUnique({ where: { orgId_year_month: { orgId, year, month } }, select: { status: true, handedOverAt: true } });
    if (period?.status !== "CLOSED") {
      const own = buckets.filter((b) => b.year === year && b.month === month);
      const blocked = own.filter((b) => b.status === "BLOCKED").length;
      const tasks = own.length > 0 ? ` Offene Buchungsaufgaben: ${own.length}, davon blockiert: ${blocked}.` : "";
      error("PERIOD_OPEN", `${monthLabel(m)} ist nicht geschlossen (Auswertungen → Perioden).${tasks}`);
    }
    if (m === req.month && period?.handedOverAt && !batched.has(m) && !req.includeHandedOver) {
      error("HANDED_OVER_MANUALLY", `${monthLabel(m)} wurde am ${berlinDateKey(period.handedOverAt)} von Hand als übergeben markiert. Nur fortfahren, wenn die Kanzlei die Buchungen noch nicht hat.`);
    }
  }
  if (unresolved > 0) error("TASKS_UNRESOLVED", `${unresolved} Buchungsaufgabe(n) ohne auffindbaren Beleg (Auswertungen → Buchungen klären).`);
}

interface Persons {
  debtors: Map<string, number>;
  creditors: Map<string, number>;
}

async function assignPersons(tx: Tx, orgId: string, entries: readonly Entry[], receivables: number | null, payables: number | null, s: DatevSettingsView, c: CreditorSettings, plan: JournalBatchPlan, actor: string): Promise<Persons> {
  const ids = (account: number | null): string[] => [...new Set(entries.flatMap((e) => e.lines.flatMap((l) => (l.accountNumber === account && l.customerId !== null ? [l.customerId] : []))))];
  const missing = async (field: "datevAccount" | "datevCreditorAccount", list: readonly string[]): Promise<number> => {
    let n = 0;
    for (const part of chunkIds(list)) n += await tx.customer.count({ where: { orgId, id: { in: part }, [field]: null } });
    return n;
  };
  const debtorIds = ids(receivables);
  const creditorIds = c.creditorMode === "PERSONAL" ? ids(payables) : [];
  if (s.debtorMode === "PERSONAL") plan.newDebtors = await missing("datevAccount", debtorIds);
  plan.newCreditors = await missing("datevCreditorAccount", creditorIds);
  return {
    debtors: s.debtorMode === "COLLECTIVE" && s.collectiveDebtorAccount === null ? new Map() : await assignDebtorAccountsWithinTx(tx, orgId, debtorIds, s, actor),
    creditors: creditorIds.length === 0 ? new Map() : await assignCreditorAccountsWithinTx(tx, orgId, creditorIds, s.accountLength, c.collectiveCreditorAccount, actor),
  };
}

function euVatId(rows: EntryRows, vatId: string | null): { value: string | null; missing: boolean } {
  const needed = rows.rows.some((r) => r.taxCode !== null && (taxCodeByValue(r.taxCode)?.zm === true || r.taxCode === "IGE19" || r.taxCode === "IGE7"));
  if (!needed) return { value: null, missing: false };
  const v = normalizeVatId(vatId ?? "");
  const ok = v !== "" && v.length <= 15 && vatIdFormatProblem(v) === null;
  return { value: ok ? v : null, missing: !ok };
}

interface ProtocolRow {
  e: Entry | null;
  month: string;
  number: string;
  lines: number;
  cents: number | null;
  note: string;
}

const entryNo = (e: { seq: number; fiscalYear: number }): string => `${e.seq}/${e.fiscalYear}`;

const PROTOCOL_COLUMNS = [
  col<ProtocolRow>("Monat", "text", (r) => r.month),
  col<ProtocolRow>("Journal-Nr", "text", (r) => (r.e ? entryNo(r.e) : "")),
  col<ProtocolRow>("Buchungsdatum", "berlinDate", (r) => r.e?.bookingDate ?? null),
  col<ProtocolRow>("Herkunft", "text", (r) => r.e?.origin ?? "HINWEIS"),
  col<ProtocolRow>("Belegnummer", "text", (r) => r.number),
  col<ProtocolRow>("Buchungstext", "text", (r) => r.e?.text ?? ""),
  col<ProtocolRow>("Betrag", "cents", (r) => r.cents),
  col<ProtocolRow>("Zeilen", "int", (r) => r.lines),
  col<ProtocolRow>("Hinweis", "text", (r) => r.note),
];

const LABEL_FIELDS = [
  { no: 1, name: "Konto", kind: "num" },
  { no: 2, name: "Kontenbeschriftung", kind: "text" },
  { no: 3, name: "SprachId", kind: "text" },
  { no: 4, name: "Kontenbeschriftung lang", kind: "text" },
] as const;

/** Baut den Stapel (Organisationssperre hält der Aufrufer). Bei Prüfungen mit ERROR entstehen keine Dateien. */
export async function buildJournalBatch(tx: Tx, orgId: string, req: JournalBatchRequest, now: Date, actor: string = "system"): Promise<BuiltBatch> {
  const accounting = await tx.accountingSettings.findUnique({ where: { orgId }, select: { chart: true } });
  const settings = await getDatevSettings(orgId, tx);
  const creditor = await creditorSettings(orgId, tx);
  const links = req.receiptLinks !== false;
  const partial = await partialYearsOf(tx, orgId);
  const batched = await batchedMonths(tx, orgId);
  const open = await openEntriesPerMonth(tx, orgId, partial);
  const supplementMonths = [...open.keys()].filter((m) => m !== req.month && batched.has(m)).sort();
  const checks: BatchCheck[] = [];
  const plan: JournalBatchPlan = { month: req.month, supplementMonths, checks, entryCount: 0, supplementCount: 0, lineCount: 0, legacyCount: 0, newDebtors: 0, newCreditors: 0, personCount: 0, files: [] };
  const stored: StoredExport = { files: plan.files, monthHashes: {}, repeats: [], manual: [] };
  const built: BuiltBatch = { plan, entryIds: [], zip: null, stored, settingsJson: JSON.stringify({ ...toConfig(settings), ...creditor, receiptLinks: links }) };
  const error = (code: string, message: string): void => void checks.push({ code, level: "ERROR", message });
  const hint = (code: string, message: string): void => void checks.push({ code, level: "HINT", message });

  const head = checkSettings(settings, accounting?.chart ?? null, checks);
  if (partial.includes(Number(req.month.slice(0, 4)))) error("YEAR_PARTIAL", `Das Geschäftsjahr ${req.month.slice(0, 4)} ist als unvollständig gekennzeichnet und wird nie aus dem Journal übergeben.`);
  await checkMonths(tx, orgId, req, supplementMonths, batched, now, checks);
  const earlier = [...open.keys()].filter((m) => m < req.month && !batched.has(m)).sort();
  if (earlier.length > 0) hint("EARLIER_MONTHS", `Noch nicht übergebene Buchungen in früheren Monaten: ${earlier.map(monthLabel).join(", ")}.`);
  plan.legacyCount = await tx.journalEntry.count({ where: { orgId, bookingDate: monthRange(req.month), ...LEGACY_WHERE } });
  if (plan.legacyCount > 0) hint("LEGACY_SKIPPED", `${plan.legacyCount} Buchung(en) hat die Kanzlei schon mit dem bisherigen DATEV-Export erhalten; sie fehlen in diesem Stapel.`);

  const ledger = await tx.ledgerAccount.findMany({ where: { orgId }, select: { number: true, name: true, kind: true, systemKey: true } });
  const byMonth = new Map<string, Entry[]>();
  const adjusted = new Set<string>();
  for (const m of [...supplementMonths, req.month]) {
    const legacy = await withLegacyTax(tx, orgId, await loadEntries(tx, orgId, m, partial), ledger);
    byMonth.set(m, legacy.entries);
    for (const id of legacy.adjusted) adjusted.add(id);
  }
  if (adjusted.size > 0) hint("LEGACY_TAX", `Bei ${adjusted.size} Buchung(en) hat die Kanzlei die Umsatzsteuer schon mit dem bisherigen DATEV-Export als fällig erhalten; der Stapel bucht sie nicht noch einmal um (siehe Protokoll).`);
  const entries = [...byMonth.values()].flat();
  plan.entryCount = entries.length;
  plan.supplementCount = batched.has(req.month) ? entries.length : entries.length - (byMonth.get(req.month)?.length ?? 0);

  // Konten.
  const system = (key: string): number | null => ledger.find((a) => a.systemKey === key)?.number ?? null;
  const receivables = system("RECEIVABLES");
  const payables = system("PAYABLES");
  const usedPayables = entries.some((e) => e.lines.some((l) => l.accountNumber === payables && (creditor.creditorMode === "COLLECTIVE" || l.customerId === null)));
  if (usedPayables && creditor.collectiveCreditorAccount === null) error("MISSING_CREDITOR", "Der Sammelkreditor fehlt (auf dieser Seite einstellen, Nummer mit der Kanzlei abstimmen).");
  const usedReceivables = entries.some((e) => e.lines.some((l) => l.accountNumber === receivables && (settings.debtorMode === "COLLECTIVE" || l.customerId === null)));
  if (usedReceivables && settings.collectiveDebtorAccount === null) error("MISSING_DEBTOR", "Buchungen auf Forderungen ohne Kunden brauchen einen Sammeldebitor (Einstellungen → DATEV).");
  const { sachMax } = accountRules(settings.accountLength);
  const long = [...new Set(entries.flatMap((e) => e.lines.map((l) => l.accountNumber)))].filter((n) => n > sachMax);
  if (long.length > 0) error("ACCOUNT_TOO_LONG", `Konten länger als die Sachkontenlänge ${settings.accountLength}: ${long.slice(0, 10).join(", ")}.`);
  if (entries.length === 0 || head === null || checks.some((c) => c.level === "ERROR")) return built;

  const persons = await assignPersons(tx, orgId, entries, receivables, payables, settings, creditor, plan, actor);
  const personOf = (l: Entry["lines"][number]): number | undefined => {
    if (l.accountNumber !== receivables && l.accountNumber !== payables) return undefined;
    const debtor = l.accountNumber === receivables;
    const own = l.customerId === null ? undefined : (debtor ? persons.debtors : persons.creditors).get(l.customerId);
    const account = own ?? (debtor ? settings.collectiveDebtorAccount : creditor.collectiveCreditorAccount);
    if (account === null) throw new AccountingError("ACCOUNT_UNKNOWN");
    return account;
  };
  const invoices = await invoiceRefs(tx, orgId, entries);
  // Kostenstelle nur auf Zeilen mit einem Erlös- oder Aufwandskonto; Geld-, Steuer- und Personenkonten tragen keine.
  const kost1 = await kost1ByEntry(tx, orgId, entries);
  const resultAccounts = new Set(ledger.filter((a) => a.kind === "REVENUE" || a.kind === "EXPENSE").map((a) => a.number));
  // Einnahmen mit abgelegter Datei bekommen einen Beleglink.
  const withFile = new Set<string>();
  for (const ids of chunkIds(entries.flatMap((e) => (e.origin === "INCOME" && e.originId !== null ? [e.originId] : [])))) {
    for (const r of await tx.externalIncome.findMany({ where: { orgId, id: { in: ids }, originalPath: { not: null } }, select: { id: true } })) withFile.add(r.id);
  }
  const rowCtx = { chart: head.chart, taxAccounts: new Set(ledger.filter((a) => a.kind === "TAX").map((a) => a.number)) };

  const files: { name: string; data: Buffer }[] = [];
  const addFile = (name: string, kind: PlannedFile["kind"], month: string | null, lineCount: number, data: Buffer): void => {
    plan.files.push({ name, kind, month, lineCount, sha256: sha(data), contentSha256: contentSha(data) });
    files.push({ name, data });
  };
  const protocol: ProtocolRow[] = checks.map((c) => ({ e: null, month: req.month, number: "", lines: 0, cents: null, note: c.message }));
  const totals = new Map<number, { debit: number; credit: number }>();
  let separate = 0;
  let withoutVatId = 0;

  const cellsOf = (e: Entry): ReadonlyMap<number, CellValue>[] => {
    const invoice = invoices.get(e.id);
    const incoming = e.incomingBooked;
    const number = invoice?.number ?? receiptNumber(incoming) ?? receiptNumber(e.incomingPayment?.incomingInvoice) ?? null;
    // Beleg ohne Nummer (Quittung, Kleinbetrag): Beleg und Zahlung tragen dieselbe Journalnummer, die des Belegs.
    const booking = e.incomingPayment ? e.lines.find((l) => l.settlesEntry !== null)?.settlesEntry : null;
    const lines: RowSourceLine[] = e.lines.map((l) => ({ account: l.accountNumber, person: personOf(l), side: l.side, amountCents: l.amountCents, taxCode: l.taxCode, vatKz: l.vatKz }));
    const r = batchRows(rowCtx, lines);
    const eu = euVatId(r, invoice ? invoice.vatId : (incoming ? (incoming.supplierVatId ?? parseManual(incoming.manualJson)?.supplierVatId ?? null) : null));
    const receipt = e.reversesEntryId !== null ? null : e.origin === "INVOICE" && invoice ? receiptGuid("INVOICE", invoice.id) : e.origin === "INCOME" && withFile.has(e.originId ?? "") ? receiptGuid("INCOME", e.originId!) : incoming ? receiptGuid("INCOMING", incoming.id) : null;
    const info: [string, string][] = [["Journal-Nr", entryNo(e)]];
    if (berlinDateKey(e.documentDate) !== berlinDateKey(e.bookingDate)) info.push(["Belegdatum", berlinDateKey(e.documentDate)]);
    if (e.reversesEntry) info.push(["Storno von", entryNo(e.reversesEntry)]);
    for (const l of e.lines) {
      const t = totals.get(l.accountNumber) ?? { debit: 0, credit: 0 };
      if (l.side === "D") t.debit += l.amountCents;
      else t.credit += l.amountCents;
      totals.set(l.accountNumber, t);
    }
    const notes: string[] = [];
    if (adjusted.has(e.id)) notes.push(e.lines.length === 0 ? "Umbuchung entfällt: Umsatzsteuer schon mit dem bisherigen DATEV-Export übergeben" : "Umsatzsteuer als fällig gebucht wie im bisherigen DATEV-Export");
    if (r.openKz.length > 0) {
      separate += 1;
      notes.push(`Netto und Steuer getrennt gebucht; Kennzahl ${r.openKz.join(", ")} in der Voranmeldung der Kanzlei prüfen`);
    }
    if (eu.missing) {
      withoutVatId += 1;
      notes.push("USt-IdNr. des Geschäftspartners fehlt");
    }
    const lost = unmappableChars(e.text);
    if (lost.length > 0) notes.push(`Zeichen außerhalb Windows-1252 (${lost.join(" ")}) als ? ausgegeben`);
    protocol.push({ e, month: monthOf(e.bookingDate), number: number ?? "", lines: r.rows.length, cents: e.lines.reduce((s, l) => s + (l.side === "D" ? l.amountCents : 0), 0), note: notes.join("; ") });
    return r.rows.map((x) => {
      const m = new Map<number, CellValue>([
        [1, amount(x.cents)],
        [2, x.side],
        [7, x.accountIsPerson ? x.account : padAccount(x.account, settings.accountLength)],
        [8, x.counterIsPerson ? x.counterAccount : padAccount(x.counterAccount, settings.accountLength)],
        [10, ddmm(e.bookingDate)],
        [11, belegfeld(number ?? journalRef(booking ?? e))],
        [14, text(e.text, 60)],
        [114, settings.lockBatch ? 1 : 0],
      ]);
      if (x.buKey !== null) m.set(9, x.buKey);
      if (links && receipt !== null) m.set(20, `BEDI "${receipt}"`);
      info.forEach(([art, inhalt], i) => m.set(21 + i * 2, text(art, 20)).set(22 + i * 2, text(inhalt, 210)));
      const kost = kost1.get(e.id);
      if (kost !== undefined && ((!x.accountIsPerson && resultAccounts.has(x.account)) || (!x.counterIsPerson && resultAccounts.has(x.counterAccount)))) m.set(37, kost);
      if (eu.value !== null) m.set(40, eu.value);
      return m;
    });
  };

  const headBase = { createdAt: now, consultantNumber: head.consultantNumber, clientNumber: head.clientNumber, accountLength: settings.accountLength, dictationCode: settings.dictationCode, lockBatch: settings.lockBatch, chart: head.chart };
  for (const [m, list] of byMonth) {
    stored.monthHashes[m] = EMPTY_SHA;
    if (list.length === 0) continue;
    const rows = list.flatMap(cellsOf);
    if (rows.length === 0) continue;
    const late = batched.has(m);
    const header = headerLine({
      ...headBase, category: 21, fiscalYearStart: fiscalYearStart(m, settings.fiscalYearStartMonth),
      periodFrom: monthStartOf(m), periodTo: new Date(monthStartOf(m, 1).getTime() - 1), label: `${late ? "Nachtrag" : "Journal"} ${monthLabel(m)}`,
    });
    addFile(`EXTF_Buchungsstapel_${m}${late ? "_Nachtrag" : ""}.csv`, "BOOKINGS", m, rows.length, datevFile(header, BOOKING_FIELDS, rows));
    stored.monthHashes[m] = plan.files[plan.files.length - 1].contentSha256;
    plan.lineCount += rows.length;
  }
  if (separate > 0) hint("SEPARATE_TAX", `${separate} Buchung(en) stehen mit getrennter Steuer im Stapel; ihre Kennzahlen nennt das Protokoll.`);
  if (withoutVatId > 0) hint("MISSING_VAT_ID", `Bei ${withoutVatId} Buchung(en) mit EU-Bezug fehlt eine gültige USt-IdNr.`);

  const masterHeader = { ...headBase, fiscalYearStart: fiscalYearStart(req.month, settings.fiscalYearStartMonth) };
  const personFile = async (name: string, kind: "DEBTORS" | "CREDITORS", accounts: ReadonlyMap<string, number>): Promise<void> => {
    const contacts = [];
    for (const ids of chunkIds([...accounts.keys()])) {
      contacts.push(...(await tx.customer.findMany({ where: { orgId, id: { in: ids } }, select: { id: true, type: true, name: true, customerNumber: true, vatId: true, addressLine1: true, addressLine2: true, postalCode: true, city: true, countryCode: true } })));
    }
    if (contacts.length === 0) return;
    const rows = contacts.map((c) => debtorRow(c, accounts.get(c.id) ?? 0)).sort((a, b) => a.account - b.account);
    const lines = [headerLine({ ...masterHeader, category: 16 }), DEBTOR_FIELDS.map((f) => f.name).join(";"), ...rows.map((x) => x.line)];
    addFile(name, kind, null, rows.length, encodeCp1252(lines.map((l) => `${l}\r\n`).join("")));
    plan.personCount += rows.length;
    for (const x of rows) for (const note of x.notes) protocol.push({ e: null, month: "", number: String(x.account), lines: 0, cents: null, note });
  };
  if (settings.debtorMode === "PERSONAL" && settings.exportDebtors) await personFile("EXTF_Debitoren.csv", "DEBTORS", persons.debtors);
  await personFile("EXTF_Kreditoren.csv", "CREDITORS", persons.creditors);

  const used = ledger.filter((a) => totals.has(a.number)).sort((a, b) => a.number - b.number);
  const labels = used
    .filter((a) => a.number !== receivables && a.number !== payables)
    .map((a) => new Map<number, CellValue>([[1, padAccount(a.number, settings.accountLength)], [2, text(a.name, 40)], [3, "de-DE"], [4, text(a.name, 300)]]));
  addFile("EXTF_Kontenbeschriftungen.csv", "LABELS", null, labels.length, datevFile(headerLine({ ...masterHeader, category: 20 }), LABEL_FIELDS, labels));

  const totalRows = used.map((a) => ({ ...a, ...(totals.get(a.number) ?? { debit: 0, credit: 0 }) }));
  addFile("kontensummen.csv", "TOTALS", null, totalRows.length, Buffer.from(CSV_BOM + csvTable<(typeof totalRows)[number]>([
    col("Konto", "int", (a) => a.number),
    col("Bezeichnung", "text", (a) => a.name),
    col("Soll", "cents", (a) => a.debit),
    col("Haben", "cents", (a) => a.credit),
    col("Saldo", "cents", (a) => a.debit - a.credit),
  ], totalRows), "utf8"));
  addFile("protokoll.csv", "PROTOCOL", null, protocol.length, Buffer.from(CSV_BOM + csvTable(PROTOCOL_COLUMNS, protocol), "utf8"));

  built.entryIds = entries.map((e) => e.id);
  built.zip = await collectZip(files, now);
  return built;
}

/** Erster Fehler der Prüfungen als Exportfehler (alle Fehler in `details.issues`). */
export function assertBatchReady(plan: JournalBatchPlan): void {
  const errors = plan.checks.filter((c) => c.level === "ERROR");
  if (errors.length > 0) throw new DatevExportError("CHECKS_FAILED", errors.map((c) => c.message).join(" "), { issues: errors.map(({ code, message }) => ({ code, message })) });
  if (plan.entryCount === 0) throw new DatevExportError("NOTHING_TO_EXPORT", `In ${monthLabel(plan.month)} gibt es keine noch nicht übergebenen Buchungen.`);
}
