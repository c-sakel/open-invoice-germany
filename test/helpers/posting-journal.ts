/**
 * Testhilfen für die Buchungsregeln Ausgangsseite (rein, ohne Datenbank): Belege/Zahlungen, Kontenrahmen SKR03,
 * Zuordnung und ein kleines Journal im Speicher, das Entwürfe prüft (`validateEntryDraft`), Ids vergibt und die
 * Sicht „Rechnungsbuchung + ausgleichende Zeilen“ liefert.
 */
import { expect } from "vitest";
import { mappingLookup, type DocInput, type PaymentInput, type PostingContext } from "@/domain/accounting/posting/outgoing";
import { SYSTEM_KEYS, type SystemKey } from "@/domain/accounting/chart/system-keys";
import { systemAccountNumber } from "@/domain/accounting/chart";
import { validateEntryDraft, type JournalEntryDraft, type ValidatedEntryDraft } from "@/domain/accounting/journal/draft";
import { isBlocked, isSkipped, type InvoiceLedger, type SystemAccounts } from "@/domain/accounting/posting/journal-common";

export const ACC = {
  bank: 1200,
  receivables: 1400,
  vat19: 1776,
  vat7: 1771,
  notDue19: 1766,
  notDue7: 1761,
  skonto19: 8736,
  skonto7: 8731,
  skonto0: 8730,
  rev19: 8400,
  rev7: 8300,
  rev16: 8400,
  ig: 8125,
  ku: 8195,
  diff: 8191,
  dp19: 1718,
  dp7: 1711,
} as const;

/** Systemkonten SKR03 (wie im Kontenrahmenauszug). */
export function skr03Accounts(over: Partial<Record<SystemKey, number | null>> = {}): SystemAccounts {
  const out: Partial<Record<SystemKey, number | null>> = {};
  for (const k of SYSTEM_KEYS) out[k] = systemAccountNumber("SKR03", k);
  return { ...out, ...over };
}

interface MappingRow {
  kind: string;
  key: string;
  account: number;
  buKey: string | null;
}

const rows: MappingRow[] = [
  { kind: "REVENUE", key: "REGULAR|S|19", account: ACC.rev19, buKey: null },
  { kind: "REVENUE", key: "REGULAR|S|7", account: ACC.rev7, buKey: null },
  { kind: "REVENUE", key: "REGULAR|S|16", account: ACC.rev16, buKey: null },
  { kind: "REVENUE", key: "REGULAR|Z|0", account: ACC.rev19, buKey: null },
  { kind: "REVENUE", key: "IG_LIEFERUNG|K|0", account: ACC.ig, buKey: null },
  { kind: "REVENUE", key: "KLEINUNTERNEHMER|E|0", account: ACC.ku, buKey: null },
  { kind: "DOWNPAYMENT", key: "REGULAR|S|19", account: ACC.dp19, buKey: null },
  { kind: "DOWNPAYMENT", key: "REGULAR|S|7", account: ACC.dp7, buKey: null },
];

/** Kontext des Journals: Forderungen als Sammelkonto, Bank 1200. */
export function journalCtx(over: Partial<PostingContext> = {}, extraRows: MappingRow[] = []): PostingContext {
  return { mapping: mappingLookup([...rows, ...extraRows]), bank: ACC.bank, cash: 1000, debtorOf: () => ACC.receivables, ...over };
}

export const T = (iso: string): Date => new Date(iso);

export function doc(over: Partial<DocInput> = {}): DocInput {
  return {
    id: "inv1",
    number: "RE-2425-1",
    type: "INVOICE",
    taxScheme: "REGULAR",
    currency: "EUR",
    issueDate: T("2425-05-10T00:00:00Z"),
    dueDate: T("2425-05-24T00:00:00Z"),
    customerId: "cust1",
    buyerName: "Muster GmbH",
    buyerVatId: null,
    correctsType: null,
    correctsNumber: null,
    isStorno: false,
    breakdown: [{ taxCategory: "S", taxRate: 19, netCents: 100000, taxCents: 19000 }],
    netTotalEurCents: null,
    taxTotalEurCents: null,
    fxRateMicros: null,
    fxRateSource: null,
    deductions: [],
    archiveSha256: null,
    ...over,
  };
}

export function payment(over: Partial<PaymentInput> = {}): PaymentInput {
  return {
    id: "pay1",
    invoiceId: "inv1",
    invoiceNumber: "RE-2425-1",
    invoiceCurrency: "EUR",
    customerId: "cust1",
    buyerName: "Muster GmbH",
    kind: "PAYMENT",
    amountCents: 119000,
    paidAt: T("2425-06-03T09:15:00Z"),
    method: "TRANSFER",
    provider: "BANK",
    reference: null,
    providerPaymentId: null,
    isSkonto: false,
    skontoForPaymentId: null,
    reversesPaymentId: null,
    ...over,
  };
}

export function asDraft(v: unknown): JournalEntryDraft {
  if (isBlocked(v) || isSkipped(v) || v === null || typeof v !== "object" || !("lines" in v)) {
    throw new Error(`kein Entwurf: ${JSON.stringify(v)}`);
  }
  return v as JournalEntryDraft;
}

interface Posted {
  id: string;
  entry: ValidatedEntryDraft;
}

/** Journal im Speicher: jede Buchung muss `validateEntryDraft` bestehen. */
export class MemJournal {
  readonly entries: Posted[] = [];

  post(draft: JournalEntryDraft): string {
    const entry = validateEntryDraft(draft);
    const id = `e${this.entries.length + 1}`;
    this.entries.push({ id, entry });
    return id;
  }

  ledger(entryId: string): InvoiceLedger {
    const own = this.entries.find((e) => e.id === entryId);
    if (!own) throw new Error(`Buchung ${entryId} fehlt`);
    const pick = (l: ValidatedEntryDraft["lines"][number]) => ({
      accountNumber: l.accountNumber,
      side: l.side,
      amountCents: l.amountCents,
      taxCode: l.taxCode,
      vatKz: l.vatKz,
      vatBaseCents: l.vatBaseCents,
    });
    return {
      entryId,
      lines: own.entry.lines.map(pick),
      settling: this.entries
        .filter((e) => e.id !== entryId)
        .flatMap((e) =>
          e.entry.lines
            .filter((l) => l.settlesEntryId === entryId)
            .map((l) => ({ ...pick(l), entryId: e.id, origin: e.entry.origin, originId: e.entry.originId })),
        ),
    };
  }

  /** Saldo Soll minus Haben über alle Buchungen. */
  balance(accountNumber: number): number {
    let s = 0;
    for (const e of this.entries) for (const l of e.entry.lines) if (l.accountNumber === accountNumber) s += l.side === "D" ? l.amountCents : -l.amountCents;
    return s;
  }

  /** Summe der Bemessungsgrundlagen je Kennzahl. */
  kzBase(kz: string): number {
    let s = 0;
    for (const e of this.entries) for (const l of e.entry.lines) if (l.vatKz === kz) s += l.vatBaseCents ?? 0;
    return s;
  }

  kzLines(): number {
    return this.entries.flatMap((e) => e.entry.lines).filter((l) => l.vatKz !== null).length;
  }
}

/** Soll = Haben, alle Beträge positiv, Daten Berliner Mitternacht (über validateEntryDraft). */
export function expectValid(draft: JournalEntryDraft): ValidatedEntryDraft {
  const v = validateEntryDraft(draft);
  expect(v.lines.length).toBeGreaterThanOrEqual(2);
  return v;
}
