/**
 * Bausteine für die Tests des EÜR-Rechenkerns (rein, ohne Datenbank): Konten wie im Kontenrahmenauszug (Art, Systemschlüssel,
 * EÜR-Schlüssel, Steuerschlüssel als Snapshot) und Buchungen mit Zeilen. Beträge in Cent, fiktiv.
 */
import { berlinMidnight } from "@/lib/berlin-time";
import type { LedgerKind } from "@/schemas/accounting";
import type { EuerJournalEntry, EuerJournalLine } from "@/domain/accounting/report/euer/compute";

export interface Acct {
  accountKind: LedgerKind;
  systemKey: string | null;
  euerKey: string | null;
  taxCode: string | null;
  categoryKey: string | null;
  deductibleBasisPoints: number;
}

function acct(accountKind: LedgerKind, p: Partial<Omit<Acct, "accountKind">> = {}): Acct {
  return {
    accountKind,
    systemKey: p.systemKey ?? null,
    euerKey: p.euerKey ?? null,
    taxCode: p.taxCode ?? null,
    categoryKey: p.categoryKey ?? null,
    deductibleBasisPoints: p.deductibleBasisPoints ?? 10000,
  };
}

export const A = {
  bank: acct("MONEY", { systemKey: "BANK", euerKey: "NEUTRAL_GELD" }),
  cash: acct("MONEY", { systemKey: "CASH", euerKey: "NEUTRAL_GELD" }),
  transit: acct("MONEY", { systemKey: "TRANSIT", euerKey: "NEUTRAL_GELD" }),
  debtor: acct("ASSET", { systemKey: "RECEIVABLES" }),
  creditor: acct("LIABILITY", { systemKey: "PAYABLES" }),
  rev19: acct("REVENUE", { euerKey: "BE_UMSATZ_STPFL", taxCode: "UST19" }),
  rev7: acct("REVENUE", { euerKey: "BE_UMSATZ_STPFL", taxCode: "UST7" }),
  revFree: acct("REVENUE", { euerKey: "BE_UMSATZ_STFREI", taxCode: "UST0_AUSFUHR" }),
  vat19: acct("TAX", { systemKey: "VAT_OUT_19", euerKey: "BE_UST_VEREINNAHMT", taxCode: "UST19" }),
  vat7: acct("TAX", { systemKey: "VAT_OUT_7", euerKey: "BE_UST_VEREINNAHMT", taxCode: "UST7" }),
  notDue19: acct("TAX", { systemKey: "VAT_OUT_NOT_DUE_19", euerKey: "BE_UST_VEREINNAHMT", taxCode: "UST19" }),
  skonto19: acct("REVENUE", { systemKey: "SKONTO_GRANTED_19", euerKey: "BE_UMSATZ_STPFL", taxCode: "UST19" }),
  downpayment19: acct("LIABILITY", { taxCode: "UST19" }),
  inputVat19: acct("TAX", { systemKey: "INPUT_VAT_19", euerKey: "BA_VORSTEUER", taxCode: "VST19" }),
  vat13b: acct("TAX", { systemKey: "VAT_OUT_13B_19", euerKey: "BE_UST_VEREINNAHMT", taxCode: "RC13B_EU" }),
  inputVat13b: acct("TAX", { systemKey: "INPUT_VAT_13B_19", euerKey: "BA_VORSTEUER", taxCode: "RC13B_EU" }),
  vatPrepayment: acct("TAX", { systemKey: "VAT_PREPAYMENT", euerKey: "BA_UST_ZAHLUNG", taxCode: "NO_VST", categoryKey: "UST_ZAHLUNG" }),
  ware: acct("EXPENSE", { euerKey: "BA_WARE", taxCode: "VST19", categoryKey: "WARENEINKAUF" }),
  fremd: acct("EXPENSE", { euerKey: "BA_FREMDLEISTUNG", taxCode: "VST19", categoryKey: "FREMDLEISTUNGEN" }),
  fremd13b: acct("EXPENSE", { euerKey: "BA_FREMDLEISTUNG", taxCode: "RC13B_EU", categoryKey: "FREMDLEISTUNG_13B_EU" }),
  miete: acct("EXPENSE", { euerKey: "BA_RAUM", taxCode: "VST19", categoryKey: "MIETE" }),
  bankFee: acct("EXPENSE", { euerKey: "BA_BANK", taxCode: "NO_VST", categoryKey: "BANKGEBUEHREN" }),
  reise: acct("EXPENSE", { euerKey: "BA_REISE", taxCode: "VST19", categoryKey: "REISEKOSTEN" }),
  bewirtungAbz: acct("EXPENSE", { euerKey: "BA_BEWIRTUNG_ABZ", taxCode: "VST19", categoryKey: "BEWIRTUNG_ABZ" }),
  bewirtungNichtAbz: acct("EXPENSE", { euerKey: "BA_BEWIRTUNG_ABZ", taxCode: "VST19", categoryKey: "BEWIRTUNG_NICHT_ABZ", deductibleBasisPoints: 0 }),
  bewirtungNichtAbzKonto: acct("EXPENSE", { euerKey: "BA_BEWIRTUNG_NICHT_ABZ", taxCode: "VST19" }),
  bewirtung70: acct("EXPENSE", { euerKey: "BA_BEWIRTUNG_ABZ", taxCode: "VST19", deductibleBasisPoints: 7000 }),
  gewerbesteuer70: acct("EXPENSE", { euerKey: "BA_GEWERBESTEUER", taxCode: "NO_VST", deductibleBasisPoints: 7000 }),
  writeOff: acct("EXPENSE", { euerKey: "BA_SONSTIGE", taxCode: "UST19" }),
  sonstigeNichtAbz: acct("EXPENSE", { euerKey: "BA_SONSTIGE", taxCode: "NO_VST", deductibleBasisPoints: 0 }),
  gwg: acct("EXPENSE", { euerKey: "BA_GWG", taxCode: "VST19", categoryKey: "GWG" }),
  noKey: acct("EXPENSE", { taxCode: "VST19" }),
  afa: acct("EXPENSE", { euerKey: "BA_AFA_BEWEGLICH" }),
  asset: acct("ASSET", { euerKey: "NEUTRAL_ANLAGE" }),
  privateWithdrawal: acct("PRIVATE", { systemKey: "PRIVATE_WITHDRAWAL", euerKey: "NEUTRAL_PRIVAT" }),
  privateDeposit: acct("PRIVATE", { systemKey: "PRIVATE_DEPOSIT", euerKey: "NEUTRAL_PRIVAT" }),
  withdrawalOther: acct("REVENUE", { euerKey: "BE_ENTNAHME_SONST", taxCode: "UST19" }),
} as const;

export type LineSpec = [Acct, "D" | "C", number] | [Acct, "D" | "C", number, { settles?: string | null; categoryKey?: string | null }];

export interface EntryOpts {
  origin?: string;
  originId?: string | null;
  documentDate?: string;
  reversesEntryId?: string | null;
}

let seqCounter = 0;

/** Kalendertag „JJJJ-MM-TT“ als Berliner Mitternacht. */
export function day(iso: string): Date {
  const [y, m, d] = iso.split("-").map(Number);
  return berlinMidnight(y, m, d);
}

export function entry(id: string, date: string, specs: readonly LineSpec[], opts: EntryOpts = {}): EuerJournalEntry {
  seqCounter += 1;
  const lines: EuerJournalLine[] = specs.map((s, i) => {
    const [a, side, amountCents] = s;
    const extra = s.length === 4 ? s[3] : {};
    return {
      id: `${id}-L${i + 1}`,
      side,
      amountCents,
      accountKind: a.accountKind,
      systemKey: a.systemKey,
      euerKey: a.euerKey,
      taxCode: a.taxCode,
      categoryKey: extra.categoryKey !== undefined ? extra.categoryKey : a.categoryKey,
      deductibleBasisPoints: a.deductibleBasisPoints,
      settlesEntryId: extra.settles ?? null,
    };
  });
  const booking = day(date);
  return {
    id,
    origin: opts.origin ?? "MANUAL",
    originId: opts.originId === undefined ? id : opts.originId,
    bookingDate: booking,
    documentDate: opts.documentDate ? day(opts.documentDate) : booking,
    fiscalYear: Number(date.slice(0, 4)),
    seq: seqCounter,
    reversesEntryId: opts.reversesEntryId ?? null,
    reversedById: null,
    lines,
  };
}

/**
 * Generalumkehr wie im Journal-Dienst: Seiten getauscht, gleiche Snapshots und `settlesEntryId`, gleiche Herkunft.
 * Liefert [Original mit reversedById, Storno].
 */
export function reverse(orig: EuerJournalEntry, id: string, date?: string): [EuerJournalEntry, EuerJournalEntry] {
  seqCounter += 1;
  const booking = date ? day(date) : orig.bookingDate;
  const rev: EuerJournalEntry = {
    ...orig,
    id,
    bookingDate: booking,
    fiscalYear: date ? Number(date.slice(0, 4)) : orig.fiscalYear,
    seq: seqCounter,
    reversesEntryId: orig.id,
    reversedById: null,
    lines: orig.lines.map((l, i) => ({ ...l, id: `${id}-L${i + 1}`, side: l.side === "D" ? "C" : "D" })),
  };
  return [{ ...orig, reversedById: id }, rev];
}
