/**
 * Fixtures des DATEV-Golden-Tests (fiktive Daten, kein Netz): Organisationen mit festen Belegnummern-Praefixen,
 * Kunden mit Kundennummer (stabile Debitorenvergabe), Belege und Zahlungen mit paarweise verschiedenen Zeitpunkten
 * (stabile Sortierung ohne Zufallsschluessel). Belegdaten liegen im Jahr 2097 (das Format erlaubt nur 20xx), die
 * Nummern tragen die Testkennung 2421.
 */
import { inflateRawSync } from "node:zlib";
import { dbInternal } from "@/lib/db";
import { createDraftInvoice } from "@/domain/invoice/create";
import { finalizeInvoice } from "@/domain/invoice/finalize";
import { ensureOrgMasterdata } from "@/domain/masterdata/ensure";
import { updateNumberRange } from "@/domain/numbering/ranges";
import { recordPayment } from "@/domain/invoice/payment";
import { reversePaymentWithinTx } from "@/domain/invoice/payment-reversal";
import type { CreateInvoiceInput } from "@/schemas";
import { createBusinessDocument } from "@/domain/document/create";
import { createDownpaymentInvoice } from "@/domain/invoice/downpayment";
import { createFinalInvoice } from "@/domain/invoice/final";
import { createPartialCreditNote } from "@/domain/invoice/credit";
import { cancelInvoice } from "@/domain/invoice/cancel";
import { upsertManualRate } from "@/domain/fx/store";
import { exchangeRateUpsertSchema } from "@/schemas/fx";
import { saveDatevMapping } from "@/domain/export/datev/mapping";
import { saveDatevSettings } from "@/domain/export/datev/settings";
import { mkCustomer, setupDatev } from "./datev-fixtures";

export interface GoldenOrg {
  orgId: string;
  label: string;
  /** Kunde "Kunde AG" (K-1), Standardkunde. */
  customerId: string;
  /** id -> stabile Bezeichnung (Belege `doc:`, Zahlungen `pay:`, Kunden `debtor:`), fuer die Protokoll-Normalisierung. */
  names: Map<string, string>;
}

/** Zeitpunkt Nr. `n` im Maerz 2097: je Aufruf verschieden (41 Minuten Abstand ab 2. Maerz, 08:00 UTC). */
export function at(n: number): Date {
  return new Date(Date.UTC(2097, 2, 2, 8, 0, 0) + n * 41 * 60_000);
}

/** Zeitpunkt im April 2097 (Storno-Gutschrift, Gegenbuchung). */
export function aprilAt(n: number): Date {
  return new Date(Date.UTC(2097, 3, 2, 8, 0, 0) + n * 41 * 60_000);
}

export async function mkGoldenOrg(label: string): Promise<GoldenOrg> {
  const org = await dbInternal.organization.create({
    data: { legalName: `Golden ${label} GmbH`, addressLine1: "Hauptstr. 1", postalCode: "21339", city: "Lüneburg", vatId: "DE123456789", taxNumber: "33/123/45678" },
    select: { id: true },
  });
  const customer = await dbInternal.customer.create({
    data: { orgId: org.id, name: "Kunde AG", customerNumber: "K-001", addressLine1: "Marktplatz 2", postalCode: "20095", city: "Hamburg", type: "BUSINESS" },
    select: { id: true },
  });
  await ensureOrgMasterdata(dbInternal, org.id);
  for (const type of ["INVOICE", "CREDIT_NOTE"] as const) {
    await updateNumberRange(org.id, type, { pattern: "{PREFIX}{YYYY}-{SEQ}", prefix: type === "INVOICE" ? `GD2421${label}-` : `GG2421${label}-`, seqPadding: 4, yearlyReset: true, nextValue: 1 }, "test", at(0));
  }
  const names = new Map<string, string>();
  names.set(customer.id, "debtor:Kunde AG");
  return { orgId: org.id, label, customerId: customer.id, names };
}

export async function mkGoldenCustomer(o: GoldenOrg, name: string, customerNumber: string, extra: Partial<{ vatId: string; countryCode: string; postalCode: string }> = {}): Promise<string> {
  const id = await mkCustomer({ orgId: o.orgId, customerId: o.customerId, prefix: "" }, name, customerNumber, extra);
  o.names.set(id, `debtor:${name}`);
  return id;
}

export interface GoldenLine {
  net: number;
  rate: number;
  category?: string;
}

export interface GoldenInvoiceOptions {
  /** Stabile Bezeichnung des Falls (Protokoll-Normalisierung, Fallliste). */
  name: string;
  customerId?: string;
  issue: Date;
  lines?: GoldenLine[];
  taxScheme?: string;
  currency?: string;
  skonto?: boolean;
  type?: string;
  notes?: string;
  /** Altbestand: USt-IdNr. des Kaeufers im Snapshot nachtraeglich entfernen (Festschreiben verlangt sie bei IG-Lieferungen). */
  clearBuyerVatId?: boolean;
  /** Festschreibezeitpunkt (Standard: `issue`); spaeter = nachtraeglich festgeschriebener Beleg mit altem Datum. */
  finalizeAt?: Date;
  /** Belegrabatt/-zuschlag und Positionsrabatt (Standard 0). */
  documentDiscountPermille?: number;
  documentChargeCents?: number;
  /** Je Position (gleiche Reihenfolge wie `lines`): Rabatt in Promille bzw. Cent. */
  lineDiscounts?: { permille?: number; cents?: number }[];
}

/** Festgeschriebene Rechnung mit beliebig vielen Positionen; `issue` ist Belegdatum und Festschreibezeitpunkt. */
export async function mkGoldenInvoice(o: GoldenOrg, opts: GoldenInvoiceOptions): Promise<{ id: string; number: string; grossCents: number }> {
  const lines = opts.lines ?? [{ net: 10000, rate: 19 }];
  const input = {
    customerId: opts.customerId ?? o.customerId, type: opts.type ?? "INVOICE", taxScheme: opts.taxScheme ?? "REGULAR", currency: opts.currency ?? "EUR",
    documentDiscountPermille: opts.documentDiscountPermille ?? 0, documentDiscountCents: 0, documentChargePermille: 0, documentChargeCents: opts.documentChargeCents ?? 0,
    ...(opts.skonto ? { skonto1Permille: 20, skonto1Days: 10 } : {}),
    issueDate: opts.issue, deliveryDate: opts.issue,
    ...(opts.notes ? { notes: opts.notes } : {}),
    lines: lines.map((l, i) => ({ description: "Beratung", quantityMilli: 1000, unit: "HUR", unitNetPriceCents: l.net, taxRate: l.rate, taxCategory: l.category ?? "S", discountPermille: opts.lineDiscounts?.[i]?.permille ?? 0, discountCents: opts.lineDiscounts?.[i]?.cents ?? 0 })),
  } as CreateInvoiceInput;
  const draft = await createDraftInvoice(o.orgId, input, { now: opts.issue });
  const fin = await finalizeInvoice(draft.id, { now: opts.finalizeAt ?? opts.issue });
  if (opts.clearBuyerVatId) {
    const row = await dbInternal.invoice.findUniqueOrThrow({ where: { id: fin.id }, select: { buyerSnapshotJson: true } });
    const snap = JSON.parse(row.buyerSnapshotJson ?? "{}") as Record<string, unknown>;
    snap.vatId = null;
    await dbInternal.invoice.update({ where: { id: fin.id }, data: { buyerSnapshotJson: JSON.stringify(snap) }, select: { id: true } });
  }
  o.names.set(fin.id, `doc:${opts.name}`);
  return { id: fin.id, number: fin.number ?? "", grossCents: fin.grossTotalCents };
}

export interface GoldenPayOptions {
  name: string;
  at: Date;
  amountCents: number;
  method?: string;
  provider?: string;
  /** Anbieterreferenz; ohne Angabe `ref-<name>` (nur bei Anbieter gesetzt). */
  ref?: string;
  applySkonto?: boolean;
}

/** Zahlung ueber den Domain-Service; liefert die Zahlungs-ID (und die der Skontozahlung). */
export async function goldenPay(o: GoldenOrg, invoiceId: string, p: GoldenPayOptions): Promise<{ id: string; skontoId: string | null }> {
  const r = await recordPayment(
    invoiceId,
    { amountCents: p.amountCents, paidAt: p.at, method: p.method ?? "TRANSFER", isSkonto: false, applySkonto: p.applySkonto === true },
    { orgId: o.orgId, now: p.at, ...(p.provider ? { provider: p.provider, providerPaymentId: p.ref ?? `ref-${o.label}-${p.name}` } : {}) },
  );
  o.names.set(r.recorded.id, `pay:${p.name}`);
  if (r.skontoPayment) o.names.set(r.skontoPayment.id, `pay:${p.name}/skonto`);
  return { id: r.recorded.id, skontoId: r.skontoPayment?.id ?? null };
}

/** Gegenbuchung ueber den Domain-Service (`reversedAt` = Zahlungsdatum der Gegenbuchung). */
export async function goldenReverse(o: GoldenOrg, paymentId: string, name: string, at: Date): Promise<void> {
  const r = await dbInternal.$transaction((tx) =>
    reversePaymentWithinTx(tx, paymentId, { reason: "Fehlbuchung" }, { actor: "tester", orgId: o.orgId, now: at, createdBy: "user", reversedAt: at }),
  );
  o.names.set(r.reversal.id, `pay:${name}`);
  if (r.skontoReversal) o.names.set(r.skontoReversal.id, `pay:${name}/skonto`);
}

/**
 * Zahlungszeilen, die der Domain-Service nie erzeugt (Gegenbuchung ohne Original, negative Zahlung), direkt angelegt:
 * sie bilden Altbestand ab und pruefen nur die Lesesicht des Exports.
 */
export async function goldenRawPayment(
  o: GoldenOrg,
  invoiceId: string,
  p: { name: string; at: Date; amountCents: number; kind: "PAYMENT" | "REVERSAL"; method?: string; provider?: string; providerPaymentId?: string },
): Promise<string> {
  const row = await dbInternal.payment.create({
    data: {
      invoiceId, amountCents: p.amountCents, paidAt: p.at, method: p.method ?? "TRANSFER", kind: p.kind, createdBy: "user",
      ...(p.provider ? { provider: p.provider, providerPaymentId: p.providerPaymentId ?? p.name } : {}),
      ...(p.kind === "REVERSAL" ? { reason: "Altbestand" } : {}),
    },
    select: { id: true },
  });
  o.names.set(row.id, `pay:${p.name}`);
  return row.id;
}

// ---------------------------------------------------------------------------------------------------------------
// Szenarien
// ---------------------------------------------------------------------------------------------------------------

const IG_NOTE = "Steuerfreie innergemeinschaftliche Lieferung (§ 4 Nr. 1 Buchst. b i. V. m. § 6a UStG)";
const KU_NOTE = "Kleinunternehmer gemäß § 19 UStG, kein Ausweis von Umsatzsteuer";
const DIFF_NOTE = "Gebrauchtgegenstaende / Sonderregelung nach § 25a UStG";

/** Reihenfolge der Ereigniszeitpunkte: jede Stelle zieht den naechsten (`next()`), nie zwei gleiche. */
function clock(): { next: () => Date; nextApril: () => Date } {
  let n = 1;
  let a = 1;
  return { next: () => at(n++), nextApril: () => aprilAt(a++) };
}

async function mkQuote(o: GoldenOrg, customerId: string, currency: string, netCents: number, now: Date): Promise<string> {
  const q = await createBusinessDocument(
    o.orgId,
    {
      kind: "ANGEBOT", customerId, taxScheme: "REGULAR", currency,
      lines: [{ lineType: "ITEM", description: "Beratung", quantityMilli: 1000, unit: "C62", unitNetPriceCents: netCents, taxRate: 19, taxCategory: "S", discountPermille: 0, discountCents: 0 }],
    },
    { now },
  );
  return q.id;
}

/** Abschlag (30 %) + Schlussrechnung ueber ein Angebot; liefert beide Belege. */
async function downpaymentAndFinal(o: GoldenOrg, name: string, customerId: string, currency: string, netCents: number, t: { next: () => Date }) {
  const quoteId = await mkQuote(o, customerId, currency, netCents, t.next());
  const dpAt = t.next();
  const dpDraft = await createDownpaymentInvoice(o.orgId, { sourceType: "QUOTE", sourceId: quoteId, mode: "PERCENT", permille: 300 }, { now: dpAt });
  const dp = await finalizeInvoice(dpDraft.id, { now: dpAt });
  o.names.set(dp.id, `doc:${name}-abschlag`);
  const finAt = t.next();
  const finDraft = await createFinalInvoice(o.orgId, { sourceType: "QUOTE", sourceId: quoteId }, { now: finAt });
  const fin = await finalizeInvoice(finDraft.id, { now: finAt });
  o.names.set(fin.id, `doc:${name}-schluss`);
  return { dp, fin };
}

/** Hauptorganisation: alle exportierbaren und MANUAL-Faelle, Zahlungen mit Bank, Online-Anbieter und Kasse. */
export async function buildMainGoldenOrg(): Promise<GoldenOrg> {
  const o = await mkGoldenOrg("A");
  const t = clock();
  await setupDatev(o.orgId);
  await saveDatevSettings(o.orgId, { exportDebtors: true }, "test");
  await upsertManualRate(exchangeRateUpsertSchema.parse({ source: "MONTHLY", currency: "USD", rateDate: "2097-03-01", rate: "1,2" }), "test", o.orgId);

  const cMix = await mkGoldenCustomer(o, "Mix GmbH", "K-002");
  const cFr = await mkGoldenCustomer(o, "Societe Francaise SARL", "K-003", { vatId: "FR12345678901", countryCode: "FR" });
  const cNoVat = await mkGoldenCustomer(o, "Ohne USt-Id Kunde", "K-004", { vatId: "FR98765432109", countryCode: "FR" });
  const cLong = await mkGoldenCustomer(o, "Lange USt-Id Kunde", "K-005", { vatId: "FR12345678901234567", countryCode: "FR" });
  const cKu = await mkGoldenCustomer(o, "Klein Kunde", "K-006");
  const cFormula = await mkGoldenCustomer(o, "=SUMME(A1) Formel GmbH", "K-007");
  const cSkonto = await mkGoldenCustomer(o, "Skonto Kunde", "K-008");
  const cUsd = await mkGoldenCustomer(o, "Dollar Kunde", "K-009");
  const cDiff = await mkGoldenCustomer(o, "Differenz Kunde", "K-010");
  const cPay = await mkGoldenCustomer(o, "Zahl Kunde", "K-011");

  // Belege
  const inv19 = await mkGoldenInvoice(o, { name: "rechnung-19", issue: t.next(), lines: [{ net: 10000, rate: 19 }] });
  const invMix = await mkGoldenInvoice(o, { name: "rechnung-19-7", customerId: cMix, issue: t.next(), lines: [{ net: 20000, rate: 19 }, { net: 5000, rate: 7 }] });
  const invStorno = await mkGoldenInvoice(o, { name: "rechnung-storno", customerId: cMix, issue: t.next(), lines: [{ net: 3000, rate: 19 }] });
  const stornoAt = t.nextApril();
  const storno = await cancelInvoice(invStorno.id, { orgId: o.orgId, now: stornoAt, actor: "tester" });
  o.names.set(storno.creditNote.id, "doc:storno");
  const invPart = await mkGoldenInvoice(o, { name: "rechnung-teilgutschrift", customerId: cPay, issue: t.next(), lines: [{ net: 10000, rate: 19 }] });
  const partAt = t.next();
  const part = await createPartialCreditNote(invPart.id, { lines: [{ description: "Teilrueckgabe", quantityMilli: 1000, unitNetPriceCents: 4000, taxRate: 19, taxCategory: "S" }] }, { orgId: o.orgId, now: partAt });
  o.names.set(part.creditNote.id, "doc:teilgutschrift");
  await downpaymentAndFinal(o, "eur", cMix, "EUR", 100000, t);
  const usd = await mkGoldenInvoice(o, { name: "usd", customerId: cUsd, issue: t.next(), currency: "USD", lines: [{ net: 12000, rate: 19 }] });
  await downpaymentAndFinal(o, "usd", cUsd, "USD", 50000, t);
  await mkGoldenInvoice(o, { name: "korrektur", issue: t.next(), type: "CORRECTION", lines: [{ net: 1000, rate: 19 }] });
  await mkGoldenInvoice(o, { name: "ig-mit-ustid", customerId: cFr, issue: t.next(), taxScheme: "IG_LIEFERUNG", lines: [{ net: 10000, rate: 0, category: "K" }], notes: IG_NOTE });
  await mkGoldenInvoice(o, { name: "ig-ohne-ustid", customerId: cNoVat, issue: t.next(), clearBuyerVatId: true, taxScheme: "IG_LIEFERUNG", lines: [{ net: 10000, rate: 0, category: "K" }], notes: IG_NOTE });
  await mkGoldenInvoice(o, { name: "ig-ustid-zu-lang", customerId: cLong, issue: t.next(), taxScheme: "IG_LIEFERUNG", lines: [{ net: 10000, rate: 0, category: "K" }], notes: IG_NOTE });
  // Der Kunde mit der zu langen USt-IdNr. braucht eine weitere buchbare Rechnung: eine Debitorennummer bekommen nur Kunden mit gebuchtem Beleg.
  await mkGoldenInvoice(o, { name: "ig-kunde-weitere-rechnung", customerId: cLong, issue: t.next(), lines: [{ net: 2200, rate: 19 }] });
  const ku = await mkGoldenInvoice(o, { name: "kleinunternehmer", customerId: cKu, issue: t.next(), taxScheme: "KLEINUNTERNEHMER", lines: [{ net: 8000, rate: 0, category: "E" }], notes: KU_NOTE });
  await mkGoldenInvoice(o, { name: "differenz", customerId: cDiff, issue: t.next(), taxScheme: "DIFFERENZ", lines: [{ net: 9000, rate: 0, category: "E" }], notes: DIFF_NOTE });
  await mkGoldenInvoice(o, { name: "formelzeichen", customerId: cFormula, issue: t.next(), lines: [{ net: 4000, rate: 19 }] });
  await mkGoldenInvoice(o, { name: "leer", issue: t.next(), lines: [{ net: 0, rate: 19 }] });
  const skontoBig = await mkGoldenInvoice(o, { name: "skonto-gross", customerId: cSkonto, issue: t.next(), skonto: true, lines: [{ net: 10000, rate: 19 }] });
  const skontoSmall = await mkGoldenInvoice(o, { name: "skonto-klein", customerId: cSkonto, issue: t.next(), skonto: true, lines: [{ net: 2000, rate: 19 }] });
  const skontoRev = await mkGoldenInvoice(o, { name: "skonto-gegenbuchung", customerId: cSkonto, issue: t.next(), skonto: true, lines: [{ net: 10000, rate: 19 }] });
  const invBank = await mkGoldenInvoice(o, { name: "zahlung-bank", customerId: cPay, issue: t.next(), lines: [{ net: 6000, rate: 19 }] });
  const invMollie = await mkGoldenInvoice(o, { name: "zahlung-mollie", customerId: cPay, issue: t.next(), lines: [{ net: 7000, rate: 19 }] });
  const invCash = await mkGoldenInvoice(o, { name: "zahlung-bar", customerId: cPay, issue: t.next(), lines: [{ net: 2500, rate: 19 }] });
  const invRev = await mkGoldenInvoice(o, { name: "zahlung-gegenbuchung", customerId: cPay, issue: t.next(), lines: [{ net: 5500, rate: 19 }] });
  const invOrphan = await mkGoldenInvoice(o, { name: "zahlung-ohne-original", customerId: cPay, issue: t.next(), lines: [{ net: 3300, rate: 19 }] });
  const invNeg = await mkGoldenInvoice(o, { name: "zahlung-negativ", customerId: cPay, issue: t.next(), lines: [{ net: 4400, rate: 19 }] });
  const invFormulaRef = await mkGoldenInvoice(o, { name: "zahlung-formelreferenz", customerId: cPay, issue: t.next(), lines: [{ net: 1500, rate: 19 }] });

  // Zahlungen
  await goldenPay(o, inv19.id, { name: "bank", at: t.next(), amountCents: inv19.grossCents, provider: "BANK" });
  await goldenPay(o, invMix.id, { name: "mollie-teil", at: t.next(), amountCents: 10000, provider: "MOLLIE" });
  await goldenPay(o, invBank.id, { name: "bank-voll", at: t.next(), amountCents: invBank.grossCents, provider: "BANK" });
  await goldenPay(o, invMollie.id, { name: "mollie-voll", at: t.next(), amountCents: invMollie.grossCents, provider: "MOLLIE" });
  await goldenPay(o, invCash.id, { name: "bar", at: t.next(), amountCents: invCash.grossCents, method: "CASH" });
  await goldenPay(o, ku.id, { name: "ku-bank", at: t.next(), amountCents: ku.grossCents, provider: "BANK" });
  await goldenPay(o, skontoBig.id, { name: "skonto-gross", at: t.next(), amountCents: Math.round(skontoBig.grossCents * 0.98), provider: "BANK", applySkonto: true });
  await goldenPay(o, skontoSmall.id, { name: "skonto-klein", at: t.next(), amountCents: Math.round(skontoSmall.grossCents * 0.98), provider: "BANK", applySkonto: true });
  const srPay = await goldenPay(o, skontoRev.id, { name: "skonto-gegenbuchung", at: t.next(), amountCents: Math.round(skontoRev.grossCents * 0.98), provider: "BANK", applySkonto: true });
  await goldenReverse(o, srPay.id, "skonto-gegenbuchung-umkehr", t.nextApril());
  const revPay = await goldenPay(o, invRev.id, { name: "gegenbuchung-original", at: t.next(), amountCents: invRev.grossCents, provider: "BANK" });
  await goldenReverse(o, revPay.id, "gegenbuchung", t.nextApril());
  await goldenRawPayment(o, invOrphan.id, { name: "gegenbuchung-ohne-original", at: t.next(), amountCents: -1000, kind: "REVERSAL" });
  await goldenRawPayment(o, invNeg.id, { name: "negative-zahlung", at: t.next(), amountCents: -2000, kind: "PAYMENT", provider: "BANK" });
  await goldenPay(o, invFormulaRef.id, { name: "formelreferenz", at: t.next(), amountCents: invFormulaRef.grossCents, provider: "BANK", ref: "=1+1" });
  await goldenPay(o, usd.id, { name: "fremdwaehrung", at: t.next(), amountCents: usd.grossCents, provider: "BANK" });
  // Verrechnung mit der Teilgutschrift entsteht beim Anlegen der Teilgutschrift (Zahlung CREDIT_NOTE).
  return o;
}

/** Zweiter Anbieter ohne Transitkonto, fehlende Erloeskonto-Zuordnung: Fehler (Issues), nie Dateien. */
export async function buildIssueGoldenOrg(): Promise<GoldenOrg> {
  const o = await mkGoldenOrg("B");
  const t = clock();
  await setupDatev(o.orgId);
  const rows = await dbInternal.datevAccountMapping.findMany({ where: { orgId: o.orgId }, select: { kind: true, key: true, account: true, buKey: true } });
  await saveDatevMapping(o.orgId, rows.filter((r) => !(r.kind === "MONEY" && r.key === "PROVIDER:STRIPE") && !(r.kind === "REVENUE" && r.key === "REGULAR|S|7")), "test");
  const a = await mkGoldenInvoice(o, { name: "rechnung-19", issue: t.next(), lines: [{ net: 10000, rate: 19 }] });
  // Nur ein nicht uebernehmbarer Beleg beim Kunden: heute ohne Debitorennummer, daher MISSING_DEBTOR (festgehalten).
  const cLong = await mkGoldenCustomer(o, "Lange USt-Id Kunde", "K-005", { vatId: "FR12345678901234567", countryCode: "FR" });
  await mkGoldenInvoice(o, { name: "ig-ustid-zu-lang", customerId: cLong, issue: t.next(), taxScheme: "IG_LIEFERUNG", lines: [{ net: 10000, rate: 0, category: "K" }], notes: IG_NOTE });
  await mkGoldenInvoice(o, { name: "rechnung-7-ohne-konto", issue: t.next(), lines: [{ net: 5000, rate: 7 }] });
  const b = await mkGoldenInvoice(o, { name: "rechnung-stripe", issue: t.next(), lines: [{ net: 7000, rate: 19 }] });
  await goldenPay(o, a.id, { name: "mollie", at: t.next(), amountCents: a.grossCents, provider: "MOLLIE" });
  await goldenPay(o, b.id, { name: "stripe-ohne-transit", at: t.next(), amountCents: b.grossCents, provider: "STRIPE" });
  return o;
}

/** Barzahlung ohne Kassenkonto: MANUAL, nie auf die Bank gebucht. */
export async function buildCashGoldenOrg(): Promise<GoldenOrg> {
  const o = await mkGoldenOrg("C");
  const t = clock();
  await setupDatev(o.orgId);
  await saveDatevSettings(o.orgId, { cashAccount: null }, "test");
  const a = await mkGoldenInvoice(o, { name: "rechnung-bar", issue: t.next(), lines: [{ net: 10000, rate: 19 }] });
  const b = await mkGoldenInvoice(o, { name: "rechnung-bank", issue: t.next(), lines: [{ net: 2000, rate: 19 }] });
  await goldenPay(o, a.id, { name: "bar-ohne-kasse", at: t.next(), amountCents: a.grossCents, method: "CASH" });
  await goldenPay(o, b.id, { name: "bank", at: t.next(), amountCents: b.grossCents, provider: "BANK" });
  return o;
}

/** Altbestand nachbilden: Felder eines festgeschriebenen Belegs direkt aendern (nur im Test, am Domain-Guard vorbei). */
async function patchInvoice(id: string, data: { taxBreakdownJson?: string; grossTotalCents?: number; fxRateMicros?: number | null }): Promise<void> {
  await dbInternal.invoice.update({ where: { id }, data, select: { id: true } });
}

/** Rabatt-/Summen-/Altbestandspfade und Storno einer Schlussrechnung (alles MANUAL oder gerabattet gebucht). */
export async function buildSpecialGoldenOrg(): Promise<GoldenOrg> {
  const o = await mkGoldenOrg("D");
  const t = clock();
  await setupDatev(o.orgId);
  await upsertManualRate(exchangeRateUpsertSchema.parse({ source: "MONTHLY", currency: "USD", rateDate: "2097-03-01", rate: "1,2" }), "test", o.orgId);
  const cMix = await mkGoldenCustomer(o, "Mix GmbH", "K-002");

  await mkGoldenInvoice(o, { name: "rechnung-19", issue: t.next(), lines: [{ net: 10000, rate: 19 }] });
  await mkGoldenInvoice(o, { name: "beleg-rabatt", customerId: cMix, issue: t.next(), documentDiscountPermille: 100, lines: [{ net: 20000, rate: 19 }, { net: 5000, rate: 7 }] });
  await mkGoldenInvoice(o, { name: "beleg-zuschlag", issue: t.next(), documentChargeCents: 500, lines: [{ net: 20000, rate: 19 }, { net: 5000, rate: 7 }] });
  await mkGoldenInvoice(o, { name: "positionsrabatt", issue: t.next(), lines: [{ net: 20000, rate: 19 }, { net: 5000, rate: 7 }], lineDiscounts: [{ permille: 150 }, { cents: 333 }] });

  const unreadable = await mkGoldenInvoice(o, { name: "steuerschluessel-unleserlich", issue: t.next(), lines: [{ net: 1000, rate: 19 }] });
  await patchInvoice(unreadable.id, { taxBreakdownJson: "kein-json" });
  const eurSum = await mkGoldenInvoice(o, { name: "summe-eur-abweichung", issue: t.next(), lines: [{ net: 2000, rate: 19 }] });
  await patchInvoice(eurSum.id, { grossTotalCents: eurSum.grossCents + 1 });
  const usdSum = await mkGoldenInvoice(o, { name: "summe-fremdwaehrung-abweichung", issue: t.next(), currency: "USD", lines: [{ net: 3000, rate: 19 }] });
  await patchInvoice(usdSum.id, { grossTotalCents: usdSum.grossCents + 1 });
  const usdNoFx = await mkGoldenInvoice(o, { name: "fremdwaehrung-ohne-eur-werte", issue: t.next(), currency: "USD", lines: [{ net: 4000, rate: 19 }] });
  await patchInvoice(usdNoFx.id, { fxRateMicros: null });

  const { fin } = await downpaymentAndFinal(o, "eur", cMix, "EUR", 100000, t);
  const stornoAt = t.nextApril();
  const storno = await cancelInvoice(fin.id, { orgId: o.orgId, now: stornoAt, actor: "tester" });
  o.names.set(storno.creditNote.id, "doc:schluss-storno");
  return o;
}

/**
 * Folgelaeufe: Erstlauf ohne Zahlungsexport, spaeter festgeschriebener Beleg, Zahlungsexport danach eingeschaltet.
 * Die Laeufe selbst fuehrt der Test aus (persistierter Erstlauf, Zeitstempel fest gesetzt).
 */
export async function buildFollowUpGoldenOrg(): Promise<{ o: GoldenOrg; addLate: () => Promise<void>; addApril: () => Promise<void> }> {
  const o = await mkGoldenOrg("E");
  const t = clock();
  await setupDatev(o.orgId, { exportPayments: false });
  const e1 = await mkGoldenInvoice(o, { name: "rechnung-1", issue: t.next(), lines: [{ net: 10000, rate: 19 }] });
  await mkGoldenInvoice(o, { name: "rechnung-2", issue: t.next(), lines: [{ net: 4000, rate: 19 }] });
  await goldenPay(o, e1.id, { name: "zahlung-maerz", at: t.next(), amountCents: e1.grossCents, provider: "BANK" });
  const addLate = async (): Promise<void> => {
    await mkGoldenInvoice(o, { name: "rechnung-spaet", issue: t.next(), finalizeAt: new Date("2097-04-20T10:00:00.000Z"), lines: [{ net: 2500, rate: 19 }] });
  };
  const addApril = async (): Promise<void> => {
    const a = await mkGoldenInvoice(o, { name: "rechnung-april", issue: aprilAt(30), lines: [{ net: 6000, rate: 19 }] });
    await goldenPay(o, a.id, { name: "zahlung-april", at: aprilAt(31), amountCents: a.grossCents, provider: "BANK" });
  };
  return { o, addLate, addApril };
}

/** Liest einen Eintrag aus einem ZIP (Zentralverzeichnis, Deflate/Stored) ohne externes Werkzeug. */
export function readZipEntry(zip: Buffer, name: string): Buffer {
  let eocd = -1;
  for (let i = zip.length - 22; i >= 0; i--) {
    if (zip.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error("ZIP: Endkennung fehlt");
  const count = zip.readUInt16LE(eocd + 10);
  let p = zip.readUInt32LE(eocd + 16);
  for (let n = 0; n < count; n++) {
    if (zip.readUInt32LE(p) !== 0x02014b50) throw new Error("ZIP: Zentralverzeichnis defekt");
    const method = zip.readUInt16LE(p + 10);
    const compressed = zip.readUInt32LE(p + 20);
    const nameLen = zip.readUInt16LE(p + 28);
    const extraLen = zip.readUInt16LE(p + 30);
    const commentLen = zip.readUInt16LE(p + 32);
    const local = zip.readUInt32LE(p + 42);
    const entryName = zip.subarray(p + 46, p + 46 + nameLen).toString("utf8");
    if (entryName === name) {
      const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
      const data = zip.subarray(start, start + compressed);
      return method === 0 ? Buffer.from(data) : inflateRawSync(data);
    }
    p += 46 + nameLen + extraLen + commentLen;
  }
  throw new Error(`ZIP: Eintrag ${name} fehlt`);
}
