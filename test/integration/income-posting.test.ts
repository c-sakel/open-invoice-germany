import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { dbInternal, prisma } from "@/lib/db";
import { getVatReturn } from "@/domain/accounting/report/vat/report";
import { getEuerReport } from "@/domain/accounting/report/euer/report";
import { getZmReport } from "@/domain/accounting/report/zm/report";
import { runAccountingBackfill } from "@/domain/accounting/backfill";
import { setAccountingEnabled } from "@/domain/accounting/settings";
import { assignBankTransaction } from "@/domain/accounting/bank/assign";
import { acceptBankProposal, bankProposals } from "@/domain/accounting/bank/proposal";
import { listClarifications } from "@/domain/accounting/clarify";
import { createIncome, confirmIncome, reopenIncome, setIncomeDiscarded, updateIncome } from "@/domain/income/save";
import { recordIncomePayment, reverseIncomePayment } from "@/domain/income/payment";
import { payIncomeFromBank, takeBackIncomePayment } from "@/domain/income/bank";
import { bankHitsForIncome, getIncome, incomeSummary, listIncomes } from "@/domain/income/read";
import { findIncomeConflicts } from "@/domain/income/duplicates";
import type { IncomeSaveInput } from "@/schemas/income";
import { mkReportOrg, atOf, dayOf, type ReportTestOrg } from "../helpers/accounting-report";
import { mkAccountingTx, mkBankAccountingOrg } from "../helpers/bank-accounting";
import { entriesFor, mkPostingInvoice } from "../helpers/posting-fixtures";

const YEAR = 2025;
const NOW = new Date("2026-02-15T10:00:00.000Z");
const REASON = "Falsch erfasst im Test";
const ACTOR = "tester";
let n = 0;

function input(o: { customerId: string }, over: Partial<IncomeSaveInput> = {}): IncomeSaveInput {
  n += 1;
  return {
    kind: "INVOICE", number: `ALT-${n}`, issueDate: "2025-03-10", deliveryDate: "2025-03-05", dueDate: "2025-03-24", customerId: o.customerId, taxScheme: "REGULAR",
    lines: [{ taxRate: 19, netCents: 100_000, taxCents: 19_000 }], ...over,
  };
}

async function booked(o: { orgId: string; customerId: string }, over: Partial<IncomeSaveInput> = {}): Promise<string> {
  const { id } = await createIncome(o.orgId, input(o, over), ACTOR, { now: NOW });
  await confirmIncome(o.orgId, id, { acknowledgeDuplicate: true }, ACTOR, { now: NOW });
  return id;
}

const pay = (o: { orgId: string }, id: string, amountCents: number, paidAt: string, skontoCents = 0) => recordIncomePayment(o.orgId, id, { amountCents, skontoCents, paidAt }, ACTOR, { now: NOW });
const kz = async (o: { orgId: string }, period: "03" | "04" | "05", key: string): Promise<number> => {
  const r = await getVatReturn(o.orgId, { year: YEAR, period, now: NOW });
  const v = r.kz.find((x) => String(x.kz) === key);
  return v === undefined ? 0 : (v.baseCents ?? v.taxCents ?? 0);
};
/** 2025 ohne Formulartabelle: Schluesselansicht; 2026: Zeilen 15 und 17 des Vordrucks. */
const LINE_KEY: Record<string, string> = { "15": "BE_UMSATZ_STPFL", "17": "BE_UST_VEREINNAHMT" };
const euer = async (o: { orgId: string }, year: number): Promise<Record<string, number>> => {
  const r = await getEuerReport(o.orgId, { year, now: NOW });
  return Object.fromEntries(r.lines.flatMap((l) => (l.line !== null && LINE_KEY[l.line] !== undefined ? [[LINE_KEY[l.line]!, l.amountCents]] : l.kind === "KEY" && l.euerKey !== null ? [[l.euerKey, l.amountCents]] : [])));
};
/** Monatliche Voranmeldung, damit jeder Monat einzeln pruefbar ist. */
const monthly = async <T extends { orgId: string }>(o: T): Promise<T> => {
  await dbInternal.fiscalYear.updateMany({ where: { orgId: o.orgId }, data: { vatPeriod: "MONTH" } });
  await dbInternal.accountingSettings.updateMany({ where: { orgId: o.orgId }, data: { zmPeriod: "QUARTER" } });
  return o;
};
const newOrg = async (taxation: "SOLL" | "IST"): Promise<ReportTestOrg> => monthly(await mkReportOrg({ year: YEAR, nextYear: true, now: NOW, taxation }));

describe("Einnahmen: Umsatzsteuer und EÜR", () => {
  it("Soll: Voranmeldung im Monat der Rechnung, EÜR im Jahr der Zahlung, eigener Nummernkreis unberührt", async () => {
    const o = await newOrg("SOLL");
    const before = await dbInternal.numberRange.findMany({ where: { orgId: o.orgId } });
    const a = await booked(o);
    await booked(o, { lines: [{ taxRate: 7, netCents: 20_000, taxCents: 1_400 }] });
    expect(await kz(o, "03", "81")).toBe(100_000);
    expect(await kz(o, "03", "86")).toBe(20_000);
    await pay(o, a, 119_000, "2026-01-20");
    expect((await euer(o, YEAR)).BE_UMSATZ_STPFL ?? 0).toBe(0);
    const next = await euer(o, YEAR + 1);
    expect(next.BE_UMSATZ_STPFL).toBe(100_000);
    expect(next.BE_UST_VEREINNAHMT).toBe(19_000);
    expect(await kz(o, "03", "81")).toBe(100_000);
    expect(await dbInternal.numberRange.findMany({ where: { orgId: o.orgId } })).toEqual(before);
    expect(await dbInternal.invoice.count({ where: { orgId: o.orgId } })).toBe(0);
  });

  it("Ist: Umsatzsteuer erst mit der Zahlung, bei Teilzahlung anteilig", async () => {
    const o = await newOrg("IST");
    const id = await booked(o);
    expect(await kz(o, "03", "81")).toBe(0);
    const first = await pay(o, id, 59_500, "2025-04-02");
    expect(first.openCents).toBe(59_500);
    await pay(o, id, 59_500, "2025-05-02");
    expect(await kz(o, "04", "81")).toBe(50_000);
    expect(await kz(o, "05", "81")).toBe(50_000);
    expect((await euer(o, YEAR)).BE_UMSATZ_STPFL).toBe(100_000);
    expect((await getIncome(o.orgId, id, NOW)).state).toBe("PAID");
  });

  it("Skonto mindert Umsatz und Steuer; Zurücknehmen stellt alles wieder her", async () => {
    const o = await newOrg("SOLL");
    const id = await booked(o);
    const p = await pay(o, id, 116_620, "2025-04-02", 2_380);
    expect(p.openCents).toBe(0);
    expect(await kz(o, "04", "81")).toBe(-2_000);
    expect((await euer(o, YEAR)).BE_UMSATZ_STPFL).toBe(98_000);
    await reverseIncomePayment(o.orgId, id, p.paymentId, { reason: REASON }, ACTOR, { now: NOW });
    const d = await getIncome(o.orgId, id, NOW);
    expect(d.openCents).toBe(119_000);
    expect(d.state).toBe("OVERDUE");
    expect((await euer(o, YEAR)).BE_UMSATZ_STPFL ?? 0).toBe(0);
    await expect(reverseIncomePayment(o.orgId, id, p.paymentId, { reason: REASON }, ACTOR, { now: NOW })).rejects.toMatchObject({ code: "PAYMENT_REVERSED" });
  });

  it("Ist: zurückgenommene Zahlung nimmt auch die Umbuchung zurück", async () => {
    const o = await newOrg("IST");
    const id = await booked(o);
    const p = await pay(o, id, 119_000, "2025-04-02");
    expect(await kz(o, "04", "81")).toBe(100_000);
    await reverseIncomePayment(o.orgId, id, p.paymentId, { reason: REASON }, ACTOR, { now: NOW });
    expect(await kz(o, "04", "81")).toBe(0);
    expect(await listClarifications(o.orgId, {}, { now: NOW })).toMatchObject({ total: 0 });
  });

  it("Korrektur mindert den Umsatz im Monat der Korrektur und den offenen Betrag", async () => {
    const o = await newOrg("SOLL");
    const id = await booked(o);
    await booked(o, { kind: "CREDIT_NOTE", correctsId: id, issueDate: "2025-04-15", dueDate: null, lines: [{ taxRate: 19, netCents: 40_000, taxCents: 7_600 }] });
    expect(await kz(o, "03", "81")).toBe(100_000);
    expect(await kz(o, "04", "81")).toBe(-40_000);
    expect((await getIncome(o.orgId, id, NOW)).openCents).toBe(71_400);
    const tooMuch = await createIncome(o.orgId, input(o, { kind: "CREDIT_NOTE", correctsId: id, dueDate: null, issueDate: "2025-04-16" }), ACTOR, { now: NOW });
    await expect(confirmIncome(o.orgId, tooMuch.id, { acknowledgeDuplicate: true }, ACTOR, { now: NOW })).rejects.toMatchObject({ code: "CORRECTION_TOO_HIGH" });
    await pay(o, id, 71_400, "2025-05-02");
    expect((await euer(o, YEAR)).BE_UMSATZ_STPFL).toBe(60_000);
  });

  it("Steuerfälle landen in den richtigen Kennzahlen und in der ZM", async () => {
    const o = await newOrg("SOLL");
    const zero = [{ taxRate: 0, netCents: 50_000, taxCents: 0 }];
    await booked(o, { taxScheme: "IG_LIEFERUNG", buyerVatId: "ATU12345675", lines: zero });
    await booked(o, { taxScheme: "IG_LEISTUNG", buyerVatId: "ATU12345675", lines: [{ taxRate: 0, netCents: 30_000, taxCents: 0 }] });
    await booked(o, { taxScheme: "AUSFUHR", lines: [{ taxRate: 0, netCents: 20_000, taxCents: 0 }] });
    await booked(o, { taxScheme: "REVERSE_CHARGE", lines: [{ taxRate: 0, netCents: 10_000, taxCents: 0 }] });
    await booked(o, { taxScheme: "NICHT_STEUERBAR", lines: [{ taxRate: 0, netCents: 5_000, taxCents: 0 }] });
    expect(await kz(o, "03", "41")).toBe(50_000);
    expect(await kz(o, "03", "21")).toBe(30_000);
    expect(await kz(o, "03", "43")).toBe(20_000);
    expect(await kz(o, "03", "60")).toBe(10_000);
    expect(await kz(o, "03", "45")).toBe(5_000);
    const zm = await getZmReport(o.orgId, { year: YEAR, period: "Q1", now: NOW });
    expect(zm.rows.map((r) => [r.kind, r.vatId, r.euro]).sort()).toEqual([["L", "ATU12345675", 500], ["S", "ATU12345675", 300]]);
    expect(zm.clarify).toEqual([]);
    const noId = await createIncome(o.orgId, input(o, { taxScheme: "IG_LIEFERUNG", lines: zero }), ACTOR, { now: NOW });
    await expect(confirmIncome(o.orgId, noId.id, {}, ACTOR, { now: NOW })).rejects.toMatchObject({ code: "VAT_ID_MISSING" });
  });

  it("Zinsen und Zuschuss: Ertrag in der EÜR ohne Umsatzsteuer", async () => {
    const o = await newOrg("IST");
    const base = { number: null, customerId: null, dueDate: null, deliveryDate: null, taxScheme: "NONE" as const, lines: [{ taxRate: 0, netCents: 12_345, taxCents: 0 }] };
    const interest = await booked(o, { ...base, kind: "INTEREST", description: "Zinsen Tagesgeld" });
    const grant = await booked(o, { ...base, kind: "GRANT", description: "Zuschuss Förderbank", lines: [{ taxRate: 0, netCents: 50_000, taxCents: 0 }] });
    await pay(o, interest, 12_345, "2025-03-31");
    await pay(o, grant, 50_000, "2025-04-30");
    expect(await euer(o, YEAR)).toMatchObject({ BE_ZINSEN: 12_345, BE_SONSTIGE: 50_000 });
    for (const k of ["81", "86", "45"]) expect(await kz(o, "03", k)).toBe(0);
    expect((await listClarifications(o.orgId, {}, { now: NOW })).total).toBe(0);
  });

  it("Buchung aufheben storniert im Journal, danach neu buchen", async () => {
    const o = await newOrg("SOLL");
    const id = await booked(o);
    await expect(updateIncome(o.orgId, id, input(o), ACTOR, { now: NOW })).rejects.toMatchObject({ code: "STATUS_LOCKED" });
    await reopenIncome(o.orgId, id, { reason: REASON }, ACTOR, { now: NOW });
    expect(await kz(o, "03", "81")).toBe(0);
    await updateIncome(o.orgId, id, input(o, { lines: [{ taxRate: 19, netCents: 50_000, taxCents: 9_500 }] }), ACTOR, { now: NOW });
    await confirmIncome(o.orgId, id, {}, ACTOR, { now: NOW });
    expect(await kz(o, "03", "81")).toBe(50_000);
    expect((await entriesFor(o.orgId, "INCOME", id)).length).toBe(3);
  });
});

describe("Einnahmen ohne eingeschaltete Buchhaltung", () => {
  it("erfasst, merkt Zahlungen und bucht beim späteren Aufbau", async () => {
    const o = await monthly(await mkBankAccountingOrg({ year: YEAR, enabled: false, taxation: "IST" }));
    const id = await booked(o);
    const dropped = await pay(o, id, 19_000, "2025-04-01");
    await reverseIncomePayment(o.orgId, id, dropped.paymentId, { reason: REASON }, ACTOR, { now: NOW });
    await pay(o, id, 59_500, "2025-04-02");
    await booked(o, { issueDate: "2024-12-01", deliveryDate: "2024-12-01", dueDate: null });
    const txId = await mkAccountingTx(o, { amountCents: 59_500, day: "2025-05-05", direction: "CRDT" });
    await payIncomeFromBank(o.orgId, id, txId, ACTOR, { createdBy: "user", now: NOW });
    expect(await dbInternal.journalEntry.count({ where: { orgId: o.orgId } })).toBe(0);
    expect(await dbInternal.postingTask.count({ where: { orgId: o.orgId } })).toBe(0);
    expect((await getIncome(o.orgId, id, NOW)).state).toBe("PAID");

    await setAccountingEnabled(o.orgId, true, ACTOR, { now: NOW, env: { ACCOUNTING_ENABLE: "1" } });
    const r = await runAccountingBackfill(o.orgId, { now: new Date("2025-12-31T10:00:00.000Z") });
    expect(r).toMatchObject({ enqueued: 3, posted: 3, blocked: 0, remaining: 0 });
    expect(await kz(o, "04", "81")).toBe(50_000);
    expect(await kz(o, "05", "81")).toBe(50_000);
    expect((await runAccountingBackfill(o.orgId, { now: new Date("2025-12-31T10:00:00.000Z") })).enqueued).toBe(0);
  });
});

describe("Einnahmen im Bankabgleich", () => {
  it("schlägt die offene Rechnung vor, bucht sie und nimmt die Zuordnung zurück", async () => {
    const o = await newOrg("IST");
    const id = await booked(o, { number: "FREMD-4711" });
    const txId = await mkAccountingTx(o, { amountCents: 119_000, day: "2025-04-07", direction: "CRDT", remittance: "Rechnung FREMD-4711" });
    const p = (await bankProposals(o.orgId, [txId])).get(txId);
    expect(p).toMatchObject({ kind: "INCOME", level: "SURE", acceptable: true, incomes: [{ incomeId: id, number: "FREMD-4711", amountCents: 119_000 }] });
    expect(await bankHitsForIncome(o.orgId, id, 119_000)).toMatchObject([{ transactionId: txId, sure: true, paymentCents: 119_000 }]);
    await acceptBankProposal(o.orgId, txId, p!.fingerprint, ACTOR, { createdBy: "user", now: NOW, onlySure: true });
    expect(await kz(o, "04", "81")).toBe(100_000);
    const d = await getIncome(o.orgId, id, NOW);
    expect(d.state).toBe("PAID");
    const [entry] = await entriesFor(o.orgId, "INCOME_PAYMENT", d.payments[0]!.id);
    expect(entry!.lines.find((l) => l.side === "D")?.accountNumber).toBe(o.bank);
    await expect(reverseIncomePayment(o.orgId, id, d.payments[0]!.id, { reason: REASON }, ACTOR, { now: NOW })).rejects.toMatchObject({ code: "PAYMENT_VIA_BANK" });
    await takeBackIncomePayment(o.orgId, id, d.payments[0]!.id, { reason: REASON }, ACTOR, { now: NOW });
    expect(await kz(o, "04", "81")).toBe(0);
    expect((await dbInternal.bankTransaction.findUniqueOrThrow({ where: { id: txId } })).status).toBe("OPEN");
    expect((await getIncome(o.orgId, id, NOW)).openCents).toBe(119_000);
  });

  it("bucht nie mehr als offen und nur Geldeingänge", async () => {
    const o = await newOrg("SOLL");
    const id = await booked(o);
    const assign = async (direction: "CRDT" | "DBIT", amountCents: number) => {
      const txId = await mkAccountingTx(o, { amountCents, day: "2025-04-07", direction });
      return assignBankTransaction(o.orgId, txId, { expectedAllocatedCents: 0, idempotencyKey: randomUUID(), assignments: [{ target: "INCOME_PAYMENT", incomeId: id, amountCents }] }, ACTOR, { createdBy: "user", now: NOW });
    };
    await expect(assign("DBIT", 100)).rejects.toMatchObject({ code: "BANK_DIRECTION_MISMATCH" });
    await expect(assign("CRDT", 119_001)).rejects.toMatchObject({ code: "OVERPAYMENT" });
  });
});

describe("Einnahmen: Schutz", () => {
  it("erkennt eigene Rechnung und doppelte Nummer", async () => {
    const o = await newOrg("SOLL");
    const own = await mkPostingInvoice(o, atOf("2025-03-10"), { netCents: 100_000 });
    const same = await createIncome(o.orgId, input(o, { number: own.number.toLowerCase() }), ACTOR, { now: NOW });
    await expect(confirmIncome(o.orgId, same.id, { acknowledgeDuplicate: true }, ACTOR, { now: NOW })).rejects.toMatchObject({ code: "DUPLICATE_OWN_INVOICE" });
    const market = await createIncome(o.orgId, input(o, { kind: "MARKETPLACE", number: null, description: "Verkauf Marktplatz" }), ACTOR, { now: NOW });
    await expect(confirmIncome(o.orgId, market.id, {}, ACTOR, { now: NOW })).rejects.toMatchObject({ code: "DUPLICATE_UNCONFIRMED" });
    await confirmIncome(o.orgId, market.id, { acknowledgeDuplicate: true }, ACTOR, { now: NOW });
    await booked(o, { number: "X-1", issueDate: "2025-06-10", dueDate: null });
    const conflicts = await findIncomeConflicts(dbInternal, o.orgId, { id: null, kind: "INVOICE", number: "x 1", issueDate: dayOf("2025-09-01"), customerId: null, buyerName: null, description: null, grossCents: 1 });
    expect(conflicts).toMatchObject([{ level: "WARN", source: "INCOME" }]);
  });

  it("trennt Firmen und sperrt direkte Schreibzugriffe", async () => {
    const a = await newOrg("SOLL");
    const b = await newOrg("SOLL");
    const id = await booked(a);
    await expect(getIncome(b.orgId, id)).rejects.toThrow("nicht gefunden");
    await expect(pay(b, id, 100, "2025-04-01")).rejects.toThrow("nicht gefunden");
    await expect(reopenIncome(b.orgId, id, { reason: REASON }, ACTOR)).rejects.toThrow("nicht gefunden");
    await expect(createIncome(b.orgId, input(a), ACTOR)).rejects.toMatchObject({ code: "CUSTOMER_NOT_FOUND" });
    expect((await listIncomes(b.orgId, {}, NOW)).total).toBe(0);
    await expect(prisma.externalIncome.update({ where: { id }, data: { grossCents: 1 } })).rejects.toThrow("GoBD");
    await expect(prisma.externalIncomePayment.deleteMany({ where: { incomeId: id } })).rejects.toThrow("GoBD");
    await expect(prisma.customer.update({ where: { id: a.customerId }, data: { externalIncomes: { deleteMany: {} } } })).rejects.toThrow("GoBD");
  });

  it("Liste: Status, Suche, Summen; Zahlung wiederholbar", async () => {
    const o = await newOrg("SOLL");
    const id = await booked(o, { number: "SUCHE-1" });
    const draft = await createIncome(o.orgId, input(o, { number: "SUCHE-2" }), ACTOR, { now: NOW });
    const later = await booked(o, { number: "SUCHE-3", dueDate: "2026-12-01" });
    expect((await listIncomes(o.orgId, { status: "overdue" }, NOW)).rows.map((r) => r.id)).toEqual([id]);
    expect((await listIncomes(o.orgId, { status: "open", q: "suche-3" }, NOW)).rows.map((r) => r.id)).toEqual([later]);
    expect((await listIncomes(o.orgId, { q: "suche" }, NOW)).total).toBe(3);
    expect(await incomeSummary(o.orgId, NOW)).toEqual({ drafts: 1, open: { count: 2, cents: 238_000 }, overdue: { count: 1, cents: 119_000 } });
    const body = { amountCents: 100, paidAt: "2025-04-01", idempotencyKey: "schluessel-1" };
    const one = await recordIncomePayment(o.orgId, id, body, ACTOR, { now: NOW });
    expect(await recordIncomePayment(o.orgId, id, body, ACTOR, { now: NOW })).toMatchObject({ paymentId: one.paymentId, replayed: true });
    await expect(recordIncomePayment(o.orgId, id, { ...body, amountCents: 200 }, ACTOR, { now: NOW })).rejects.toMatchObject({ code: "IDEMPOTENCY_CONFLICT" });
    await setIncomeDiscarded(o.orgId, draft.id, true, ACTOR, { now: NOW });
    expect((await listIncomes(o.orgId, {}, NOW)).total).toBe(2);
    await expect(confirmIncome(o.orgId, draft.id, {}, ACTOR, { now: NOW })).rejects.toMatchObject({ code: "STATUS_CONFLICT" });
  });
});
