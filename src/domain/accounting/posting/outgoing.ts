/**
 * Buchungskern der Ausgangsseite (rein, ohne Datenbank und ohne Dateiformat): festgeschriebene Belege und Zahlungen
 * werden zu Buchungsplaenen mit Gruppen, Konten und Betraegen in EUR-Cent. Empfaenger sind der DATEV-Export
 * (baut daraus Zeilen und Zellen) und das Journal. Was sich nicht eindeutig abbilden laesst, ist MANUAL (nie geraten);
 * fehlende Konten oder Debitoren sind ISSUES. Formatgrenzen (Betragsbereich, Feldlaengen) prueft der Empfaenger.
 * Geld ausschliesslich in Integer-Cent; EUR-Werte nur aus den eingefrorenen Belegfeldern.
 */
import { berlinMonthKey } from "@/lib/berlin-time";
import { normalizeVatId, vatIdFormatProblem } from "@/lib/vat-id";
import { toEurCents } from "@/domain/fx/convert";
import { startsWithFormula } from "@/lib/formula-guard";
import type { DatevMappingKind } from "@/schemas/datev";
import type { OssKind, OssPart } from "@/domain/oss/classify";
import { roundingWithinLimit } from "@/domain/invoice/amounts";
import { isMoneyIssue, isMoneyManual, moneyAccount } from "./money";

/**
 * One-Stop-Shop-Anteile eines Belegs (nur Journal, aus `posting/oss.ts`): Teile einer Steuergruppe nach Lieferung und sonstiger
 * Leistung oder null, wenn die Gruppe keine ausländische Steuer trägt.
 */
export interface DocOss {
  parts(taxCategory: string, taxRate: number, netCents: number, taxCents: number): OssPart[] | null;
  /** Dasselbe für die Abschlagsrechnungen, die eine Schlussrechnung abzieht. */
  deductions: ReadonlyMap<string, DocOss>;
}

/** Konten des One-Stop-Shops (Systemkonten, keine Zuordnung durch den Nutzer). */
export interface OssAccounts {
  revenue: Readonly<Record<OssKind, number>>;
  downpayment: number;
}

export interface DocInput {
  id: string;
  number: string;
  /** INVOICE | CREDIT_NOTE | CORRECTION | PARTIAL | DOWNPAYMENT | FINAL */
  type: string;
  taxScheme: string;
  currency: string;
  issueDate: Date;
  dueDate: Date | null;
  customerId: string;
  buyerName: string;
  buyerVatId: string | null;
  correctsType: string | null;
  correctsNumber: string | null;
  /** Storno = Gutschrift, die das Original auf CANCELLED setzt. */
  isStorno: boolean;
  breakdown: { taxCategory: string; taxRate: number; netCents: number; taxCents: number }[];
  netTotalEurCents: number | null;
  taxTotalEurCents: number | null;
  fxRateMicros: number | null;
  fxRateSource: string | null;
  /** Abzuege der Schlussrechnung; Netto/Steuer liefert der Ladeweg (Snapshot der Abschlagsrechnung). */
  deductions: { taxCategory: string; taxRate: number; grossCents: number; netCents?: number; taxCents?: number; downpaymentInvoiceId?: string }[];
  archiveSha256: string | null;
  /** Bruttosumme laut Beleg (Belegwaehrung); fehlt sie, entfaellt der Summenabgleich. */
  grossTotalCents?: number | null;
  /** Steueraufschluesselung nicht (vollstaendig) lesbar: nie teilweise buchen. */
  breakdownUnreadable?: boolean;
  /** Rundungsbetrag BT-114 (Belegwaehrung); fehlt/0 = keiner. */
  roundingCents?: number;
  /** Nur Journal: Anteile im One-Stop-Shop; fehlt bei allen anderen Belegen und im DATEV-Export ohne Journal. */
  oss?: DocOss | null;
  /** Kostenstelle fuer das DATEV-Feld KOST1 (nur DATEV-Export; das Journal traegt keine). */
  kost1?: string | null;
}

export interface PaymentInput {
  id: string;
  invoiceId: string;
  invoiceNumber: string;
  invoiceCurrency: string;
  customerId: string;
  buyerName: string;
  kind: "PAYMENT" | "REVERSAL";
  amountCents: number;
  paidAt: Date;
  method: string;
  provider: string | null;
  reference: string | null;
  providerPaymentId: string | null;
  isSkonto: boolean;
  skontoForPaymentId: string | null;
  reversesPaymentId: string | null;
  reversedOriginal?: PaymentInput;
  /** Normalisierte IBAN des Bankkontos des zugeordneten Bankumsatzes (nur Journal; DATEV liefert sie nicht). */
  bankIban?: string | null;
  /** Mehrere Bankumsaetze mit verschiedenen IBANs tragen diese Zahlung: Geldkonto nicht eindeutig. */
  bankIbanAmbiguous?: boolean;
  /** Kostenstelle der Rechnung fuer das DATEV-Feld KOST1 (nur DATEV-Export, nur bei Skonto). */
  kost1?: string | null;
}

export interface MappingLookup {
  get(kind: DatevMappingKind, key: string): { account: number; buKey: string | null } | undefined;
}

export function mappingLookup(rows: readonly { kind: string; key: string; account: number; buKey: string | null }[]): MappingLookup {
  const map = new Map(rows.map((r) => [`${r.kind}\u0000${r.key}`, { account: r.account, buKey: r.buKey }]));
  return { get: (kind, key) => map.get(`${kind}\u0000${key}`) };
}

/** Schluessel der einen Zuordnungszeile fuer den Rundungsbetrag (Art ROUNDING). */
export const ROUNDING_MAPPING_KEY = "CENT";

/** Konto des Rundungsbetrags laut Zuordnung; null ohne Zeile. */
export function mappedRounding(mapping: MappingLookup): { account: number; buKey: string | null } | null {
  return mapping.get("ROUNDING", ROUNDING_MAPPING_KEY) ?? null;
}

/** Kontenquelle des Kerns: Zuordnung (Erloese, Geldkonten), Bank- und Kassenkonto, Personenkonto je Kunde. */
export interface PostingContext {
  mapping: MappingLookup;
  bank: number | null;
  cash: number | null;
  /** Geldtransit: Zahlungen ueber einen Shop, die gesammelt ausgezahlt werden (nur Journal). */
  transit?: number | null;
  debtorOf(customerId: string): number | null;
  /**
   * Geldkonto je normalisierter IBAN (nur Journal). Nicht leer: Bankzahlungen mit IBAN buchen auf das zugeordnete Konto,
   * ohne Zuordnung ist es MISSING_BANK_LINK. `null`/leer/fehlend (DATEV-Export, Bestand): Bankkonto der Einstellungen.
   */
  bankByIban?: ReadonlyMap<string, number> | null;
  /** IBANs archivierter Geldkonten: Buchung darauf ist MISSING_BANK_LINK (nie auf ein anderes Konto ausweichen). */
  bankArchivedIbans?: ReadonlySet<string> | null;
  /** Konten des One-Stop-Shops; `null`/fehlend, solange eines davon im Kontenplan fehlt. */
  oss?: OssAccounts | null;
  /** Konto fuer den Rundungsbetrag (BT-114) einer Rechnung; `null`/fehlend: solche Belege bleiben MANUAL. */
  rounding?: { account: number; buKey: string | null } | null;
}

export type PostingIssueCode = "MISSING_MAPPING" | "MISSING_TRANSIT" | "MISSING_BANK" | "MISSING_BANK_LINK" | "MISSING_DEBTOR";

export interface PostingIssue {
  code: PostingIssueCode;
  message: string;
  key?: string;
  documents?: string[];
}

export const docItemKey = (id: string): string => `doc:${id}`;
export const paymentItemKey = (id: string): string => `pay:${id}`;

export type RevenueKind = Extract<DatevMappingKind, "REVENUE" | "DOWNPAYMENT">;

export interface OutgoingGroup {
  taxCategory: string;
  taxRate: number;
  revenueKind: RevenueKind;
  account: number;
  buKey: string | null;
  /** Brutto, Netto, Steuer in EUR-Cent (vorzeichenbehaftet; netEur + taxEur = grossEur). */
  grossEur: number;
  netEur: number;
  taxEur: number;
  /** Brutto in Belegwaehrung. */
  grossDoc: number;
  /** One-Stop-Shop: Lieferung oder sonstige Leistung (Steuer des Kundenlands); fehlt bei deutschen Umsaetzen. */
  oss?: OssKind;
}

export interface OutgoingDeduction {
  taxCategory: string;
  taxRate: number;
  account: number;
  buKey: string | null;
  grossEur: number;
  /** null, wenn die Eingabe keine (oder keine zum Brutto passende) Aufteilung liefert. */
  netEur: number | null;
  taxEur: number | null;
  /** Abgezogene Abschlagsrechnung (nur Journal; fehlt, wenn die Eingabe keinen Verweis liefert). */
  downpaymentInvoiceId?: string;
  /** One-Stop-Shop: Lieferung oder sonstige Leistung. */
  oss?: OssKind;
}

export interface OutgoingManual {
  kind: "MANUAL";
  key: string;
  month: string;
  reason: string;
  amountCents: number;
  /** Waehrung des Betrags (Belegwaehrung oder EUR, je nach Quelle des Betrags). */
  currency: string;
}

export type OutgoingDocPlan =
  | {
      kind: "BOOK";
      key: string;
      month: string;
      debtor: number;
      /** Steuerschema des Belegs (REGULAR, IG_LIEFERUNG, KLEINUNTERNEHMER, DIFFERENZ, ...). */
      taxScheme: string;
      label: string;
      bookingText: string;
      info: [string, string][];
      /** Nummer des korrigierten Belegs (unformatiert). */
      belegfeld2?: string;
      /** Nur bei innergemeinschaftlichen Belegen: normalisierte USt-IdNr. (null = keine) und Formatbefund. */
      ig: { vatId: string | null; problem: string | null } | null;
      formulaName: boolean;
      totalEur: number;
      /** Rundungsbetrag in EUR-Cent (Vorzeichen wie am Beleg: + erhoeht die Forderung), ohne Steuer; fehlt ohne Rundungsbetrag. */
      rounding?: { account: number; buKey: string | null; cents: number };
      /** Gruppen mit Betrag ungleich 0, in Reihenfolge der Steueraufschluesselung. */
      groups: OutgoingGroup[];
      /** Abzuege mit Betrag ungleich 0. */
      deductions: OutgoingDeduction[];
    }
  | OutgoingManual
  | { kind: "EMPTY"; key: string; month: string }
  /** `amountsEur`: Brutto der buchenden Gruppen und aller Abzuege, fuer Bereichspruefungen des Empfaengers. */
  | { kind: "ISSUES"; key: string; issues: PostingIssue[]; amountsEur: number[] };

export type OutgoingPaymentPlan =
  | {
      kind: "BOOK";
      key: string;
      month: string;
      paymentId: string;
      invoiceId: string;
      debtor: number;
      money: { account: number; buKey: string | null };
      /** Betrag, immer positiv. */
      cents: number;
      /** Gegenbuchung einer Zahlung. */
      reversal: boolean;
      /** Gefaltete Skontozeile (Betrag positiv); ob sie darstellbar ist, entscheidet der Empfaenger. */
      skonto: { paymentId: string; cents: number } | null;
      coveredKeys: string[];
      ref: string;
      source: string;
    }
  | OutgoingManual
  | { kind: "EMPTY"; key: string; month: string }
  | { kind: "ISSUES"; key: string; issues: PostingIssue[] }
  | { kind: "SKIP"; key: string; reason: "CREDIT_OFFSET" | "FOLDED_SKONTO" };

function rateKey(scheme: string, category: string, rate: number): string {
  return `${scheme}|${category}|${String(Number(rate))}`;
}

/** 123456 -> "1.234,56" (Betragsangabe in Begruendungen). */
function formatAmountDe(cents: number): string {
  const neg = cents < 0;
  const abs = Math.abs(cents);
  const euro = String(Math.floor(abs / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  return `${neg ? "-" : ""}${euro},${String(abs % 100).padStart(2, "0")}`;
}

function docLabel(doc: DocInput): string {
  if (doc.type === "CREDIT_NOTE") return doc.isStorno ? "Storno" : "Gutschrift";
  switch (doc.type) {
    case "DOWNPAYMENT":
      return "Abschlagsrechnung";
    case "FINAL":
      return "Schlussrechnung";
    case "PARTIAL":
      return "Teilrechnung";
    case "CORRECTION":
      return "Korrektur";
    default:
      return "Rechnung";
  }
}

export interface EurGroup {
  taxCategory: string;
  taxRate: number;
  grossEur: number;
  netEur: number;
  taxEur: number;
  grossDoc: number;
}

/**
 * Gruppen in EUR; Fremdwaehrung ueber den eingefrorenen Kurs, Rundungsdifferenz getrennt fuer Netto und Steuer
 * auf die betragsgroesste Gruppe (Summen = eingefrorene EUR-Belegwerte).
 */
export function groupsInEur(doc: DocInput): EurGroup[] | string {
  if (doc.currency === "EUR") {
    return doc.breakdown.map((b) => ({
      taxCategory: b.taxCategory,
      taxRate: b.taxRate,
      grossEur: b.netCents + b.taxCents,
      netEur: b.netCents,
      taxEur: b.taxCents,
      grossDoc: b.netCents + b.taxCents,
    }));
  }
  if (doc.fxRateMicros === null || doc.netTotalEurCents === null || doc.taxTotalEurCents === null) {
    return "Fremdwährungsbeleg ohne EUR-Werte";
  }
  const rate = doc.fxRateMicros;
  const parts = doc.breakdown.map((b) => ({ net: toEurCents(b.netCents, rate), tax: toEurCents(b.taxCents, rate) }));
  const diffNet = doc.netTotalEurCents - parts.reduce((s, p) => s + p.net, 0);
  const diffTax = doc.taxTotalEurCents - parts.reduce((s, p) => s + p.tax, 0);
  if ((diffNet !== 0 || diffTax !== 0) && parts.length > 0) {
    let big = 0;
    doc.breakdown.forEach((b, i) => {
      if (Math.abs(b.netCents + b.taxCents) > Math.abs(doc.breakdown[big].netCents + doc.breakdown[big].taxCents)) big = i;
    });
    parts[big].net += diffNet;
    parts[big].tax += diffTax;
  }
  return doc.breakdown.map((b, i) => ({
    taxCategory: b.taxCategory,
    taxRate: b.taxRate,
    grossEur: parts[i].net + parts[i].tax,
    netEur: parts[i].net,
    taxEur: parts[i].tax,
    grossDoc: b.netCents + b.taxCents,
  }));
}

function deductionSplit(d: DocInput["deductions"][number]): { netEur: number | null; taxEur: number | null } {
  if (d.netCents === undefined || d.taxCents === undefined || d.netCents + d.taxCents !== d.grossCents) return { netEur: null, taxEur: null };
  return { netEur: d.netCents, taxEur: d.taxCents };
}

/** Buchungsplan eines festgeschriebenen Belegs (Reihenfolge der Pruefungen ist Teil des Vertrags). */
export function planOutgoingDocument(doc: DocInput, ctx: PostingContext): OutgoingDocPlan {
  const key = docItemKey(doc.id);
  const month = berlinMonthKey(doc.issueDate);
  const manual = (reason: string, amountCents: number, currency: string): OutgoingManual => ({ kind: "MANUAL", key, month, reason, amountCents, currency });
  const hasDeductions = doc.deductions.length > 0;
  const grossSum = doc.breakdown.reduce((sum, b) => sum + b.netCents + b.taxCents, 0);

  if (doc.breakdownUnreadable) {
    return manual("Steueraufschlüsselung nicht lesbar, von Hand buchen", doc.grossTotalCents ?? grossSum, doc.currency);
  }
  if (doc.type === "CORRECTION") {
    return manual("Korrekturrechnung von Hand buchen", grossSum, doc.currency);
  }
  // Rundungsbetrag (BT-114): die Forderung weicht um hoechstens 1 Cent je Steuersatz vom Gesamtbetrag ab. Er steht
  // ohne Steuer auf seinem Konto. Alles andere (kein Konto, groesser, Fremdwaehrung, Abschlag, Abzuege) bleibt Handarbeit.
  const roundingCents = doc.roundingCents ?? 0;
  const roundingAccount = ctx.rounding ?? null;
  if (roundingCents !== 0) {
    const plain = (doc.type === "INVOICE" || (doc.type === "CREDIT_NOTE" && doc.correctsType !== "DOWNPAYMENT")) && doc.currency === "EUR" && !hasDeductions;
    if (!plain || roundingAccount === null || !roundingWithinLimit(roundingCents, doc.breakdown.length)) {
      return manual("Beleg mit Rundungsbetrag von Hand buchen", grossSum + roundingCents, doc.currency);
    }
  }
  if (doc.type === "CREDIT_NOTE" && doc.correctsType === "FINAL") {
    return manual("Storno/Gutschrift einer Schlussrechnung von Hand buchen", grossSum, doc.currency);
  }
  if (doc.currency !== "EUR" && hasDeductions) {
    return manual("Fremdwährungsbeleg mit Abzügen von Abschlagsrechnungen von Hand buchen", grossSum, doc.currency);
  }
  const groups = groupsInEur(doc);
  if (typeof groups === "string") {
    return manual(groups, grossSum, doc.currency);
  }
  const totalEur = groups.reduce((s, g) => s + g.grossEur, 0);
  // Summenabgleich: die gebuchten Gruppen muessen centgenau dem Belegbetrag entsprechen, sonst nie teilweise buchen.
  if (doc.currency !== "EUR" && doc.grossTotalCents != null) {
    const totalDoc = groups.reduce((s, g) => s + g.grossDoc, 0);
    if (totalDoc !== doc.grossTotalCents) {
      return manual(
        `Summe der Steuergruppen in ${doc.currency} (${formatAmountDe(totalDoc)}) weicht vom Belegbetrag (${formatAmountDe(doc.grossTotalCents)}) ab, von Hand buchen`,
        totalEur,
        "EUR",
      );
    }
  }
  const expectedEur =
    doc.currency === "EUR" ? (doc.grossTotalCents ?? null) : doc.netTotalEurCents !== null && doc.taxTotalEurCents !== null ? doc.netTotalEurCents + doc.taxTotalEurCents : null;
  if (expectedEur !== null && expectedEur !== totalEur) {
    return manual(`Summe der Steuergruppen (${formatAmountDe(totalEur)}) weicht vom Belegbetrag (${formatAmountDe(expectedEur)}) ab, von Hand buchen`, totalEur, "EUR");
  }
  const active = groups.filter((g) => g.grossEur !== 0);
  if (active.length === 0 && !hasDeductions) {
    return roundingCents === 0 ? { kind: "EMPTY", key, month } : manual("Beleg mit Rundungsbetrag von Hand buchen", roundingCents, doc.currency);
  }

  const revenueKind: RevenueKind = doc.type === "DOWNPAYMENT" || doc.correctsType === "DOWNPAYMENT" ? "DOWNPAYMENT" : "REVENUE";
  if (doc.taxScheme === "DIFFERENZ") {
    const unmapped = active.some((g) => !ctx.mapping.get(revenueKind, rateKey(doc.taxScheme, g.taxCategory, g.taxRate)));
    if (unmapped) return manual("Differenzbesteuerung: kein Konto zugeordnet, von Hand buchen", totalEur, "EUR");
  }

  const debtor = ctx.debtorOf(doc.customerId);
  const issues: PostingIssue[] = [];
  if (debtor === null) {
    issues.push({ code: "MISSING_DEBTOR", message: `Keine Debitorennummer für den Kunden von ${doc.number}`, documents: [doc.number] });
  }
  const planned: OutgoingGroup[] = [];
  for (const g of active) {
    const ossParts = ctx.oss ? (doc.oss?.parts(g.taxCategory, g.taxRate, g.netEur, g.taxEur) ?? null) : null;
    if (ctx.oss && ossParts !== null) {
      for (const p of ossParts) {
        const grossEur = p.netCents + p.taxCents;
        if (grossEur === 0) continue;
        const account = revenueKind === "DOWNPAYMENT" ? ctx.oss.downpayment : ctx.oss.revenue[p.kind];
        planned.push({ taxCategory: g.taxCategory, taxRate: g.taxRate, revenueKind, account, buKey: null, grossEur, netEur: p.netCents, taxEur: p.taxCents, grossDoc: grossEur, oss: p.kind });
      }
      continue;
    }
    const mk = rateKey(doc.taxScheme, g.taxCategory, g.taxRate);
    const row = ctx.mapping.get(revenueKind, mk);
    if (!row) {
      issues.push({ code: "MISSING_MAPPING", message: `Kein Konto für ${revenueKind} ${mk} (${doc.number})`, key: `${revenueKind} ${mk}`, documents: [doc.number] });
    } else {
      planned.push({ taxCategory: g.taxCategory, taxRate: g.taxRate, revenueKind, account: row.account, buKey: row.buKey, grossEur: g.grossEur, netEur: g.netEur, taxEur: g.taxEur, grossDoc: g.grossDoc });
    }
  }
  const deductions: OutgoingDeduction[] = [];
  for (const d of doc.deductions) {
    if (d.grossCents === 0) continue;
    const split = deductionSplit(d);
    const dpOss = ctx.oss && d.downpaymentInvoiceId !== undefined ? doc.oss?.deductions.get(d.downpaymentInvoiceId) : undefined;
    const dpParts = split.netEur !== null && split.taxEur !== null ? (dpOss?.parts(d.taxCategory, d.taxRate, split.netEur, split.taxEur) ?? null) : null;
    if (ctx.oss && dpParts !== null) {
      for (const p of dpParts) {
        deductions.push({
          taxCategory: d.taxCategory, taxRate: d.taxRate, account: ctx.oss.downpayment, buKey: null, grossEur: p.netCents + p.taxCents,
          netEur: p.netCents, taxEur: p.taxCents, downpaymentInvoiceId: d.downpaymentInvoiceId, oss: p.kind,
        });
      }
      continue;
    }
    const mk = rateKey(doc.taxScheme, d.taxCategory, d.taxRate);
    const row = ctx.mapping.get("DOWNPAYMENT", mk);
    if (!row) {
      issues.push({ code: "MISSING_MAPPING", message: `Kein Konto für DOWNPAYMENT ${mk} (${doc.number})`, key: `DOWNPAYMENT ${mk}`, documents: [doc.number] });
    } else {
      deductions.push({
        taxCategory: d.taxCategory,
        taxRate: d.taxRate,
        account: row.account,
        buKey: row.buKey,
        grossEur: d.grossCents,
        ...split,
        ...(d.downpaymentInvoiceId !== undefined ? { downpaymentInvoiceId: d.downpaymentInvoiceId } : {}),
      });
    }
  }
  if (issues.length > 0 || debtor === null) {
    return { kind: "ISSUES", key, issues, amountsEur: [...active.map((g) => g.grossEur), ...doc.deductions.map((d) => d.grossCents)] };
  }

  const label = docLabel(doc);
  const info: [string, string][] = [["Belegart", label], ["Belegnummer", doc.number]];
  if (doc.archiveSha256) info.push(["Archiv SHA-256", doc.archiveSha256]);

  let ig: { vatId: string | null; problem: string | null } | null = null;
  if (doc.taxScheme === "IG_LIEFERUNG" || doc.taxScheme === "IG_LEISTUNG") {
    const rawVat = (doc.buyerVatId ?? "").trim();
    if (rawVat === "") ig = { vatId: null, problem: null };
    else {
      const vat = normalizeVatId(rawVat);
      ig = { vatId: vat, problem: vatIdFormatProblem(vat) };
    }
  }

  const plan: OutgoingDocPlan = {
    kind: "BOOK",
    key,
    month,
    debtor,
    taxScheme: doc.taxScheme,
    label,
    bookingText: `${label} ${doc.number} ${doc.buyerName}`,
    info,
    ig,
    formulaName: startsWithFormula(doc.buyerName),
    totalEur,
    groups: planned,
    deductions,
  };
  if (roundingCents !== 0 && roundingAccount !== null) plan.rounding = { ...roundingAccount, cents: roundingCents };
  if (doc.correctsNumber) plan.belegfeld2 = doc.correctsNumber;
  return plan;
}

function sourceLabel(p: PaymentInput): string {
  switch ((p.provider ?? "").toUpperCase()) {
    case "BANK":
      return "Bank";
    case "MOLLIE":
      return "Mollie";
    case "STRIPE":
      return "Stripe";
    default:
      return p.method === "CASH" ? "Kasse" : "manuell";
  }
}

function paymentManual(p: PaymentInput, reason: string): OutgoingManual {
  return { kind: "MANUAL", key: paymentItemKey(p.id), month: berlinMonthKey(p.paidAt), reason, amountCents: p.amountCents, currency: p.invoiceCurrency };
}

/**
 * Buchungsplaene der Zahlungen: genau ein Plan je Eingabe, in Eingabereihenfolge. Skonto-Zahlungen werden in die
 * Basiszahlung gefaltet (SKIP FOLDED_SKONTO), Verrechnungen mit Gutschriften nicht gebucht (SKIP CREDIT_OFFSET:
 * die Gutschrift bucht bereits auf das Personenkonto).
 */
export function planOutgoingPayments(payments: readonly PaymentInput[], ctx: PostingContext): OutgoingPaymentPlan[] {
  const out: OutgoingPaymentPlan[] = [];
  const originalOf = (p: PaymentInput): PaymentInput => p.reversedOriginal ?? p;
  const isSkontoRow = (p: PaymentInput): boolean => originalOf(p).isSkonto;
  const orphanReversal = (p: PaymentInput): boolean => p.kind === "REVERSAL" && !p.reversedOriginal;
  const refund = (p: PaymentInput): boolean => p.kind === "PAYMENT" && p.amountCents < 0;
  const bases = payments.filter((p) => !orphanReversal(p) && !refund(p) && !isSkontoRow(p) && originalOf(p).method !== "CREDIT_NOTE" && p.invoiceCurrency === "EUR");
  // Skontozeile -> Basiszeile gleicher Art (Zahlung/Gegenbuchung), je Skontozeile hoechstens eine Basis.
  const skontoOf = new Map<string, PaymentInput>();
  const folded = new Set<string>();
  for (const base of bases) {
    const baseId = base.kind === "REVERSAL" ? base.reversesPaymentId : base.id;
    if (!baseId) continue;
    const sk = payments.find(
      (s) =>
        s.kind === base.kind &&
        !orphanReversal(s) &&
        !folded.has(s.id) &&
        isSkontoRow(s) &&
        originalOf(s).skontoForPaymentId === baseId &&
        s.invoiceCurrency === "EUR",
    );
    if (sk) {
      skontoOf.set(base.id, sk);
      folded.add(sk.id);
    }
  }

  for (const p of payments) {
    const key = paymentItemKey(p.id);
    if (orphanReversal(p)) {
      out.push(paymentManual(p, "Gegenbuchung ohne zugehörige Originalzahlung von Hand buchen"));
      continue;
    }
    const src = originalOf(p);
    if (src.method === "CREDIT_NOTE") {
      out.push({ kind: "SKIP", key, reason: "CREDIT_OFFSET" });
      continue;
    }
    if (folded.has(p.id)) {
      out.push({ kind: "SKIP", key, reason: "FOLDED_SKONTO" });
      continue;
    }
    if (p.invoiceCurrency !== "EUR") {
      out.push(paymentManual(p, "Zahlung in Fremdwährung: EUR-Betrag der Bank von Hand buchen"));
      continue;
    }
    const reversal = p.kind === "REVERSAL";
    if (refund(p)) {
      out.push(paymentManual(p, "Erstattung (negative Zahlung) von Hand buchen"));
      continue;
    }
    if (isSkontoRow(p)) {
      out.push(paymentManual(p, reversal ? "Skonto-Gegenbuchung ohne Basiszahlung von Hand buchen" : "Skonto ohne Basiszahlung von Hand buchen"));
      continue;
    }
    const coveredKeys: string[] = [key];
    const sk = skontoOf.get(p.id);
    if (sk) coveredKeys.push(paymentItemKey(sk.id));

    const cents = Math.abs(p.amountCents);
    const month = berlinMonthKey(p.paidAt);
    if (cents === 0) {
      out.push({ kind: "EMPTY", key, month });
      continue;
    }
    const debtor = ctx.debtorOf(p.customerId);
    const money = moneyAccount(src, ctx);
    if (isMoneyManual(money)) {
      out.push(paymentManual(p, money.manual));
      continue;
    }
    const issues: PostingIssue[] = [];
    if (debtor === null) issues.push({ code: "MISSING_DEBTOR", message: `Keine Debitorennummer für den Kunden von ${p.invoiceNumber}`, documents: [p.invoiceNumber] });
    if (isMoneyIssue(money)) issues.push(money);
    if (issues.length > 0 || debtor === null || isMoneyIssue(money)) {
      out.push({ kind: "ISSUES", key, issues });
      continue;
    }
    out.push({
      kind: "BOOK",
      key,
      month,
      paymentId: p.id,
      invoiceId: p.invoiceId,
      debtor,
      money: { account: money.account, buKey: money.buKey },
      cents,
      reversal,
      skonto: sk ? { paymentId: sk.id, cents: Math.abs(sk.amountCents) } : null,
      coveredKeys,
      ref: src.providerPaymentId ?? src.reference ?? "",
      source: sourceLabel(src),
    });
  }
  return out;
}
