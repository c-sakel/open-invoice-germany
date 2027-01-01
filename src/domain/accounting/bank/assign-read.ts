/**
 * Lesesicht eines Bankumsatzes für die Zuordnung (nur lesend): Zuordnungen (ASSIGN/UNDO), Zahlungs-Matches, Rest,
 * Geldkonto der IBAN, erlaubte Ziele und Kategorien je Richtung sowie Gegenumsatz-Vorschläge für Umbuchungen
 * (gleicher Betrag, andere Richtung, ± 5 Tage, anderes Konto mit Geldkonto; Rückgabe eigener Zahlung auch auf demselben Konto).
 * IBANs nur maskiert, kein Verwendungszweck. Fremder oder unbekannter Umsatz -> 404.
 */
import { dbInternal } from "@/lib/db";
import { maskIban, normalizeIban } from "@/lib/iban";
import { NotFoundError } from "@/domain/errors";
import { bankCategoryUsable, type BankDirection } from "../posting/bank";
import { loadCategoryContext } from "./targets/category";

const SUGGEST_DAYS = 5;
const SUGGEST_MAX = 10;
const DAY_MS = 86_400_000;

export interface AccountingAssignmentView {
  id: string;
  kind: string;
  target: string;
  amountCents: number;
  categoryKey: string | null;
  taxCode: string | null;
  incomingInvoiceId: string | null;
  /** Nur INCOME_PAYMENT: Einnahme ohne eigene Rechnung. */
  incomeId: string | null;
  /** Nur RECORDED: schon eingetragene Zahlung (`order:<Bestellung>` oder `payment:<Zahlung>`). */
  recordedKey: string | null;
  counterpartTransactionId: string | null;
  journalEntryId: string | null;
  refAssignmentId: string | null;
  /** ASSIGN wurde zurückgenommen. */
  undone: boolean;
  reason: string | null;
  text: string | null;
  createdBy: string;
  createdAt: Date;
}

export interface AccountingMatchView {
  id: string;
  kind: string;
  invoiceId: string;
  invoiceNumber: string | null;
  paymentId: string | null;
  amountCents: number;
  confirmedAt: Date;
}

export interface CounterpartSuggestion {
  id: string;
  bookingDate: Date;
  direction: string;
  kind: string;
  amountCents: number;
  status: string;
  accountIbanMasked: string;
}

export interface AssignableCategory {
  key: string;
  name: string;
  direction: string;
  defaultTaxCode: string | null;
  receiptRequired: boolean;
}

export interface BankTransactionAccounting {
  enabled: boolean;
  transaction: {
    id: string;
    status: string;
    direction: string;
    kind: string;
    amountCents: number;
    allocatedCents: number;
    currency: string;
    bookingDate: Date;
    accountIbanMasked: string;
  };
  restCents: number;
  moneyAccount: { number: number; name: string } | null;
  assignments: AccountingAssignmentView[];
  matches: AccountingMatchView[];
  /** Zuordnungsziele dieses Umsatzes (Rechnung = Bankabgleich, nur Gutschriften). */
  targets: string[];
  categories: AssignableCategory[];
  counterpartSuggestions: CounterpartSuggestion[];
}

function targetsFor(direction: string, kind: string): string[] {
  if (kind === "OWN_RETURN") return ["CATEGORY"];
  return direction === "CRDT" ? ["INVOICE", "INCOME_PAYMENT", "INCOMING_PAYMENT", "CATEGORY", "CASH"] : ["INCOMING_PAYMENT", "INCOMING_PAID", "CATEGORY", "CASH"];
}

export async function getBankTransactionAccounting(orgId: string, txId: string): Promise<BankTransactionAccounting> {
  if (typeof txId !== "string" || txId.length === 0 || txId.length > 64) throw new NotFoundError("Bankumsatz nicht gefunden.");
  const t = await dbInternal.bankTransaction.findFirst({
    where: { id: txId, orgId },
    select: { id: true, status: true, direction: true, kind: true, amountCents: true, allocatedCents: true, currency: true, bookingDate: true, accountIban: true },
  });
  if (!t) throw new NotFoundError("Bankumsatz nicht gefunden.");
  const settings = await dbInternal.accountingSettings.findUnique({ where: { orgId }, select: { enabled: true } });
  const iban = normalizeIban(t.accountIban);

  const [rows, matches, money, ctx] = await Promise.all([
    dbInternal.bankAssignment.findMany({
      where: { orgId, transactionId: txId },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      select: {
        id: true, kind: true, target: true, amountCents: true, categoryKey: true, taxCode: true, incomingInvoiceId: true, incomeId: true, recordedKey: true, counterpartTransactionId: true,
        journalEntryId: true, refAssignmentId: true, reason: true, text: true, createdBy: true, createdAt: true, undoneBy: { select: { id: true } },
      },
    }),
    dbInternal.bankMatch.findMany({
      where: { orgId, transactionId: txId },
      orderBy: [{ confirmedAt: "asc" }, { id: "asc" }],
      select: { id: true, kind: true, invoiceId: true, paymentId: true, amountCents: true, confirmedAt: true, invoice: { select: { number: true } } },
    }),
    iban.length === 0 ? Promise.resolve(null) : dbInternal.ledgerAccount.findFirst({ where: { orgId, iban, archived: false }, select: { number: true, name: true } }),
    loadCategoryContext(dbInternal, orgId, t.bookingDate),
  ]);

  const direction: BankDirection | null = t.direction === "DBIT" || t.direction === "CRDT" ? t.direction : null;
  const categories: AssignableCategory[] =
    direction === null
      ? []
      : ctx.categories
          .filter((c) => (t.kind !== "OWN_RETURN" || c.direction === "TRANSFER") && bankCategoryUsable(c, ctx.accounts, direction, null, ctx.smallBusiness))
          .map((c) => ({ key: c.key, name: c.name, direction: c.direction, defaultTaxCode: c.defaultTaxCode, receiptRequired: c.receiptRequired }));

  return {
    enabled: settings?.enabled === true,
    transaction: {
      id: t.id,
      status: t.status,
      direction: t.direction,
      kind: t.kind,
      amountCents: t.amountCents,
      allocatedCents: t.allocatedCents,
      currency: t.currency,
      bookingDate: t.bookingDate,
      accountIbanMasked: iban.length === 0 ? "" : maskIban(iban),
    },
    restCents: t.amountCents - t.allocatedCents,
    moneyAccount: money,
    assignments: rows.map(({ undoneBy, ...r }) => ({ ...r, undone: undoneBy !== null })),
    matches: matches.map(({ invoice, ...m }) => ({ ...m, invoiceNumber: invoice.number })),
    targets: direction === null ? [] : targetsFor(t.direction, t.kind),
    categories,
    counterpartSuggestions: await counterpartSuggestions(orgId, t, ctx.categories.filter((c) => c.direction === "TRANSFER").map((c) => c.key)),
  };
}

/** Gegenumsätze für eine Umbuchung; bereits gepaarte Umsätze und Konten ohne Geldkonto entfallen. */
async function counterpartSuggestions(
  orgId: string,
  t: { id: string; direction: string; kind: string; amountCents: number; currency: string; bookingDate: Date; accountIban: string },
  transferKeys: readonly string[],
): Promise<CounterpartSuggestion[]> {
  if (t.currency !== "EUR" || (t.direction !== "CRDT" && t.direction !== "DBIT")) return [];
  const own = normalizeIban(t.accountIban);
  const candidates = await dbInternal.bankTransaction.findMany({
    where: {
      orgId,
      id: { not: t.id },
      direction: t.direction === "CRDT" ? "DBIT" : "CRDT",
      amountCents: t.amountCents,
      currency: "EUR",
      bookingDate: { gte: new Date(t.bookingDate.getTime() - SUGGEST_DAYS * DAY_MS), lte: new Date(t.bookingDate.getTime() + SUGGEST_DAYS * DAY_MS) },
      status: { in: ["OPEN", "PARTIAL", "MATCHED"] },
    },
    orderBy: [{ bookingDate: "asc" }, { id: "asc" }],
    take: 50,
    select: { id: true, bookingDate: true, direction: true, kind: true, amountCents: true, allocatedCents: true, status: true, accountIban: true },
  });
  if (candidates.length === 0) return [];
  const ibans = [...new Set(candidates.map((c) => normalizeIban(c.accountIban)).filter((i) => i.length > 0))];
  const withMoney = new Set(
    (await dbInternal.ledgerAccount.findMany({ where: { orgId, iban: { in: ibans }, archived: false }, select: { iban: true } })).flatMap((a) => (a.iban === null ? [] : [a.iban])),
  );
  const ids = candidates.map((c) => c.id);
  const active = { orgId, kind: "ASSIGN", undoneBy: { is: null } } as const;
  // Gepaart: Gegenumsatz einer anderen aktiven Umbuchung oder selbst mit Verweis auf einen anderen Umsatz.
  const [referenced, pointing] = await Promise.all([
    dbInternal.bankAssignment.findMany({ where: { ...active, counterpartTransactionId: { in: ids }, transactionId: { not: t.id } }, select: { counterpartTransactionId: true } }),
    dbInternal.bankAssignment.findMany({ where: { ...active, transactionId: { in: ids }, counterpartTransactionId: { not: null, notIn: [t.id] } }, select: { transactionId: true } }),
  ]);
  const taken = new Set<string>([...referenced.flatMap((r) => (r.counterpartTransactionId === null ? [] : [r.counterpartTransactionId])), ...pointing.map((p) => p.transactionId)]);
  // Eigener Umsatz schon gepaart: nur noch dieser Partner.
  const ownPairs = await dbInternal.bankAssignment.findMany({
    where: { OR: [{ ...active, counterpartTransactionId: t.id }, { ...active, transactionId: t.id, counterpartTransactionId: { not: null } }] },
    select: { transactionId: true, counterpartTransactionId: true },
  });
  const partners = new Set(ownPairs.flatMap((p) => (p.transactionId === t.id ? (p.counterpartTransactionId === null ? [] : [p.counterpartTransactionId]) : [p.transactionId])));
  // Belegt als Umbuchung (gleicher Betrag, ohne Gegenseite oder mit Rückverweis): auch bei MATCHED geeignet.
  const transferAssigned = new Set(
    (
      await dbInternal.bankAssignment.findMany({
        where: { ...active, transactionId: { in: ids }, target: "CATEGORY", categoryKey: { in: [...transferKeys] }, amountCents: t.amountCents, OR: [{ counterpartTransactionId: null }, { counterpartTransactionId: t.id }] },
        select: { transactionId: true },
      })
    ).map((a) => a.transactionId),
  );
  const out: CounterpartSuggestion[] = [];
  for (const c of candidates) {
    const iban = normalizeIban(c.accountIban);
    if (taken.has(c.id)) continue;
    if (partners.size > 0 && !partners.has(c.id)) continue;
    const open = (c.status === "OPEN" || c.status === "PARTIAL") && c.amountCents - c.allocatedCents >= t.amountCents;
    if (!open && !transferAssigned.has(c.id)) continue;
    if (iban === own) {
      // Rückgabe eigener Zahlung: Belastung und Rückgabe auf demselben Konto.
      const credit = t.direction === "CRDT" ? t : c;
      if (credit.kind !== "OWN_RETURN") continue;
    } else if (!withMoney.has(iban)) {
      continue;
    }
    out.push({ id: c.id, bookingDate: c.bookingDate, direction: c.direction, kind: c.kind, amountCents: c.amountCents, status: c.status, accountIbanMasked: maskIban(iban) });
    if (out.length >= SUGGEST_MAX) break;
  }
  return out;
}
