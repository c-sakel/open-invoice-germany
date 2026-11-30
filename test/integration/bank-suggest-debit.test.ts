/**
 * Belegvorschläge für Bankumsätze (Eingangsseite, nur lesend): Nummer + Lieferanten-IBAN vor reinem Betrag, IBAN aus der
 * Zuordnungshistorie desselben Lieferanten, ungebuchte Belege als INCOMING_PAID, Gutschriften nur für CRDT, nie Belege oder
 * Umsätze einer fremden Firma, Buchhaltung aus -> keine Vorschläge. Testjahr 2463.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { dbInternal } from "@/lib/db";
import { assignBankTransaction } from "@/domain/accounting/bank/assign";
import { suggestDebitMatches } from "@/domain/accounting/bank/suggest-debit";
import { saveIncomingAllocation } from "@/domain/accounting/incoming/allocation";
import { bookIncomingInvoice } from "@/domain/accounting/incoming/book";
import type { AllocationLineInput } from "@/schemas/accounting-incoming";
import { mkIncoming, mkSupplier } from "../helpers/accounting-incoming";
import { TEST_IBANS, mkAccountingTx, mkBankAccountingOrg, type BankAccountingOrg } from "../helpers/bank-accounting";

const YEAR = 2463;
const NOW = new Date("2463-06-01T08:00:00.000Z");
const LINES: AllocationLineInput[] = [{ categoryKey: "BUEROBEDARF", netCents: 5000, taxCode: "VST19" }];
const GROSS = 5950;
const SUPPLIER_IBAN = TEST_IBANS.C;
const HISTORY_IBAN = TEST_IBANS.D;

let s: BankAccountingOrg;
let other: BankAccountingOrg;

interface DocOptions {
  orgId?: string;
  number: string;
  supplierName?: string;
  supplierContactId?: string | null;
  iban?: string;
  docType?: "INVOICE" | "CREDIT_NOTE";
  book?: boolean;
  lines?: AllocationLineInput[];
  gross?: number;
  issueDate?: Date;
}

/** Beleg mit eigener Nummer und Lieferant, optional Zahlungsdaten mit IBAN, kontiert und (Standard) offen gebucht. */
async function doc(opt: DocOptions): Promise<string> {
  const orgId = opt.orgId ?? s.orgId;
  const id = await mkIncoming(orgId, {
    issueDate: opt.issueDate ?? new Date(Date.UTC(YEAR, 2, 10, 10)),
    grossCents: opt.gross ?? GROSS,
    number: opt.number,
    supplierName: opt.supplierName ?? "Papierhaus Nordlicht KG",
    supplierContactId: opt.supplierContactId ?? null,
    docType: opt.docType ?? "INVOICE",
  });
  if (opt.iban !== undefined) {
    const paymentJson = JSON.stringify({ means: [{ code: "58", iban: opt.iban, bic: null, accountName: null, cardLast4: null, mandateRef: null }], terms: null, dueDate: null, remittance: null });
    await dbInternal.incomingInvoice.update({ where: { id }, data: { paymentJson }, select: { id: true } });
  }
  await saveIncomingAllocation(orgId, id, { lines: opt.lines ?? LINES }, "tester", { now: NOW });
  if (opt.book !== false) await bookIncomingInvoice(orgId, id, { mode: "OPEN" }, "tester", { now: NOW });
  return id;
}

const tx = (amountCents: number, extra: { day?: string; direction?: "DBIT" | "CRDT"; counterpartyIban?: string; remittance?: string; orgId?: BankAccountingOrg; status?: string } = {}) =>
  mkAccountingTx(extra.orgId ?? s, {
    amountCents,
    day: extra.day ?? "2463-03-20",
    direction: extra.direction ?? "DBIT",
    counterpartyIban: extra.counterpartyIban ?? "GB82WEST12345698765432",
    remittance: extra.remittance ?? "Zahlung",
    ...(extra.status !== undefined ? { status: extra.status } : {}),
  });

const previousSecret = process.env.AUTH_SECRET;
afterAll(() => {
  if (previousSecret === undefined) delete process.env.AUTH_SECRET;
  else process.env.AUTH_SECRET = previousSecret;
});

beforeAll(async () => {
  // HMAC der IBANs braucht einen Schlüssel (sonst entfällt der IBAN-Abgleich).
  process.env.AUTH_SECRET = process.env.AUTH_SECRET ?? "test-secret-fuer-belastungsvorschlaege-0123";
  s = await mkBankAccountingOrg({ year: YEAR, name: "Vorschlag Belastung" });
  other = await mkBankAccountingOrg({ year: YEAR, name: "Vorschlag Fremd" });
}, 120_000);

describe("suggestDebitMatches", () => {
  it("Belegnummer + Lieferanten-IBAN vor reinem Betrag; fremde Firma nie", async () => {
    const plain = await doc({ number: "ER-2463-0078" });
    const best = await doc({ number: "ER-2463-0077", iban: SUPPLIER_IBAN });
    const foreign = await doc({ orgId: other.orgId, number: "ER-2463-0077", iban: SUPPLIER_IBAN });
    const txId = await tx(GROSS, { counterpartyIban: SUPPLIER_IBAN, remittance: "Rechnung ER-2463-0077 vom 10.03." });
    const foreignTx = await tx(GROSS, { orgId: other, counterpartyIban: SUPPLIER_IBAN, remittance: "Rechnung ER-2463-0077" });

    const map = await suggestDebitMatches(s.orgId, [txId, foreignTx]);
    expect([...map.keys()]).toEqual([txId]);
    const list = map.get(txId)!;
    expect(list[0]).toMatchObject({ incomingInvoiceId: best, target: "INCOMING_PAYMENT", paymentCents: GROSS, skontoCents: 0, number: "ER-2463-0077", openCents: GROSS });
    expect(list[0]!.reasons.slice(0, 3)).toEqual(["NUMBER", "IBAN", "AMOUNT"]);
    expect(list[1]).toMatchObject({ incomingInvoiceId: plain, reasons: ["AMOUNT"] });
    expect(list.map((x) => x.incomingInvoiceId)).not.toContain(foreign);
    // Die fremde Firma sieht nur ihren eigenen Beleg
    const theirs = (await suggestDebitMatches(other.orgId, [foreignTx, txId])).get(foreignTx)!;
    expect(theirs.map((x) => x.incomingInvoiceId)).toEqual([foreign]);
    expect((await suggestDebitMatches(other.orgId, [txId])).size).toBe(0);
  });

  it("IBAN aus der Zuordnungshistorie desselben Lieferanten", async () => {
    const supplier = await mkSupplier(s.orgId, "Druckerei Westwind GmbH");
    const first = await doc({ number: "ER-2463-0101", supplierName: "Druckerei Westwind GmbH", supplierContactId: supplier, lines: [{ categoryKey: "BUEROBEDARF", netCents: 1000, taxCode: "VST19" }], gross: 1190 });
    const paid = await tx(1190, { counterpartyIban: HISTORY_IBAN, day: "2463-03-15" });
    await assignBankTransaction(s.orgId, paid, { expectedAllocatedCents: 0, idempotencyKey: `k-${randomUUID()}`, assignments: [{ target: "INCOMING_PAYMENT", incomingInvoiceId: first, amountCents: 1190 }] }, "tester", { now: NOW, createdBy: "user" });

    const second = await doc({ number: "ER-2463-0102", supplierName: "Druckerei Westwind GmbH", supplierContactId: supplier, lines: [{ categoryKey: "BUEROBEDARF", netCents: 2000, taxCode: "VST19" }], gross: 2380 });
    const txId = await tx(2380, { counterpartyIban: HISTORY_IBAN });
    const list = (await suggestDebitMatches(s.orgId, [txId])).get(txId)!;
    expect(list[0]).toMatchObject({ incomingInvoiceId: second });
    expect(list[0]!.reasons).toEqual(expect.arrayContaining(["IBAN", "AMOUNT"]));
    // Bezahlter erster Beleg ist kein Kandidat mehr
    expect(list.map((x) => x.incomingInvoiceId)).not.toContain(first);
  });

  it("ungebuchter Beleg als INCOMING_PAID; Teilbetrag ohne Betragsgleichheit höchstens offen; Gutschrift nur für CRDT", async () => {
    const unbooked = await doc({ number: "ER-2463-0201", book: false, lines: [{ categoryKey: "BUEROBEDARF", netCents: 3000, taxCode: "VST19" }], gross: 3570 });
    const t1 = await tx(3570, { remittance: "ER-2463-0201" });
    expect((await suggestDebitMatches(s.orgId, [t1])).get(t1)![0]).toMatchObject({ incomingInvoiceId: unbooked, target: "INCOMING_PAID", paymentCents: 3570, skontoCents: 0 });

    const big = await tx(9999, { remittance: "Sammelzahlung ER-2463-0201" });
    const s2 = (await suggestDebitMatches(s.orgId, [big])).get(big)!.find((x) => x.incomingInvoiceId === unbooked);
    expect(s2).toMatchObject({ paymentCents: 3570, reasons: expect.arrayContaining(["NUMBER"]) });

    const credit = await doc({ number: "GS-2463-0301", docType: "CREDIT_NOTE", lines: [{ categoryKey: "BUEROBEDARF", netCents: 4000, taxCode: "VST19" }], gross: 4760 });
    const debit = await tx(4760, { remittance: "GS-2463-0301" });
    expect((await suggestDebitMatches(s.orgId, [debit])).get(debit)!.map((x) => x.incomingInvoiceId)).not.toContain(credit);
    const refund = await tx(4760, { direction: "CRDT", remittance: "Erstattung GS-2463-0301" });
    expect((await suggestDebitMatches(s.orgId, [refund])).get(refund)![0]).toMatchObject({ incomingInvoiceId: credit, target: "INCOMING_PAYMENT" });
  });

  it("nur bestätigbar: INCOMING_PAID nicht mit Teilbetrag, mit größerem Rest auf das Brutto begrenzt", async () => {
    const unbooked = await doc({ number: "ER-2463-0501", book: false, lines: [{ categoryKey: "BUEROBEDARF", netCents: 2500, taxCode: "VST19" }], gross: 2975 });
    const partial = await tx(2000, { remittance: "Anzahlung ER-2463-0501" });
    expect((await suggestDebitMatches(s.orgId, [partial])).get(partial)!.map((x) => x.incomingInvoiceId)).not.toContain(unbooked);
    const larger = await tx(5000, { remittance: "Sammelzahlung ER-2463-0501" });
    const hit = (await suggestDebitMatches(s.orgId, [larger])).get(larger)!.find((x) => x.incomingInvoiceId === unbooked);
    expect(hit).toMatchObject({ target: "INCOMING_PAID", paymentCents: 2975 });
    // Vorschlag lässt sich unverändert bestätigen
    const r = await assignBankTransaction(
      s.orgId,
      larger,
      { expectedAllocatedCents: 0, idempotencyKey: `k-${randomUUID()}`, assignments: [{ target: hit!.target, incomingInvoiceId: unbooked, amountCents: hit!.paymentCents }] },
      "tester",
      { now: NOW, createdBy: "user" },
    );
    expect(r.transaction).toMatchObject({ status: "PARTIAL", allocatedCents: 2975 });
  });

  it("Beleg mit Datum nach dem Buchungstag wird nicht vorgeschlagen (beide Ziele)", async () => {
    const lateIssue = new Date(Date.UTC(YEAR, 3, 15, 10));
    const bookedLate = await doc({ number: "ER-2463-0601", issueDate: lateIssue, lines: [{ categoryKey: "BUEROBEDARF", netCents: 2600, taxCode: "VST19" }], gross: 3094 });
    const unbookedLate = await doc({ number: "ER-2463-0602", issueDate: lateIssue, book: false, lines: [{ categoryKey: "BUEROBEDARF", netCents: 2700, taxCode: "VST19" }], gross: 3213 });
    const early1 = await tx(3094, { day: "2463-04-14", remittance: "ER-2463-0601" });
    const early2 = await tx(3213, { day: "2463-04-14", remittance: "ER-2463-0602" });
    const map = await suggestDebitMatches(s.orgId, [early1, early2]);
    expect(map.get(early1)!.map((x) => x.incomingInvoiceId)).not.toContain(bookedLate);
    expect(map.get(early2)!.map((x) => x.incomingInvoiceId)).not.toContain(unbookedLate);
    const sameDay = await tx(3213, { day: "2463-04-15", remittance: "ER-2463-0602" });
    expect((await suggestDebitMatches(s.orgId, [sameDay])).get(sameDay)![0]).toMatchObject({ incomingInvoiceId: unbookedLate, target: "INCOMING_PAID" });
  });

  it("zugeordneter Umsatz und ausgeschaltete Buchhaltung: leere Liste", async () => {
    const matched = await tx(GROSS, { status: "MATCHED" });
    expect((await suggestDebitMatches(s.orgId, [matched])).get(matched)).toEqual([]);
    const off = await mkBankAccountingOrg({ year: YEAR, name: "Vorschlag Aus" });
    await doc({ orgId: off.orgId, number: "ER-2463-0401", book: false });
    await dbInternal.accountingSettings.update({ where: { orgId: off.orgId }, data: { enabled: false }, select: { orgId: true } });
    const offTx = await tx(GROSS, { orgId: off, remittance: "ER-2463-0401" });
    expect((await suggestDebitMatches(off.orgId, [offTx])).get(offTx)).toEqual([]);
    expect((await suggestDebitMatches(s.orgId, [])).size).toBe(0);
  });
});
