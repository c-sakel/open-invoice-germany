/**
 * Tatsächliche Einnahmen und Ausgaben (netto, nach Belegdatum) für Auswertung je Kategorie und Planung. Rein lesend.
 *
 * Quelle ist die Buchhaltung, soweit gebucht ist: aktive Buchungen auf Ertrags- und Aufwandskonten (Stornobuchung und ihr
 * Original heben sich auf und fehlen beide). Alles, was noch nicht gebucht ist, kommt aus Rechnungen und Belegen dazu. Ein
 * Vorgang zählt nie doppelt: eine gebuchte Rechnung oder ein gebuchter Beleg kommt nur über das Journal. Ohne Buchhaltung
 * stammt damit alles aus Rechnungen und Belegen.
 *
 * Fremdwährung wird mit dem Kurs des Belegs in Euro gerechnet; ohne Kurs bleibt die Belegwährung stehen.
 */
import type { Prisma } from "@/generated/prisma/client";
import { dbInternal } from "@/lib/db";
import { berlinDateKey, berlinMidnight } from "@/lib/berlin-time";
import { chunkIds } from "@/lib/id-filter";
import { mulDivRoundHalfUp } from "@/lib/money";
import { loadReceipts, receiptNetCents, type ReceiptRange } from "./receipts";
import { signedRevenueShareCents } from "./revenue";

export interface ActualLine {
  /** Berliner Belegtag JJJJ-MM-TT. */
  dayKey: string;
  currency: string;
  /** Einnahme bzw. Ausgabe positiv, Minderung negativ. */
  cents: number;
  categoryKey: string | null;
  /** Konto der Buchung; null = noch nicht gebucht. */
  account: { number: number; name: string; euerKey: string | null } | null;
  /** Beleg bzw. Rechnung einer nicht gebuchten Zeile. */
  documentId: string | null;
}

export interface Actuals {
  lines: ActualLine[];
  /** Belege ohne Datum oder Betrag: fehlen überall. */
  withoutData: number;
}

const iso = (day: string, offset = 0): Date => berlinMidnight(Number(day.slice(0, 4)), Number(day.slice(5, 7)), Number(day.slice(8, 10)) + offset);
/** Halboffener Berliner Zeitraum für Abfragen auf Zeitpunkte. */
export const rangeWhere = (r: ReceiptRange): { gte: Date; lt: Date } => ({ gte: iso(r.fromDay), lt: iso(r.toDay, 1) });

const LINE_SELECT = {
  side: true, amountCents: true, categoryKey: true, accountNumber: true,
  ledgerAccount: { select: { name: true, euerKey: true } },
  entry: { select: { documentDate: true } },
} as const satisfies Prisma.JournalLineSelect;

async function journalLines(orgId: string, range: ReceiptRange, kind: "REVENUE" | "EXPENSE"): Promise<ActualLine[]> {
  const [rows, categories] = await Promise.all([
    dbInternal.journalLine.findMany({
      where: { orgId, ledgerAccount: { kind }, entry: { documentDate: rangeWhere(range), reversesEntryId: null, reversedBy: { is: null } } },
      select: LINE_SELECT,
    }),
    dbInternal.bookingCategory.findMany({
      where: { orgId, ledgerAccountId: { not: null }, direction: kind === "REVENUE" ? "INCOME" : "EXPENSE" },
      select: { key: true, system: true, ledgerAccount: { select: { number: true } } },
      orderBy: [{ system: "desc" }, { key: "asc" }],
    }),
  ]);
  // Handbuchungen und Rechnungen tragen oft nur das Konto: die erste Kategorie dieses Kontos.
  const byAccount = new Map<number, string>();
  for (const c of categories) if (!byAccount.has(c.ledgerAccount!.number)) byAccount.set(c.ledgerAccount!.number, c.key);
  const positive = kind === "REVENUE" ? "C" : "D";
  return rows.map((l) => ({
    dayKey: berlinDateKey(l.entry.documentDate),
    currency: "EUR",
    cents: l.side === positive ? l.amountCents : -l.amountCents,
    categoryKey: l.categoryKey ?? byAccount.get(l.accountNumber) ?? null,
    account: { number: l.accountNumber, name: l.ledgerAccount.name, euerKey: l.ledgerAccount.euerKey },
    documentId: null,
  }));
}

/** `total` nach Gewichten verteilt; die Teile ergeben genau `total`. */
export function splitByWeight(total: number, weights: readonly number[]): number[] {
  const sum = weights.reduce((a, b) => a + b, 0);
  if (sum <= 0) return weights.map((_, i) => (i === 0 ? total : 0));
  let seen = 0;
  let done = 0;
  return weights.map((w) => {
    seen += w;
    const upTo = Math.sign(total) * mulDivRoundHalfUp(Math.abs(total), seen, sum);
    const part = upTo - done;
    done = upTo;
    return part;
  });
}

export async function loadExpenses(orgId: string, range: ReceiptRange): Promise<Actuals> {
  const [org, booked, { receipts, withoutData }] = await Promise.all([
    dbInternal.organization.findUnique({ where: { id: orgId }, select: { smallBusiness: true } }),
    journalLines(orgId, range, "EXPENSE"),
    loadReceipts(orgId, range),
  ]);
  const open = receipts.filter((r) => r.row.bookedEntryId === null);
  const allocations = new Map<string, { categoryKey: string; netCents: number }[]>();
  for (const ids of chunkIds(open.map((r) => r.row.id))) {
    const rows = await dbInternal.incomingAllocation.findMany({ where: { orgId, incomingInvoiceId: { in: ids } }, select: { incomingInvoiceId: true, categoryKey: true, netCents: true }, orderBy: { lineNo: "asc" } });
    for (const a of rows) allocations.set(a.incomingInvoiceId, [...(allocations.get(a.incomingInvoiceId) ?? []), a]);
  }
  const lines = open.flatMap((r): ActualLine[] => {
    const total = receiptNetCents(r, org?.smallBusiness ?? false);
    const parts = allocations.get(r.row.id) ?? [];
    const base = { dayKey: r.dayKey!, currency: r.currency!, account: null, documentId: r.row.id };
    if (parts.length === 0) return [{ ...base, cents: total, categoryKey: null }];
    const cents = splitByWeight(total, parts.map((p) => Math.abs(p.netCents)));
    return parts.map((p, i) => ({ ...base, cents: cents[i], categoryKey: p.categoryKey }));
  });
  return { lines: [...booked, ...lines], withoutData };
}

/** Rechnungsbetrag in Euro mit dem festgeschriebenen Kurs; ohne Kurs in der Rechnungswährung. */
export function inEuro(cents: number, inv: { currency: string; fxRateMicros: number | null; fxOverrideMicros: number | null }): { cents: number; currency: string } {
  const rate = inv.fxOverrideMicros ?? inv.fxRateMicros;
  if (inv.currency === "EUR" || rate === null || rate <= 0) return { cents, currency: inv.currency };
  return { cents: Math.sign(cents) * mulDivRoundHalfUp(Math.abs(cents), 1_000_000, rate), currency: "EUR" };
}

export async function loadIncome(orgId: string, range: ReceiptRange): Promise<Actuals> {
  const [booked, invoices] = await Promise.all([
    journalLines(orgId, range, "REVENUE"),
    dbInternal.invoice.findMany({
      where: { orgId, status: { not: "DRAFT" }, issueDate: rangeWhere(range) },
      select: { id: true, issueDate: true, currency: true, type: true, netTotalCents: true, grossTotalCents: true, payableCents: true, roundingCents: true, fxRateMicros: true, fxOverrideMicros: true },
    }),
  ]);
  const posted = new Set<string>();
  for (const ids of chunkIds(invoices.map((i) => i.id))) {
    const rows = await dbInternal.journalEntry.findMany({ where: { orgId, origin: "INVOICE", originId: { in: ids }, reversesEntryId: null, reversedBy: { is: null } }, select: { originId: true } });
    for (const e of rows) posted.add(e.originId!);
  }
  const open = invoices
    .filter((i) => !posted.has(i.id))
    .map((i): ActualLine => ({ dayKey: berlinDateKey(i.issueDate), ...inEuro(signedRevenueShareCents(i), i), categoryKey: null, account: null, documentId: i.id }));
  return { lines: [...booked, ...open], withoutData: 0 };
}
