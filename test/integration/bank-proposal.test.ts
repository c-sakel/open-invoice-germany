/**
 * Vorschlag je Bankumsatz und Uebernahme gegen SQLite: Beleg (gebucht, kontiert, gelernt, ohne Grundlage), Regel, Gelerntes,
 * Kundenrechnung; Neuberechnung vor dem Buchen, Sammeluebernahme je Zeile, Firma, Periode. Testjahr 2441, erfundene Werte.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { dbInternal } from "@/lib/db";
import { AccountingError } from "@/domain/accounting/errors";
import { BankProposalChangedError } from "@/domain/bank/errors";
import { assignBankTransaction } from "@/domain/accounting/bank/assign";
import { acceptBankProposal, bankProposals, openProposals, type BankProposal } from "@/domain/accounting/bank/proposal";
import { createBankRule, updateBankRule } from "@/domain/accounting/bank/rules";
import { saveIncomingAllocation } from "@/domain/accounting/incoming/allocation";
import { listBankPage } from "@/domain/bank/list";
import { acceptProposalsCore, undoAcceptedCore } from "@/components/bank/bank-accounting-core";
import type { AllocationLineInput } from "@/schemas/accounting-incoming";
import { bookedIncomingFixture, mkIncoming, mkSupplier } from "../helpers/accounting-incoming";
import { TEST_IBANS, allocationInvariant, assignmentsOf, closeMonth, mkAccountingTx, mkBankAccountingOrg, txState, type BankAccountingOrg, type MkAccountingTx } from "../helpers/bank-accounting";
import { mkBankOrg, mkBankTx, mkInvoice } from "../helpers/bank-fixtures";

const YEAR = 2441;
const NOW = new Date(`${YEAR}-06-01T08:00:00.000Z`);
const OPTS = { createdBy: "user" as const, now: NOW };
const LINES: AllocationLineInput[] = [{ categoryKey: "BUEROBEDARF", netCents: 10000, taxCode: "VST19" }];
const GROSS = 11900;
const previousSecret = process.env.AUTH_SECRET;

let o: BankAccountingOrg;
const org = (name: string) => mkBankAccountingOrg({ year: YEAR, name });
const debit = (t: Partial<MkAccountingTx> = {}, to: BankAccountingOrg = o) => mkAccountingTx(to, { amountCents: GROSS, day: `${YEAR}-03-20`, direction: "DBIT", ...t });
const one = async (id: string, orgId = o.orgId): Promise<BankProposal | null> => (await bankProposals(orgId, [id])).get(id) ?? null;
const accept = async (id: string, p: BankProposal | null, extra: { onlySure?: boolean } = {}, orgId = o.orgId) => acceptBankProposal(orgId, id, p?.fingerprint ?? "", "tester", { ...OPTS, ...extra });
const receipt = (over: Partial<Parameters<typeof mkIncoming>[1]> = {}, orgId = o.orgId) => mkIncoming(orgId, { issueDate: new Date(Date.UTC(YEAR, 2, 10, 10)), grossCents: GROSS, ...over });

beforeAll(async () => {
  process.env.AUTH_SECRET = previousSecret ?? "test-auth-secret-mindestens-16-zeichen";
  o = await org("Vorschlag Bank");
}, 120_000);
afterAll(() => {
  if (previousSecret === undefined) delete process.env.AUTH_SECRET;
  else process.env.AUTH_SECRET = previousSecret;
});

describe("Beleg", () => {
  it("offen gebuchter Beleg mit Nummer im Zweck: sicher, Übernahme bucht die Zahlung einmal", async () => {
    const { incomingId } = await bookedIncomingFixture({ orgId: o.orgId, year: YEAR, lines: LINES, mode: "OPEN", now: NOW });
    const { number } = await dbInternal.incomingInvoice.findUniqueOrThrow({ where: { id: incomingId }, select: { number: true } });
    const id = await debit({ remittance: `Rechnung ${number}` });
    const p = await one(id);
    expect(p).toMatchObject({ kind: "RECEIPT", level: "SURE", acceptable: true, booked: true, number, amountCents: GROSS, skontoCents: 0, notes: [] });
    await accept(id, p, { onlySure: true });
    expect(await txState(id)).toEqual({ status: "MATCHED", allocatedCents: GROSS });
    expect(await assignmentsOf(id)).toMatchObject([{ target: "INCOMING_PAYMENT", amountCents: GROSS, createdBy: "tester" }]);
    expect(await allocationInvariant(o.orgId, id)).toMatchObject({ ok: true });
    // Doppelter Klick: der alte Vorschlag gilt nicht mehr, keine zweite Buchung.
    await expect(accept(id, p)).rejects.toBeInstanceOf(BankProposalChangedError);
    expect(await assignmentsOf(id)).toHaveLength(1);
  });

  it("ungebuchter Beleg mit gespeicherter Kontierung; geänderte Kontierung entwertet den angezeigten Vorschlag", async () => {
    const incomingId = await receipt({ number: "ER-7001" });
    await saveIncomingAllocation(o.orgId, incomingId, { lines: LINES }, "tester", { now: NOW });
    const id = await debit({ remittance: "ER-7001" });
    const p = await one(id);
    expect(p).toMatchObject({ kind: "RECEIPT", level: "SURE", booked: false, categories: [{ name: "Bürobedarf", taxCode: "VST19" }] });
    await saveIncomingAllocation(o.orgId, incomingId, { lines: [{ ...LINES[0]!, categoryKey: "SOFTWARE" }] }, "tester", { now: NOW });
    await expect(accept(id, p)).rejects.toBeInstanceOf(BankProposalChangedError);
    expect(await txState(id)).toEqual({ status: "OPEN", allocatedCents: 0 });
    await accept(id, await one(id));
    expect(await dbInternal.incomingInvoice.findUniqueOrThrow({ where: { id: incomingId }, select: { bookingMode: true } })).toEqual({ bookingMode: "PAID" });
  });

  it("gelernte Kontierung: nur einzeln, speichert Kontierung und bucht zusammen; ohne Gelerntes nicht übernehmbar", async () => {
    const supplierContactId = await mkSupplier(o.orgId, "Papierhandel Beispiel GmbH");
    await bookedIncomingFixture({ orgId: o.orgId, year: YEAR, lines: LINES, mode: "PAID", now: NOW, supplierContactId, moneyAccountNumber: await privateAccount() });
    const incomingId = await receipt({ number: "ER-7002", supplierContactId, taxCents: 1900 });
    const id = await debit({ remittance: "ER-7002" });
    const p = await one(id);
    expect(p).toMatchObject({ kind: "RECEIPT", level: "CHECK", acceptable: true, categories: [{ name: "Bürobedarf", taxCode: "VST19" }] });
    await expect(accept(id, p, { onlySure: true })).rejects.toBeInstanceOf(BankProposalChangedError);
    await accept(id, p);
    expect(await dbInternal.incomingAllocation.count({ where: { incomingInvoiceId: incomingId, categoryKey: "BUEROBEDARF" } })).toBe(1);

    await receipt({ number: "ER-7003", supplierName: "Unbekannt AG" });
    const unknown = await debit({ remittance: "ER-7003" });
    const q = await one(unknown);
    expect(q).toMatchObject({ kind: "RECEIPT", level: "CHECK", acceptable: false });
    await expect(accept(unknown, q)).rejects.toBeInstanceOf(BankProposalChangedError);
  });

  it("zwei gleiche Abbuchungen, ein Beleg: beide unsicher, auch wenn nur eine angefragt wird", async () => {
    const own = await org("Vorschlag Doppelt");
    const id = await mkIncoming(own.orgId, { issueDate: new Date(Date.UTC(YEAR, 2, 10, 10)), grossCents: GROSS, supplierName: "Gegenpartei Muster", number: "ER-1" });
    await saveIncomingAllocation(own.orgId, id, { lines: LINES }, "tester", { now: NOW });
    const a = await debit({}, own);
    expect(await one(a, own.orgId)).toMatchObject({ level: "SURE" });
    await debit({ day: `${YEAR}-03-25` }, own);
    expect(await one(a, own.orgId)).toMatchObject({ level: "CHECK", acceptable: true });
  });
});

const privateAccount = async () => (await dbInternal.ledgerAccount.findFirstOrThrow({ where: { orgId: o.orgId, systemKey: "PRIVATE_DEPOSIT" }, select: { number: true } })).number;

describe("Kategorie", () => {
  it("Regel: Kategorie und wirksame Steuer im Vorschlag, Hinweis auf fehlenden Beleg, Regel an der Zuordnung", async () => {
    const rule = await createBankRule(o.orgId, { name: "Büro", direction: "DBIT", textContains: "Druckerpapier", categoryKey: "BUEROBEDARF" }, "tester");
    const id = await debit({ amountCents: 777, remittance: "Druckerpapier März" });
    const p = await one(id);
    expect(p).toMatchObject({ kind: "CATEGORY", source: "RULE", ruleName: "Büro", categoryName: "Bürobedarf", taxCode: "VST19", level: "SURE", notes: ["RECEIPT_MISSING"] });
    await accept(id, p);
    expect(await dbInternal.bankAssignment.findFirstOrThrow({ where: { transactionId: id }, select: { ruleId: true, taxCode: true } })).toEqual({ ruleId: rule.id, taxCode: "VST19" });

    const later = await debit({ amountCents: 778, remittance: "Druckerpapier April" });
    const shown = await one(later);
    await updateBankRule(o.orgId, rule.id, { name: "Büro", direction: "DBIT", textContains: "Druckerpapier", categoryKey: "SOFTWARE" }, "tester");
    await expect(accept(later, shown)).rejects.toBeInstanceOf(BankProposalChangedError);
    expect(await txState(later)).toEqual({ status: "OPEN", allocatedCents: 0 });
  });

  it("Gelernt: nach einem Vorgänger unsicher, nach zwei gleichen sicher; geschlossener Monat unsicher und nicht buchbar", async () => {
    const own = await org("Vorschlag Lernen");
    const fee = { amountCents: 490, counterpartyIban: TEST_IBANS.C };
    const book = async (day: string) => {
      const id = await debit({ ...fee, day }, own);
      await assignBankTransaction(own.orgId, id, { expectedAllocatedCents: 0, idempotencyKey: randomUUID(), assignments: [{ target: "CATEGORY", categoryKey: "BANKGEBUEHREN", amountCents: 490 }] }, "tester", OPTS);
    };
    await book(`${YEAR}-01-05`);
    const id = await debit({ ...fee, day: `${YEAR}-03-05` }, own);
    expect(await one(id, own.orgId)).toMatchObject({ kind: "CATEGORY", source: "LEARNED", level: "CHECK", notes: [] });
    await book(`${YEAR}-02-05`);
    expect(await one(id, own.orgId)).toMatchObject({ level: "SURE" });
    await closeMonth(own.orgId, YEAR, 3);
    const closed = await one(id, own.orgId);
    expect(closed).toMatchObject({ level: "CHECK", notes: ["MONTH_CLOSED"] });
    await expect(accept(id, closed, {}, own.orgId)).rejects.toMatchObject({ code: "PERIOD_CLOSED" } satisfies Partial<AccountingError>);
    expect(await txState(id)).toEqual({ status: "OPEN", allocatedCents: 0 });
  });
});

describe("Kundenrechnung ohne Buchhaltung", () => {
  it("sicher bei Nummer und Betrag, Übernahme bucht die Zahlung", async () => {
    const issue = new Date(Date.UTC(YEAR, 2, 1, 10));
    const b = await mkBankOrg("Vorschlag Ausgang", issue);
    const inv = await mkInvoice(b, issue);
    const id = await mkBankTx(b, { amountCents: inv.grossCents, bookingDate: new Date(Date.UTC(YEAR, 2, 5)), remittance: inv.number, direction: "CRDT" });
    const p = await one(id, b.orgId);
    expect(p).toMatchObject({ kind: "INVOICE", level: "SURE", invoices: [{ number: inv.number, amountCents: inv.grossCents, applySkonto: false }] });
    await accept(id, p, { onlySure: true }, b.orgId);
    expect(await txState(id)).toEqual({ status: "MATCHED", allocatedCents: inv.grossCents });
  });
});

describe("Liste und Sammelübernahme", () => {
  it("jede Zeile einzeln: eine gescheiterte hält die anderen nicht auf, fremde Umsätze bucht niemand", async () => {
    const own = await org("Vorschlag Sammel");
    const other = await org("Vorschlag Fremd");
    for (const to of [own, other]) await createBankRule(to.orgId, { name: "Gebühr", direction: "DBIT", textContains: "Kontoführung", categoryKey: "BANKGEBUEHREN" }, "tester");
    const mk = (amountCents: number, to = own) => debit({ amountCents, remittance: "Kontoführung" }, to);
    const [a, b, c, foreign] = [await mk(101), await mk(102), await mk(103), await mk(104, other)];
    await debit({ amountCents: 105, remittance: "ohne Vorschlag" }, own);

    const open = await openProposals(own.orgId);
    expect(open).toMatchObject({ truncated: false });
    expect([...open.ids].sort()).toEqual([a, b, c].sort());
    const page = await listBankPage(own.orgId, "REVIEW", 1, "ALL", "", open.ids);
    expect(page.counts).toEqual({ REVIEW: 3, OPEN: 4, DONE: 0, ALL: 4 });
    expect(page.rows.map((r) => r.id).sort()).toEqual([a, b, c].sort());

    const shown = await open.describe([a, b, c]);
    const foreignShown = (await bankProposals(other.orgId, [foreign])).get(foreign)!;
    const items = [a, b, c].map((id) => ({ transactionId: id, fingerprint: shown.get(id)!.fingerprint }));
    items[1] = { ...items[1]!, fingerprint: "0".repeat(64) };
    const r = await acceptProposalsCore(own.orgId, "tester", { items: [...items, { transactionId: foreign, fingerprint: foreignShown.fingerprint }], onlySure: true }, { now: NOW });
    expect(r.ok && r.data.map((x) => x.ok)).toEqual([true, false, true, false]);
    expect(r.ok && r.data[1]).toMatchObject({ transactionId: b, error: "Der Vorschlag gilt so nicht mehr, gebucht wurde nichts. Bitte den neuen Stand prüfen." });
    expect((await txState(a)).status).toBe("MATCHED");
    expect((await txState(b)).status).toBe("OPEN");
    expect((await txState(c)).status).toBe("MATCHED");
    expect((await txState(foreign)).status).toBe("OPEN");
    expect((await listBankPage(own.orgId, "DONE", 1)).counts).toEqual({ REVIEW: 0, OPEN: 2, DONE: 2, ALL: 4 });
    expect(await acceptProposalsCore(own.orgId, "tester", { items: [] })).toMatchObject({ ok: false });
  });
});

describe("Rückgängig direkt nach dem Annehmen", () => {
  const run = async (orgId: string, id: string) => {
    const p = await one(id, orgId);
    const r = await acceptProposalsCore(orgId, "tester", { items: [{ transactionId: id, fingerprint: p!.fingerprint }] }, { now: NOW });
    if (!r.ok || !r.data[0]!.undo) throw new Error("nicht gebucht");
    return { transactionId: id, ...r.data[0]!.undo };
  };
  const undo = (orgId: string, ...items: unknown[]) => undoAcceptedCore(orgId, "tester", { items }, { now: NOW });

  it("Kundenrechnung: Zahlung wird gegengebucht, der Umsatz ist wieder offen; ein zweites Mal ändert nichts", async () => {
    const issue = new Date(Date.UTC(YEAR, 2, 1, 10));
    const b = await mkBankOrg("Rückweg Ausgang", issue);
    const inv = await mkInvoice(b, issue);
    const id = await mkBankTx(b, { amountCents: inv.grossCents, bookingDate: new Date(Date.UTC(YEAR, 2, 5)), remittance: inv.number, direction: "CRDT" });
    expect(await one(id, b.orgId)).toMatchObject({ invoices: [{ customerName: expect.any(String) }] });
    const item = await run(b.orgId, id);
    expect(item.matchIds).toHaveLength(1);
    expect(await undo(b.orgId, item)).toMatchObject({ ok: true, data: [{ ok: true }] });
    expect(await txState(id)).toEqual({ status: "OPEN", allocatedCents: 0 });
    expect(await dbInternal.payment.findMany({ where: { invoice: { orgId: b.orgId } }, select: { kind: true, amountCents: true }, orderBy: { createdAt: "asc" } })).toEqual([
      { kind: "PAYMENT", amountCents: inv.grossCents },
      { kind: "REVERSAL", amountCents: -inv.grossCents },
    ]);
    expect(await undo(b.orgId, item)).toMatchObject({ ok: true, data: [{ ok: false }] });
    expect(await txState(id)).toEqual({ status: "OPEN", allocatedCents: 0 });
  });

  it("Kategorie und Beleg: Gegenbuchung im Journal; eine fremde Firma nimmt nichts zurück", async () => {
    const own = await org("Rückweg Kategorie");
    const other = await org("Rückweg Fremd");
    await createBankRule(own.orgId, { name: "Gebühr", direction: "DBIT", textContains: "Kontoführung", categoryKey: "BANKGEBUEHREN" }, "tester");
    const fee = await run(own.orgId, await debit({ amountCents: 101, remittance: "Kontoführung" }, own));
    const { incomingId } = await bookedIncomingFixture({ orgId: own.orgId, year: YEAR, lines: LINES, mode: "OPEN", now: NOW });
    const { number } = await dbInternal.incomingInvoice.findUniqueOrThrow({ where: { id: incomingId }, select: { number: true } });
    const paid = await run(own.orgId, await debit({ remittance: `Rechnung ${number}` }, own));

    expect(await undo(other.orgId, fee)).toMatchObject({ ok: true, data: [{ ok: false }] });
    expect((await txState(fee.transactionId)).status).toBe("MATCHED");
    expect(await undo(own.orgId, fee, paid)).toMatchObject({ ok: true, data: [{ ok: true }, { ok: true }] });
    for (const { transactionId } of [fee, paid]) {
      expect(await txState(transactionId)).toEqual({ status: "OPEN", allocatedCents: 0 });
      expect((await dbInternal.bankAssignment.findMany({ where: { transactionId }, orderBy: { createdAt: "asc" } })).map((a) => a.kind)).toEqual(["ASSIGN", "UNDO"]);
    }
    expect(await undo(own.orgId)).toMatchObject({ ok: false });
  });
});
