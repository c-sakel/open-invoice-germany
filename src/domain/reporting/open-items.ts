/**
 * Offene Posten (OP-Liste): was Kunden schulden und was die Firma Lieferanten schuldet, je Kontakt und Altersstufe.
 * Rein lesend, je Firma, ohne eingeschaltete Buchhaltung nutzbar. Schlanke Zeilen, Aggregation in JavaScript (SQLite und
 * PostgreSQL), feste Anzahl Abfragen unabhängig von der Zahl der Kontakte.
 *
 * - Währungen werden nie addiert: jede Summe steht je Währung.
 * - Stichtag: heute oder ein vergangener Tag. Zahlungen nach dem Stichtag zählen dann als noch nicht erfolgt, spätere Stornos
 *   als noch nicht geschehen. Zahlungen tragen ihr Datum (append-only, Rücknahmen als eigene negative Zeile); bei Belegen ohne
 *   Buchung gilt der Tag, an dem sie als bezahlt markiert wurden. Die Zukunft kennt niemand: spätere Tage werden zu heute.
 * - Kunden: festgeschriebene Rechnungen (Zahlbetrag minus Zahlungen, Schlussrechnungen ohne die Abschläge). Verrechnete
 *   Gutschriften stecken schon in den Zahlungen. Nicht verrechnete Gutschriften und Erstattungen nach einem Storno stehen
 *   getrennt als `credits` und mindern keine Summe: das Programm weiß nicht, ob sie schon ausgezahlt sind.
 * - Lieferanten: Eingangsrechnungen, die weder abgelehnt noch Dublette noch bezahlt sind. Offen gebuchte Belege mit dem Rest
 *   der Verbindlichkeit (Teilzahlungen, Skonto), nicht gebuchte mit dem Brutto. Quittungen und Eigenbelege sind schon bezahlt
 *   und zählen nur, wenn sie offen gebucht sind.
 */
import { z } from "zod";
import type { Prisma } from "@/generated/prisma/client";
import { dbInternal } from "@/lib/db";
import { berlinDateKey, berlinDayEnd } from "@/lib/berlin-time";
import { chunkIds } from "@/lib/id-filter";
import { isIsoDay, isoDayDate, isoDaysBetween } from "@/lib/iso-day";
import { creditAmountCents, openAmountCents, payableBaseCents, stornoRefundCents } from "@/domain/invoice/amounts";
import { payableByEntry } from "@/domain/accounting/bank/suggest-debit";
import { ACTIVE_PAYMENT_WHERE, effectiveHeader, INCOMING_DOC_SELECT, loadSystemAccounts, settledCentsOf } from "@/domain/accounting/incoming/read";
import { col, csvTable } from "@/domain/export/csv-writer";
import { supplierResolver } from "./receipts";

export const OPEN_SIDES = ["RECEIVABLE", "PAYABLE"] as const;
export type OpenSide = (typeof OPEN_SIDES)[number];

/** Altersstufen: nicht fällig, dann Tage nach der Fälligkeit. */
export const AGE_BUCKETS = ["NOT_DUE", "D1_30", "D31_60", "D61_90", "D90_PLUS"] as const;
export type AgeBucket = (typeof AGE_BUCKETS)[number];
export const AGE_LABEL: Readonly<Record<AgeBucket, string>> = {
  NOT_DUE: "Noch nicht fällig",
  D1_30: "1 bis 30 Tage",
  D31_60: "31 bis 60 Tage",
  D61_90: "61 bis 90 Tage",
  D90_PLUS: "Über 90 Tage",
};

export const OPEN_SORTS = ["amount", "overdue", "name"] as const;
export const OPEN_PAGE_SIZE = 50;

export const openItemsQuerySchema = z.object({
  side: z.enum(OPEN_SIDES).default("RECEIVABLE"),
  asOf: z.string().refine(isIsoDay, "Kein gültiges Datum").optional(),
  q: z.string().trim().max(100).default(""),
  sort: z.enum(OPEN_SORTS).default("amount"),
  offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
  limit: z.coerce.number().int().min(1).max(200).default(OPEN_PAGE_SIZE),
});
export type OpenItemsQuery = Partial<z.infer<typeof openItemsQuerySchema>>;

export interface OpenItem {
  id: string;
  number: string | null;
  /** Berliner Kalendertage JJJJ-MM-TT. */
  issueDay: string | null;
  dueDay: string | null;
  /** Tage nach der Fälligkeit am Stichtag; 0 = nicht fällig oder ohne Fälligkeit. */
  overdueDays: number;
  bucket: AgeBucket;
  currency: string;
  /** Rechnungsbetrag (Zahlbetrag, brutto). */
  totalCents: number;
  openCents: number;
}

/** Guthaben: nicht verrechnete Gutschrift bzw. Erstattung nach Storno (positiv). */
export interface OpenCredit {
  id: string;
  number: string | null;
  issueDay: string | null;
  currency: string;
  cents: number;
}

export interface OpenTotals {
  currency: string;
  openCents: number;
  overdueCents: number;
  count: number;
  buckets: Record<AgeBucket, number>;
}

export interface CreditTotals {
  currency: string;
  cents: number;
  count: number;
}

export interface OpenGroup {
  key: string;
  contactId: string | null;
  name: string;
  totals: OpenTotals[];
  credits: CreditTotals[];
  /** Älteste Fälligkeit zuerst. */
  items: OpenItem[];
  creditItems: OpenCredit[];
}

export interface OpenItemsReport {
  side: OpenSide;
  asOf: string;
  today: string;
  totals: OpenTotals[];
  /** Guthaben gesamt, auch von Kontakten ohne offene Rechnung. */
  credits: CreditTotals[];
  groups: OpenGroup[];
  groupCount: number;
  itemCount: number;
  /** Eingangsbelege ohne Datum oder Betrag: fehlen in der Liste. */
  withoutData: number;
}

interface RawItem extends OpenItem {
  contactId: string | null;
  contactName: string | null;
}
interface RawCredit extends OpenCredit {
  contactId: string | null;
  contactName: string | null;
}
export interface OpenRows {
  items: RawItem[];
  credits: RawCredit[];
  withoutData: number;
}

export function ageBucket(overdueDays: number): AgeBucket {
  if (overdueDays <= 0) return "NOT_DUE";
  if (overdueDays <= 30) return "D1_30";
  if (overdueDays <= 60) return "D31_60";
  return overdueDays <= 90 ? "D61_90" : "D90_PLUS";
}

function aged(dueDay: string | null, asOf: string): Pick<OpenItem, "dueDay" | "overdueDays" | "bucket"> {
  const overdueDays = dueDay === null ? 0 : Math.max(0, isoDaysBetween(dueDay, asOf));
  return { dueDay, overdueDays, bucket: ageBucket(overdueDays) };
}

const dayOf = (d: Date | null): string | null => (d === null ? null : berlinDateKey(d));

async function inChunks<T>(ids: readonly string[], run: (ids: string[]) => Promise<T[]>): Promise<T[]> {
  const out: T[] = [];
  for (const c of chunkIds(ids)) out.push(...(await run(c)));
  return out;
}

/** Ohne `contactIds` eine Abfrage, sonst je Block. */
async function perContact<T>(contactIds: readonly string[] | undefined, run: (ids: { in: string[] } | undefined) => Promise<T[]>): Promise<T[]> {
  return contactIds === undefined ? run(undefined) : inChunks(contactIds, (ids) => run({ in: ids }));
}

const RECEIVABLE_SELECT = {
  id: true, number: true, type: true, status: true, issueDate: true, dueDate: true, currency: true, customerId: true,
  grossTotalCents: true, payableCents: true, paidAmountCents: true, reversedByInvoiceId: true, correctsInvoiceId: true,
} as const satisfies Prisma.InvoiceSelect;

/** Offene Kundenrechnungen und Guthaben am Stichtag. */
export async function openReceivables(orgId: string, asOf: string, today: string, contactIds?: readonly string[]): Promise<OpenRows> {
  const end = berlinDayEnd(isoDayDate(asOf));
  const past = asOf < today;
  const rows = await perContact(contactIds, (customerId) =>
    dbInternal.invoice.findMany({
      where: {
        orgId,
        ...(customerId ? { customerId } : {}),
        // Datum ohne Uhrzeit liegt auf UTC-Mitternacht desselben Tages, also vor dem Tagesende.
        issueDate: { lte: end },
        OR: [
          { type: "CREDIT_NOTE", status: { not: "DRAFT" } },
          { type: { not: "CREDIT_NOTE" }, status: { in: ["FINALIZED", "SENT", "PARTIALLY_PAID"] } },
          ...(past ? [{ status: "CANCELLED" }, { status: "PAID", payments: { some: { paidAt: { gt: end } } } }] : []),
        ],
      },
      select: RECEIVABLE_SELECT,
    }),
  );
  const invoices = rows.filter((r) => r.type !== "CREDIT_NOTE");
  const creditNotes = rows.filter((r) => r.type === "CREDIT_NOTE");

  // Zahlungen nach dem Stichtag wieder herausrechnen.
  const later = new Map<string, number>();
  if (past) {
    const payments = await inChunks(invoices.map((r) => r.id), (ids) =>
      dbInternal.payment.findMany({ where: { invoiceId: { in: ids }, invoice: { orgId }, paidAt: { gt: end } }, select: { invoiceId: true, amountCents: true } }),
    );
    for (const p of payments) later.set(p.invoiceId, (later.get(p.invoiceId) ?? 0) + p.amountCents);
  }
  // Stornierte Rechnungen waren offen, solange es die Stornogutschrift noch nicht gab (Gutschriften bis zum Stichtag sind geladen).
  const knownCredits = new Set(creditNotes.map((c) => c.id));

  const items: RawItem[] = [];
  for (const r of invoices) {
    if (r.status === "CANCELLED" && (r.reversedByInvoiceId === null || knownCredits.has(r.reversedByInvoiceId))) continue;
    const openCents = (r.status === "PAID" ? 0 : openAmountCents(r)) + (later.get(r.id) ?? 0);
    if (openCents <= 0) continue;
    items.push({
      id: r.id, number: r.number, issueDay: dayOf(r.issueDate), ...aged(dayOf(r.dueDate), asOf),
      currency: r.currency, totalCents: payableBaseCents(r), openCents, contactId: r.customerId, contactName: null,
    });
  }
  return { items, credits: await customerCredits(orgId, creditNotes), withoutData: 0 };
}

type CreditRow = Prisma.InvoiceGetPayload<{ select: typeof RECEIVABLE_SELECT }>;

/** Was dem Kunden aus Gutschriften zusteht: Betrag ohne den Teil, der schon mit der Rechnung verrechnet ist. */
async function customerCredits(orgId: string, creditNotes: readonly CreditRow[]): Promise<RawCredit[]> {
  if (creditNotes.length === 0) return [];
  const originals = await inChunks(creditNotes.flatMap((c) => c.correctsInvoiceId ?? []), (ids) =>
    dbInternal.invoice.findMany({
      where: { orgId, id: { in: ids } },
      select: { id: true, reversedByInvoiceId: true, payments: { select: { amountCents: true, method: true, isSkonto: true, reference: true } } },
    }),
  );
  const byId = new Map(originals.map((o) => [o.id, o]));
  const perOriginal = new Map<string, number>();
  for (const c of creditNotes) if (c.correctsInvoiceId !== null) perOriginal.set(c.correctsInvoiceId, (perOriginal.get(c.correctsInvoiceId) ?? 0) + 1);
  return creditNotes.flatMap((c) => {
    const original = c.correctsInvoiceId === null ? undefined : byId.get(c.correctsInvoiceId);
    let cents = creditAmountCents(c);
    if (original?.reversedByInvoiceId === c.id) {
      cents = stornoRefundCents(original.payments, cents, (perOriginal.get(original.id) ?? 0) > 1);
    } else if (original !== undefined) {
      cents -= original.payments.filter((p) => p.method === "CREDIT_NOTE" && p.reference === c.number).reduce((s, p) => s + p.amountCents, 0);
    }
    return cents <= 0 ? [] : [{ id: c.id, number: c.number, issueDay: dayOf(c.issueDate), currency: c.currency, cents, contactId: c.customerId, contactName: null }];
  });
}

const PAYABLE_SELECT = {
  ...INCOMING_DOC_SELECT, typeCode: true, dueAt: true, dueDate: true, paidMarkedAt: true, bookedEntry: { select: { bookingDate: true } },
} as const satisfies Prisma.IncomingInvoiceSelect;

/** Offene Lieferantenrechnungen und Guthaben bei Lieferanten am Stichtag. */
export async function openPayables(orgId: string, asOf: string, today: string, contactIds?: readonly string[]): Promise<OpenRows> {
  const end = berlinDayEnd(isoDayDate(asOf));
  const past = asOf < today;
  const [rows, accounts] = await Promise.all([
    perContact(contactIds, (supplierContactId) =>
      dbInternal.incomingInvoice.findMany({
        where: {
          orgId,
          ...(supplierContactId ? { supplierContactId } : {}),
          duplicateOfId: null,
          status: { not: "REJECTED" },
          docType: { in: ["INVOICE", "CREDIT_NOTE", "RECEIPT", "OWN_RECEIPT"] },
          AND: [
            { OR: [{ issueDate: null }, { issueDate: { lte: end } }] },
            { OR: [{ status: { not: "PAID" } }, ...(past ? [{ paidMarkedAt: { gt: end } }] : [])] },
            { OR: [{ docType: { in: ["INVOICE", "CREDIT_NOTE"] }, bookedEntryId: null }, { bookingMode: "OPEN" }, ...(past ? [{ bookingMode: "PAID", docType: { in: ["INVOICE", "CREDIT_NOTE"] }, bookedEntry: { is: { bookingDate: { gt: end } } } }] : [])] },
          ],
        },
        select: PAYABLE_SELECT,
      }),
    ),
    loadSystemAccounts(dbInternal, orgId),
  ]);
  const booked = rows.filter((r) => r.bookingMode === "OPEN" && r.bookedEntryId !== null);
  const payable = await payableByEntry(orgId, booked.map((r) => r.bookedEntryId!), accounts.PAYABLES);
  const settled = new Map<string, number>();
  const payments = await inChunks(booked.map((r) => r.id), (ids) =>
    dbInternal.incomingPayment.findMany({
      where: { orgId, incomingInvoiceId: { in: ids }, ...ACTIVE_PAYMENT_WHERE, paidAt: { lte: end } },
      select: { incomingInvoiceId: true, amountCents: true, skontoCents: true, fxDifferenceCents: true },
    }),
  );
  for (const p of payments) settled.set(p.incomingInvoiceId, (settled.get(p.incomingInvoiceId) ?? 0) + settledCentsOf(p));

  const items: RawItem[] = [];
  const credits: RawCredit[] = [];
  let withoutData = 0;
  for (const r of rows) {
    const h = effectiveHeader(r);
    if (h.issueDate === null || h.grossCents === null || h.currency === null) {
      withoutData++;
      continue;
    }
    const issueDay = berlinDateKey(h.issueDate);
    if (issueDay > asOf) continue;
    const bookedOpen = r.bookingMode === "OPEN" && r.bookedEntryId !== null;
    const base = bookedOpen ? payable.get(r.bookedEntryId!) : Math.abs(h.grossCents);
    // Offen gebucht ohne Kreditorzeile: nichts offen.
    if (base === undefined) continue;
    const openCents = base - (settled.get(r.id) ?? 0);
    if (openCents <= 0) continue;
    const contact = { contactId: r.supplierContactId, contactName: h.supplierName };
    if (r.docType === "CREDIT_NOTE" || r.typeCode === "381" || h.grossCents < 0) {
      credits.push({ id: r.id, number: h.number, issueDay, currency: h.currency, cents: openCents, ...contact });
      continue;
    }
    items.push({ id: r.id, number: h.number, issueDay, ...aged(dayOf(r.dueAt ?? r.dueDate), asOf), currency: h.currency, totalCents: base, openCents, ...contact });
  }
  return { items, credits, withoutData };
}

/** EUR zuerst, dann alphabetisch. */
export const byCurrency = (a: { currency: string }, b: { currency: string }): number =>
  a.currency === b.currency ? 0 : a.currency === "EUR" ? -1 : b.currency === "EUR" ? 1 : a.currency.localeCompare(b.currency);

function emptyTotals(currency: string): OpenTotals {
  return { currency, openCents: 0, overdueCents: 0, count: 0, buckets: { NOT_DUE: 0, D1_30: 0, D31_60: 0, D61_90: 0, D90_PLUS: 0 } };
}

export function sumItems(items: readonly OpenItem[]): OpenTotals[] {
  const map = new Map<string, OpenTotals>();
  for (const i of items) {
    const t = map.get(i.currency) ?? emptyTotals(i.currency);
    t.openCents += i.openCents;
    if (i.bucket !== "NOT_DUE") t.overdueCents += i.openCents;
    t.count++;
    t.buckets[i.bucket] += i.openCents;
    map.set(i.currency, t);
  }
  return [...map.values()].sort(byCurrency);
}

function sumCredits(credits: readonly OpenCredit[]): CreditTotals[] {
  const map = new Map<string, CreditTotals>();
  for (const c of credits) {
    const t = map.get(c.currency) ?? { currency: c.currency, cents: 0, count: 0 };
    t.cents += c.cents;
    t.count++;
    map.set(c.currency, t);
  }
  return [...map.values()].sort(byCurrency);
}

/** Vergleich je Währung in fester Reihenfolge (EUR zuerst): Beträge verschiedener Währungen werden nicht verrechnet. */
function compareAmounts(a: OpenGroup, b: OpenGroup, pick: (t: OpenTotals) => number, currencies: readonly string[]): number {
  for (const c of currencies) {
    const of = (g: OpenGroup): number => {
      const t = g.totals.find((x) => x.currency === c);
      return t === undefined ? 0 : pick(t);
    };
    const d = of(b) - of(a);
    if (d !== 0) return d;
  }
  return 0;
}

interface AllOpen extends Omit<OpenItemsReport, "groupCount" | "itemCount"> {
  /** Guthaben von Kontakten ohne offene Rechnung (nur für die CSV-Datei). */
  creditOnly: OpenGroup[];
}

async function allOpen(orgId: string, raw: OpenItemsQuery, now: Date): Promise<AllOpen> {
  const { side, asOf: wanted, q, sort } = openItemsQuerySchema.parse(raw);
  const today = berlinDateKey(now);
  const asOf = wanted === undefined || wanted > today ? today : wanted;
  const rows = side === "RECEIVABLE" ? await openReceivables(orgId, asOf, today) : await openPayables(orgId, asOf, today);
  const refOf = await supplierResolver(orgId, [...rows.items, ...rows.credits].map((r) => r.contactId));

  const groups = new Map<string, OpenGroup>();
  const groupOf = (r: { contactId: string | null; contactName: string | null }): OpenGroup => {
    const ref = refOf(r.contactId, r.contactName);
    const g = groups.get(ref.key) ?? { ...ref, totals: [], credits: [], items: [], creditItems: [] };
    groups.set(ref.key, g);
    return g;
  };
  for (const { contactId, contactName, ...item } of rows.items) groupOf({ contactId, contactName }).items.push(item);
  for (const { contactId, contactName, ...credit } of rows.credits) groupOf({ contactId, contactName }).creditItems.push(credit);

  const needle = q.toLowerCase();
  const matching = [...groups.values()].filter(
    (g) => needle === "" || g.name.toLowerCase().includes(needle) || [...g.items, ...g.creditItems].some((i) => i.number?.toLowerCase().includes(needle)),
  );
  for (const g of matching) {
    g.items.sort((a, b) => (a.dueDay ?? "9999").localeCompare(b.dueDay ?? "9999") || (a.issueDay ?? "").localeCompare(b.issueDay ?? "") || a.id.localeCompare(b.id));
    g.totals = sumItems(g.items);
    g.credits = sumCredits(g.creditItems);
  }
  const totals = sumItems(matching.flatMap((g) => g.items));
  const currencies = totals.map((t) => t.currency);
  const byName = (a: OpenGroup, b: OpenGroup): number => a.name.localeCompare(b.name, "de") || a.key.localeCompare(b.key);
  const open = matching
    .filter((g) => g.items.length > 0)
    .sort((a, b) => (sort === "name" ? 0 : compareAmounts(a, b, sort === "overdue" ? (t) => t.overdueCents : (t) => t.openCents, currencies)) || byName(a, b));
  return {
    side, asOf, today, totals,
    credits: sumCredits(matching.flatMap((g) => g.creditItems)),
    groups: open,
    creditOnly: matching.filter((g) => g.items.length === 0).sort(byName),
    withoutData: rows.withoutData,
  };
}

/** Eine Seite Kontakte mit offenen Posten; Summen gelten immer für alle Treffer. `all`: ohne Seiten (Druckansicht). */
export async function openItems(orgId: string, raw: OpenItemsQuery = {}, opts: { now?: Date; all?: boolean } = {}): Promise<OpenItemsReport> {
  const { offset, limit } = openItemsQuerySchema.parse(raw);
  const { side, asOf, today, totals, credits, groups, withoutData } = await allOpen(orgId, raw, opts.now ?? new Date());
  return {
    side,
    asOf,
    today,
    totals,
    credits,
    withoutData,
    groups: opts.all ? groups : groups.slice(offset, offset + limit),
    groupCount: groups.length,
    itemCount: totals.reduce((s, t) => s + t.count, 0),
  };
}

const deDay = (day: string | null): Date | null => (day === null ? null : isoDayDate(day));

/** Alle Posten als CSV (eine Zeile je Rechnung bzw. Gutschrift); Guthaben stehen in einer eigenen Spalte. */
export async function openItemsCsv(orgId: string, raw: OpenItemsQuery, now: Date = new Date()): Promise<{ csv: string; asOf: string; side: OpenSide }> {
  const r = await allOpen(orgId, raw, now);
  type Row = { name: string; kind: string; number: string | null; issueDay: string | null; dueDay: string | null; overdueDays: number | null; age: string; currency: string; totalCents: number | null; openCents: number | null; creditCents: number | null };
  const rows = [...r.groups, ...r.creditOnly].flatMap((g): Row[] => [
    ...g.items.map((i) => ({ name: g.name, kind: "Rechnung", number: i.number, issueDay: i.issueDay, dueDay: i.dueDay, overdueDays: i.overdueDays, age: AGE_LABEL[i.bucket], currency: i.currency, totalCents: i.totalCents, openCents: i.openCents, creditCents: null })),
    ...g.creditItems.map((c) => ({ name: g.name, kind: "Gutschrift", number: c.number, issueDay: c.issueDay, dueDay: null, overdueDays: null, age: "", currency: c.currency, totalCents: null, openCents: null, creditCents: c.cents })),
  ]);
  const csv = csvTable<Row>(
    [
      col(r.side === "RECEIVABLE" ? "Kunde" : "Lieferant", "text", (x) => x.name),
      col("Art", "text", (x) => x.kind),
      col("Nummer", "text", (x) => x.number),
      col("Datum", "date", (x) => deDay(x.issueDay)),
      col("Fällig am", "date", (x) => deDay(x.dueDay)),
      col("Tage überfällig", "int", (x) => x.overdueDays),
      col("Alter", "text", (x) => x.age),
      col("Währung", "text", (x) => x.currency),
      col("Betrag", "cents", (x) => x.totalCents),
      col("Offen", "cents", (x) => x.openCents),
      col("Guthaben", "cents", (x) => x.creditCents),
      col("Stichtag", "date", () => isoDayDate(r.asOf)),
    ],
    rows,
  );
  return { csv, asOf: r.asOf, side: r.side };
}
