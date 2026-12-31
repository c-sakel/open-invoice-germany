/**
 * Serieller Buchungslauf: bucht Rechnungen und Zahlungen (Soll, Ist mit Umbuchung), idempotent, Skonto gefaltet,
 * blockierte Aufgaben werden nach Korrektur beim naechsten Lauf gebucht, ein Fehler stoppt die uebrigen nicht.
 * Testjahr 2428.
 */
import { beforeAll, describe, expect, it, vi } from "vitest";
import { dbInternal } from "@/lib/db";
import { processPostingTask, runPostingTasks } from "@/domain/accounting/posting/runner";
import { createFiscalYear } from "@/domain/accounting/fiscal-year";
import { resolveManually } from "@/domain/accounting/clarify";
import { closePeriod, reopenPeriod } from "@/domain/accounting/period";
import { resetPostingTaskWithinTx } from "@/domain/accounting/posting/reset-task";
import { reversePayment } from "@/domain/invoice/payment-reversal";
import { cancelInvoice } from "@/domain/invoice/cancel";
import { createPartialCreditNote } from "@/domain/invoice/credit";
import { createBusinessDocument } from "@/domain/document/create";
import { createDownpaymentInvoice } from "@/domain/invoice/downpayment";
import { createFinalInvoice } from "@/domain/invoice/final";
import { finalizeInvoice } from "@/domain/invoice/finalize";
import { verifyOrgChain } from "@/domain/audit/verify-chain";
import { AccountingError } from "@/domain/accounting/errors";
import { loadPostingEnvironment, planPaymentTask } from "@/domain/accounting/posting/inputs";
import { writeJournalEntryWithinTx } from "@/domain/accounting/journal/write";
import { changeMapping, entriesFor, journalCount, mkPostingInvoice, mkPostingOrg, pay, taskFor, tasksOf, type PostingTestOrg } from "../helpers/posting-fixtures";

const failing = vi.hoisted(() => ({ originIds: new Set<string>(), beforeStart: new Set<string>() }));
vi.mock("@/domain/accounting/journal/write", async (orig) => {
  const m = await orig<typeof import("@/domain/accounting/journal/write")>();
  return {
    ...m,
    writeJournalEntryWithinTx: vi.fn(async (...args: Parameters<typeof m.writeJournalEntryWithinTx>) => {
      if (args[2].originId && failing.originIds.has(args[2].originId)) throw new Error("Testfehler mit Kundendaten Kunde AG");
      if (args[2].originId && failing.beforeStart.has(args[2].originId)) throw new AccountingError("BEFORE_START");
      return m.writeJournalEntryWithinTx(...args);
    }),
  };
});

const ISSUE = new Date("2428-03-02T10:00:00.000Z");
const PAID = new Date("2428-03-05T10:00:00.000Z");
const RUN = new Date("2428-03-06T10:00:00.000Z");

const run = (orgId: string) => runPostingTasks({ orgId, now: RUN });
/** Nach der Wartezeit (15 Minuten) eines INTERNAL-Fehlers. */
const runLater = (orgId: string) => runPostingTasks({ orgId, now: new Date(RUN.getTime() + 20 * 60_000) });
const sum = (lines: { side: string; amountCents: number }[], side: "D" | "C") => lines.filter((l) => l.side === side).reduce((s, l) => s + l.amountCents, 0);

let soll: PostingTestOrg;
let ist: PostingTestOrg;
let accounts: Record<string, number>;

async function systemAccounts(orgId: string): Promise<Record<string, number>> {
  const rows = await dbInternal.ledgerAccount.findMany({ where: { orgId, systemKey: { not: null } }, select: { systemKey: true, number: true } });
  return Object.fromEntries(rows.map((r) => [r.systemKey!, r.number]));
}

beforeAll(async () => {
  soll = await mkPostingOrg({ year: 2428, taxation: "SOLL", name: "Lauf Soll GmbH" });
  ist = await mkPostingOrg({ year: 2428, taxation: "IST", name: "Lauf Ist GmbH" });
  accounts = await systemAccounts(soll.orgId);
}, 60_000);

describe("Soll-Versteuerung", () => {
  it("bucht Rechnung und Zahlung; zweiter Lauf bucht nichts", async () => {
    const inv = await mkPostingInvoice(soll, ISSUE);
    const p = await pay(soll, inv.id, inv.grossCents, PAID);
    const first = await run(soll.orgId);
    expect(first.posted).toBeGreaterThanOrEqual(2);

    const [invEntry] = await entriesFor(soll.orgId, "INVOICE", inv.id);
    expect(invEntry.lines).toEqual([
      expect.objectContaining({ accountNumber: accounts.RECEIVABLES, side: "D", amountCents: 11900 }),
      expect.objectContaining({ accountNumber: 8400, side: "C", amountCents: 10000 }),
      expect.objectContaining({ accountNumber: accounts.VAT_OUT_19, side: "C", amountCents: 1900, vatKz: "81", vatBaseCents: 10000 }),
    ]);
    expect(invEntry.actor).toBe("system");
    const [payEntry] = await entriesFor(soll.orgId, "PAYMENT", p.recorded.id);
    expect(payEntry.lines).toEqual([
      expect.objectContaining({ side: "D", amountCents: 11900, settlesEntryId: invEntry.id }),
      expect.objectContaining({ accountNumber: accounts.RECEIVABLES, side: "C", amountCents: 11900, settlesEntryId: invEntry.id }),
    ]);
    expect(await entriesFor(soll.orgId, "TAX_TRANSFER", p.recorded.id)).toHaveLength(0);
    expect(await taskFor(soll.orgId, "INVOICE", inv.id)).toMatchObject({ status: "POSTED", journalEntryId: invEntry.id, attempts: 1, reasonCode: null });
    expect(await taskFor(soll.orgId, "PAYMENT", p.recorded.id)).toMatchObject({ status: "POSTED", journalEntryId: payEntry.id });

    const before = await journalCount(soll.orgId);
    const second = await run(soll.orgId);
    expect(second.posted).toBe(0);
    expect(await journalCount(soll.orgId)).toBe(before);
    expect((await verifyOrgChain(soll.orgId, "API")).valid).toBe(true);
  });

  it("bereits gebuchte Aufgabe wird nicht erneut gebucht (Einzelaufruf)", async () => {
    const inv = await mkPostingInvoice(soll, ISSUE);
    await run(soll.orgId);
    const t = await taskFor(soll.orgId, "INVOICE", inv.id);
    const before = await journalCount(soll.orgId);
    expect(await processPostingTask(soll.orgId, t!.id, { now: RUN })).toEqual({ kind: "DONE" });
    expect(await journalCount(soll.orgId)).toBe(before);
  });

  it("Skonto: Zahlung bucht das Skonto mit, die Skontozeile wird FOLDED_SKONTO übergangen", async () => {
    const inv = await mkPostingInvoice(soll, ISSUE, { skonto: true });
    const r = await pay(soll, inv.id, 11662, PAID, { applySkonto: true });
    await run(soll.orgId);
    const [e] = await entriesFor(soll.orgId, "PAYMENT", r.recorded.id);
    expect(sum(e.lines, "D")).toBe(11900);
    expect(e.lines).toContainEqual(expect.objectContaining({ accountNumber: accounts.SKONTO_GRANTED_19, side: "D", amountCents: 200 }));
    expect(e.lines).toContainEqual(expect.objectContaining({ accountNumber: accounts.VAT_OUT_19, side: "D", amountCents: 38, vatKz: "81", vatBaseCents: -200 }));
    expect(await taskFor(soll.orgId, "PAYMENT", r.skontoPayment!.id)).toMatchObject({ status: "SKIPPED", reasonCode: "FOLDED_SKONTO", journalEntryId: null });
    expect(await entriesFor(soll.orgId, "PAYMENT", r.skontoPayment!.id)).toHaveLength(0);

    // Volle Gegenbuchung: Gegenbuchung spiegelt Zahlung + Skonto, Skonto-Gegenbuchung übergangen.
    const rev = await reversePayment(r.recorded.id, { reason: "Rücklastschrift" }, { actor: "tester", orgId: soll.orgId, now: PAID });
    await run(soll.orgId);
    const [re] = await entriesFor(soll.orgId, "PAYMENT", rev.reversal.id);
    expect(re.lines).toContainEqual(expect.objectContaining({ accountNumber: accounts.SKONTO_GRANTED_19, side: "C", amountCents: 200 }));
    expect(sum(re.lines, "C")).toBe(11900);
    expect(await taskFor(soll.orgId, "PAYMENT", rev.skontoReversal!.id)).toMatchObject({ status: "SKIPPED", reasonCode: "FOLDED_SKONTO" });
  });

  it("Teilgutschrift mit Verrechnung: Gutschrift gebucht, Verrechnung CREDIT_OFFSET; Storno gebucht", async () => {
    const inv = await mkPostingInvoice(soll, ISSUE);
    await createPartialCreditNote(
      inv.id,
      { lines: [{ description: "Nachlass", quantityMilli: 1000, unit: "HUR", unitNetPriceCents: 2000, taxRate: 19, taxCategory: "S" }] },
      { orgId: soll.orgId, now: PAID, actor: "tester" },
    );
    const credit = await dbInternal.invoice.findFirstOrThrow({ where: { correctsInvoiceId: inv.id }, select: { id: true } });
    const offset = await dbInternal.payment.findFirstOrThrow({ where: { invoiceId: inv.id, method: "CREDIT_NOTE" }, select: { id: true } });
    await run(soll.orgId);
    const [ce] = await entriesFor(soll.orgId, "INVOICE", credit.id);
    expect(ce.lines).toContainEqual(expect.objectContaining({ accountNumber: accounts.RECEIVABLES, side: "C", amountCents: 2380 }));
    expect(await taskFor(soll.orgId, "PAYMENT", offset.id)).toMatchObject({ status: "SKIPPED", reasonCode: "CREDIT_OFFSET" });

    const other = await mkPostingInvoice(soll, ISSUE);
    await cancelInvoice(other.id, { orgId: soll.orgId, now: PAID });
    const storno = await dbInternal.invoice.findFirstOrThrow({ where: { correctsInvoiceId: other.id }, select: { id: true } });
    await run(soll.orgId);
    expect(await taskFor(soll.orgId, "INVOICE", storno.id)).toMatchObject({ status: "POSTED" });
  });
});

describe("Soll-Versteuerung: Abschlag und Schlussrechnung", () => {
  const vatKz81 = async (orgId: string) => {
    const rows = await dbInternal.journalLine.findMany({ where: { orgId, vatKz: "81" }, select: { vatBaseCents: true, entry: { select: { bookingDate: true } } } });
    return rows;
  };

  it("Abschlag unbezahlt ohne Kz 81, bezahlt Kz 81 im Zahlungsmonat, Schlussrechnung mit offenem Rest: Kz 81 gesamt = Auftragswert", async () => {
    const o = await mkPostingOrg({ year: 2428, taxation: "SOLL", name: "Abschlag Soll GmbH" });
    const acc = await systemAccounts(o.orgId);
    const quote = await createBusinessDocument(
      o.orgId,
      {
        kind: "ANGEBOT", customerId: o.customerId, taxScheme: "REGULAR", currency: "EUR",
        lines: [{ lineType: "ITEM", description: "Montage", quantityMilli: 1000, unit: "C62", unitNetPriceCents: 100000, taxRate: 19, taxCategory: "S", discountPermille: 0, discountCents: 0 }],
      },
      { now: ISSUE },
    );
    const dpDraft = await createDownpaymentInvoice(o.orgId, { sourceType: "QUOTE", sourceId: quote.id, mode: "PERCENT", permille: 300 }, { now: ISSUE });
    const dp = await finalizeInvoice(dpDraft.id, { now: ISSUE, actor: "tester" });
    await run(o.orgId);
    const [dpEntry] = await entriesFor(o.orgId, "INVOICE", dp.id);
    expect(dpEntry.lines).toContainEqual(expect.objectContaining({ accountNumber: acc.VAT_OUT_NOT_DUE_19, side: "C", amountCents: 5700, vatKz: null }));
    expect(await vatKz81(o.orgId)).toEqual([]);

    // Halbe Zahlung im April: Kz 81 = 15.000 im April.
    const p1 = await pay(o, dp.id, 17850, new Date("2428-04-08T10:00:00.000Z"));
    await run(o.orgId);
    const [t1] = await entriesFor(o.orgId, "TAX_TRANSFER", p1.recorded.id);
    expect(t1.lines).toContainEqual(expect.objectContaining({ accountNumber: acc.VAT_OUT_19, side: "C", amountCents: 2850, vatKz: "81", vatBaseCents: 15000 }));
    expect(t1.bookingDate.toISOString().slice(0, 7)).toBe("2428-04");

    // Schlussrechnung im Mai: Rest des Abschlags wird mit ihr fällig.
    const finAt = new Date("2428-05-04T10:00:00.000Z");
    const finDraft = await createFinalInvoice(o.orgId, { sourceType: "QUOTE", sourceId: quote.id }, { now: finAt });
    const fin = await finalizeInvoice(finDraft.id, { now: finAt, actor: "tester" });
    await run(o.orgId);
    expect(await taskFor(o.orgId, "INVOICE", fin.id)).toMatchObject({ status: "POSTED" });
    const [ft] = await entriesFor(o.orgId, "TAX_TRANSFER", fin.id);
    expect(ft.lines).toEqual([
      expect.objectContaining({ accountNumber: acc.VAT_OUT_NOT_DUE_19, side: "D", amountCents: 2850, settlesEntryId: dpEntry.id }),
      expect.objectContaining({ accountNumber: acc.VAT_OUT_19, side: "C", amountCents: 2850, vatKz: "81", vatBaseCents: 15000, settlesEntryId: dpEntry.id }),
    ]);
    const total = (await vatKz81(o.orgId)).reduce((sum, r) => sum + (r.vatBaseCents ?? 0), 0);
    expect(total).toBe(100000);

    // Restzahlung des Abschlags danach: keine weitere Umbuchung.
    const p2 = await pay(o, dp.id, 17850, new Date("2428-06-02T10:00:00.000Z"));
    await run(o.orgId);
    expect(await taskFor(o.orgId, "PAYMENT", p2.recorded.id)).toMatchObject({ status: "POSTED" });
    expect(await entriesFor(o.orgId, "TAX_TRANSFER", p2.recorded.id)).toHaveLength(0);
    expect((await vatKz81(o.orgId)).reduce((sum, r) => sum + (r.vatBaseCents ?? 0), 0)).toBe(100000);
    expect((await verifyOrgChain(o.orgId, "API")).valid).toBe(true);
  }, 60_000);
});

describe("Soll-Versteuerung: Abschlag nach der Schlussrechnung", () => {
  /** Angebot -> Abschlag 30 % (optional mit Skontobedingung) festgeschrieben, Schlussrechnung als Funktion. */
  async function dpSetup(o: PostingTestOrg, opts: { skonto?: boolean } = {}) {
    const quote = await createBusinessDocument(
      o.orgId,
      {
        kind: "ANGEBOT", customerId: o.customerId, taxScheme: "REGULAR", currency: "EUR",
        lines: [{ lineType: "ITEM", description: "Montage", quantityMilli: 1000, unit: "C62", unitNetPriceCents: 100000, taxRate: 19, taxCategory: "S", discountPermille: 0, discountCents: 0 }],
      },
      { now: ISSUE },
    );
    const dpDraft = await createDownpaymentInvoice(o.orgId, { sourceType: "QUOTE", sourceId: quote.id, mode: "PERCENT", permille: 300 }, { now: ISSUE });
    if (opts.skonto) await dbInternal.invoice.update({ where: { id: dpDraft.id }, data: { skonto1Permille: 20, skonto1Days: 30 }, select: { id: true } });
    const dp = await finalizeInvoice(dpDraft.id, { now: ISSUE, actor: "tester" });
    const final = async (at: Date) => {
      const d = await createFinalInvoice(o.orgId, { sourceType: "QUOTE", sourceId: quote.id }, { now: at });
      return finalizeInvoice(d.id, { now: at, actor: "tester" });
    };
    return { dp, final };
  }

  it("Abschlag vor dem Buchführungsbeginn bezahlt: Klärfall auch bei Soll", async () => {
    const o = await mkPostingOrg({ year: 2428, taxation: "SOLL", name: "Abschlag Vorkasse GmbH", start: "2428-03-01" });
    const { dp } = await dpSetup(o);
    const p = await pay(o, dp.id, 35700, new Date("2428-02-20T10:00:00.000Z"));
    await run(o.orgId);
    expect(await taskFor(o.orgId, "PAYMENT", p.recorded.id)).toMatchObject({ status: "BLOCKED", reasonCode: "MANUAL_REQUIRED", reasonText: expect.stringContaining("Zahlung vor, Rechnung nach dem Buchführungsbeginn") });
  });

  it("Rückbelastung einer Abschlagszahlung nach der Schlussrechnung: MANUAL_REQUIRED; vor der Schlussrechnung gebucht", async () => {
    const o = await mkPostingOrg({ year: 2428, taxation: "SOLL", name: "Abschlag Rueck GmbH" });
    // Vorher: Gegenbuchung vor der Schlussrechnung bucht normal (Rückumbuchung auf „nicht fällig“ ist dann richtig).
    const early = await dpSetup(o);
    const p0 = await pay(o, early.dp.id, early.dp.grossTotalCents, PAID);
    const r0 = await reversePayment(p0.recorded.id, { reason: "Rücklastschrift" }, { actor: "tester", orgId: o.orgId, now: new Date("2428-03-20T10:00:00.000Z") });
    await run(o.orgId);
    expect(await taskFor(o.orgId, "PAYMENT", r0.reversal.id)).toMatchObject({ status: "POSTED" });

    const { dp, final } = await dpSetup(o);
    const p1 = await pay(o, dp.id, dp.grossTotalCents, PAID);
    await final(new Date("2428-04-02T10:00:00.000Z"));
    const r1 = await reversePayment(p1.recorded.id, { reason: "Rücklastschrift" }, { actor: "tester", orgId: o.orgId, now: new Date("2428-04-10T10:00:00.000Z") });
    await run(o.orgId);
    expect(await taskFor(o.orgId, "PAYMENT", r1.reversal.id)).toMatchObject({
      status: "BLOCKED",
      reasonCode: "MANUAL_REQUIRED",
      reasonText: "Rückbelastung oder Skonto auf einen Abschlag, der in einer Schlussrechnung (Soll) abgerechnet ist, von Hand buchen",
    });
    expect(await entriesFor(o.orgId, "PAYMENT", r1.reversal.id)).toHaveLength(0);
  }, 60_000);

  it("Skonto auf eine Abschlagszahlung nach der Schlussrechnung: MANUAL_REQUIRED", async () => {
    const o = await mkPostingOrg({ year: 2428, taxation: "SOLL", name: "Abschlag Skonto GmbH" });
    const { dp, final } = await dpSetup(o, { skonto: true });
    await final(new Date("2428-03-03T10:00:00.000Z"));
    const net = dp.grossTotalCents - Math.round(dp.grossTotalCents * 0.02);
    const r = await pay(o, dp.id, net, PAID, { applySkonto: true });
    expect(r.skontoPayment).toBeTruthy();
    await run(o.orgId);
    expect(await taskFor(o.orgId, "PAYMENT", r.recorded.id)).toMatchObject({ status: "BLOCKED", reasonCode: "MANUAL_REQUIRED" });
    expect(await entriesFor(o.orgId, "PAYMENT", r.recorded.id)).toHaveLength(0);
  }, 60_000);
});

describe("Ist-Versteuerung", () => {
  it("bucht Rechnung (nicht fällig), Zahlung und Umbuchung; zweiter Lauf bucht nichts", async () => {
    const acc = await systemAccounts(ist.orgId);
    const inv = await mkPostingInvoice(ist, ISSUE);
    const p = await pay(ist, inv.id, inv.grossCents, PAID);
    await run(ist.orgId);
    const [ie] = await entriesFor(ist.orgId, "INVOICE", inv.id);
    expect(ie.lines).toContainEqual(expect.objectContaining({ accountNumber: acc.VAT_OUT_NOT_DUE_19, side: "C", amountCents: 1900, vatKz: null }));
    expect(await entriesFor(ist.orgId, "PAYMENT", p.recorded.id)).toHaveLength(1);
    const [tt] = await entriesFor(ist.orgId, "TAX_TRANSFER", p.recorded.id);
    expect(tt.lines).toEqual([
      expect.objectContaining({ accountNumber: acc.VAT_OUT_NOT_DUE_19, side: "D", amountCents: 1900, settlesEntryId: ie.id }),
      expect.objectContaining({ accountNumber: acc.VAT_OUT_19, side: "C", amountCents: 1900, vatKz: "81", vatBaseCents: 10000 }),
    ]);
    const before = await journalCount(ist.orgId);
    expect((await run(ist.orgId)).posted).toBe(0);
    expect(await journalCount(ist.orgId)).toBe(before);
  });

  it("Teil-Gegenbuchung bucht die Umsatzsteuer anteilig zurück, die Restgegenbuchung den Rest", async () => {
    const acc = await systemAccounts(ist.orgId);
    const inv = await mkPostingInvoice(ist, ISSUE);
    const p = await pay(ist, inv.id, inv.grossCents, PAID);
    await run(ist.orgId);
    const r1 = await reversePayment(p.recorded.id, { amountCents: 5950, reason: "Teilerstattung" }, { actor: "tester", orgId: ist.orgId, now: PAID });
    const r2 = await reversePayment(p.recorded.id, { reason: "Resterstattung" }, { actor: "tester", orgId: ist.orgId, now: PAID });
    await run(ist.orgId);
    const back = async (id: string) => (await entriesFor(ist.orgId, "TAX_TRANSFER", id))[0].lines.find((l) => l.accountNumber === acc.VAT_OUT_19)!;
    const b1 = await back(r1.reversal.id);
    const b2 = await back(r2.reversal.id);
    expect(b1).toMatchObject({ side: "D", amountCents: 950 });
    expect(b1.amountCents + b2.amountCents).toBe(1900);
    expect((b1.vatBaseCents ?? 0) + (b2.vatBaseCents ?? 0)).toBe(-10000);
  });
});

describe("Blockiert und Wiederholung", () => {
  it("fehlendes Erlöskonto: Rechnung BLOCKED, Zahlung DEPENDENCY; nach Zuordnung (ohne Bestätigung) beide POSTED", async () => {
    const o = await mkPostingOrg({ year: 2428, name: "Lauf Zuordnung GmbH" });
    await changeMapping(o.orgId, "REVENUE", "REGULAR|S|19", null, true);
    const inv = await mkPostingInvoice(o, ISSUE);
    const p = await pay(o, inv.id, inv.grossCents, PAID);
    const r = await run(o.orgId);
    expect(r).toMatchObject({ posted: 0, blocked: 2 });
    const it1 = await taskFor(o.orgId, "INVOICE", inv.id);
    expect(it1).toMatchObject({ status: "BLOCKED", reasonCode: "MISSING_MAPPING", attempts: 1 });
    expect(it1!.reasonText).toBe("Kontenzuordnung fehlt (REVENUE REGULAR|S|19)");
    expect(it1!.reasonText).not.toContain(inv.number);
    expect(await taskFor(o.orgId, "PAYMENT", p.recorded.id)).toMatchObject({ status: "BLOCKED", reasonCode: "DEPENDENCY" });

    // Ohne Änderung der Konfiguration kein neuer Versuch, nichts neu geschrieben.
    expect((await run(o.orgId)).blocked).toBe(0);
    expect(await taskFor(o.orgId, "INVOICE", inv.id)).toMatchObject({ status: "BLOCKED", attempts: 1 });
    expect(await taskFor(o.orgId, "PAYMENT", p.recorded.id)).toMatchObject({ status: "BLOCKED", attempts: 1 });

    await changeMapping(o.orgId, "REVENUE", "REGULAR|S|19", 8400, false);
    expect(await run(o.orgId)).toMatchObject({ posted: 2, blocked: 0, remaining: 0 });
    expect(await taskFor(o.orgId, "PAYMENT", p.recorded.id)).toMatchObject({ status: "POSTED", reasonCode: null, reasonText: null });
  });

  it("Altbestand: eine wegen fehlender Bestätigung blockierte Aufgabe bucht der nächste Lauf von selbst", async () => {
    const o = await mkPostingOrg({ year: 2428, name: "Lauf Altbestand GmbH" });
    const inv = await mkPostingInvoice(o, ISSUE);
    const t = await taskFor(o.orgId, "INVOICE", inv.id);
    await dbInternal.postingTask.update({ where: { id: t!.id }, data: { status: "BLOCKED", reasonCode: "MAPPING_UNCONFIRMED", reasonText: "Kontenzuordnung nicht bestätigt", attempts: 1 }, select: { id: true } });
    expect(await run(o.orgId)).toMatchObject({ posted: 1, blocked: 0 });
    expect(await taskFor(o.orgId, "INVOICE", inv.id)).toMatchObject({ status: "POSTED", reasonCode: null });
  });

  it("Konto fehlt im Kontenplan: UNKNOWN_ACCOUNT, fester Grundtext", async () => {
    const o = await mkPostingOrg({ year: 2428, name: "Lauf Konto GmbH" });
    await changeMapping(o.orgId, "REVENUE", "REGULAR|S|19", 8409, true);
    const inv = await mkPostingInvoice(o, ISSUE);
    await run(o.orgId);
    expect(await taskFor(o.orgId, "INVOICE", inv.id)).toMatchObject({ status: "BLOCKED", reasonCode: "UNKNOWN_ACCOUNT", reasonText: "Ein Konto der Buchung fehlt im Kontenplan" });
  });

  it("Zahlung im neuen Jahr ohne Geschäftsjahr: BLOCKED, nach Anlage des Jahres POSTED", async () => {
    const o = await mkPostingOrg({ year: 2428, name: "Lauf Jahr GmbH" });
    const inv = await mkPostingInvoice(o, new Date("2428-12-20T10:00:00.000Z"));
    const paidNext = new Date("2429-01-08T10:00:00.000Z");
    const p = await pay(o, inv.id, inv.grossCents, paidNext);
    await runPostingTasks({ orgId: o.orgId, now: paidNext });
    expect(await taskFor(o.orgId, "INVOICE", inv.id)).toMatchObject({ status: "POSTED" });
    expect(await taskFor(o.orgId, "PAYMENT", p.recorded.id)).toMatchObject({ status: "BLOCKED", reasonCode: "FISCAL_YEAR_MISSING" });
    await createFiscalYear(o.orgId, { year: 2429, taxation: "SOLL", completeness: "COMPLETE" }, "tester", { now: paidNext });
    await runPostingTasks({ orgId: o.orgId, now: paidNext });
    expect(await taskFor(o.orgId, "PAYMENT", p.recorded.id)).toMatchObject({ status: "POSTED" });
  });

  it("Ausnahme in einer Aufgabe: INTERNAL ohne Fehlermeldung, die übrigen werden gebucht", async () => {
    const o = await mkPostingOrg({ year: 2428, name: "Lauf Fehler GmbH" });
    const a = await mkPostingInvoice(o, ISSUE);
    const b = await mkPostingInvoice(o, ISSUE);
    failing.originIds.add(a.id);
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const r = await run(o.orgId);
      expect(r).toMatchObject({ posted: 1, blocked: 1 });
    } finally {
      failing.originIds.delete(a.id);
      spy.mockRestore();
    }
    const ta = await taskFor(o.orgId, "INVOICE", a.id);
    expect(ta).toMatchObject({ status: "BLOCKED", reasonCode: "INTERNAL" });
    expect(ta!.reasonText).not.toContain("Kunde");
    expect(await taskFor(o.orgId, "INVOICE", b.id)).toMatchObject({ status: "POSTED" });
    expect(await run(o.orgId)).toMatchObject({ posted: 0 }); // Wartezeit laeuft
    expect(await runLater(o.orgId)).toMatchObject({ posted: 1 });
    expect((await tasksOf(o.orgId)).every((t) => t.status === "POSTED")).toBe(true);
  });

  it("Reihenfolge: Rechnungen vor Zahlungen, auch wenn die Zahlungsaufgabe älter ist", async () => {
    const o = await mkPostingOrg({ year: 2428, name: "Lauf Reihenfolge GmbH" });
    const inv = await mkPostingInvoice(o, ISSUE);
    const p = await pay(o, inv.id, inv.grossCents, PAID);
    // Rechnungsaufgabe künstlich jünger als die Zahlungsaufgabe.
    const t = await taskFor(o.orgId, "INVOICE", inv.id);
    await dbInternal.postingTask.update({ where: { id: t!.id }, data: { createdAt: new Date("2999-01-01T00:00:00.000Z") } });
    expect(await run(o.orgId)).toMatchObject({ posted: 2, blocked: 0 });
    expect(await taskFor(o.orgId, "PAYMENT", p.recorded.id)).toMatchObject({ status: "POSTED" });
  });
});

describe("Budgets, Änderungsprüfung, Sonderfälle", () => {
  it("600 dauerhaft blockierte Aufgaben verdrängen weder eine neue Rechnung noch ihre Zahlung", async () => {
    const o = await mkPostingOrg({ year: 2428, name: "Lauf Verdraengung GmbH" });
    await dbInternal.postingTask.createMany({
      data: Array.from({ length: 600 }, (_, i) => ({
        orgId: o.orgId, origin: "INVOICE", originId: `alt-${o.orgId}-${i}`, status: "BLOCKED", reasonCode: "MANUAL_REQUIRED",
        reasonText: "Von Hand buchen", attempts: 1, createdBy: "test", createdAt: new Date("2000-01-01T00:00:00.000Z"),
      })),
    });
    const inv = await mkPostingInvoice(o, ISSUE);
    const p = await pay(o, inv.id, inv.grossCents, PAID);
    const r = await runPostingTasks({ orgId: o.orgId, now: RUN, limit: 2 });
    expect(await taskFor(o.orgId, "INVOICE", inv.id)).toMatchObject({ status: "POSTED" });
    expect(await taskFor(o.orgId, "PAYMENT", p.recorded.id)).toMatchObject({ status: "POSTED" });
    expect(r.posted).toBe(2);
    expect(r.blocked).toBeLessThanOrEqual(2);
    expect(r.blockedOpen).toBe(600);
  }, 60_000);

  it("dauerhaft blockiert: kein Versuch ohne Änderung, nach Änderung der Zuordnung genau ein Versuch ohne Neuschreiben des Grundes", async () => {
    const o = await mkPostingOrg({ year: 2428, name: "Lauf Aenderung GmbH" });
    await changeMapping(o.orgId, "REVENUE", "REGULAR|S|19", null, true);
    const inv = await mkPostingInvoice(o, ISSUE);
    await run(o.orgId);
    const t1 = await dbInternal.postingTask.findFirstOrThrow({ where: { orgId: o.orgId, originId: inv.id }, select: { attempts: true, reasonText: true, updatedAt: true } });
    expect(t1.attempts).toBe(1);
    await run(o.orgId);
    const t2 = await dbInternal.postingTask.findFirstOrThrow({ where: { orgId: o.orgId, originId: inv.id }, select: { attempts: true, updatedAt: true } });
    expect(t2).toEqual({ attempts: 1, updatedAt: t1.updatedAt });
    // Änderung, die den Grund nicht behebt (anderes Konto): ein Versuch, Code und Text bleiben.
    await changeMapping(o.orgId, "REVENUE", "REGULAR|S|7", 8300, true);
    await run(o.orgId);
    await run(o.orgId);
    expect(await taskFor(o.orgId, "INVOICE", inv.id)).toMatchObject({ status: "BLOCKED", reasonCode: "MISSING_MAPPING", reasonText: t1.reasonText, attempts: 2 });
  });

  it("Ist: Gegenbuchungen außer der Reihe (erste scheitert, zweite zuerst gebucht) ergeben zusammen genau die umgebuchte Steuer", async () => {
    const acc = await systemAccounts(ist.orgId);
    const inv = await mkPostingInvoice(ist, ISSUE);
    const p = await pay(ist, inv.id, inv.grossCents, PAID);
    await run(ist.orgId);
    const r1 = await reversePayment(p.recorded.id, { amountCents: 5950, reason: "Teilerstattung" }, { actor: "tester", orgId: ist.orgId, now: PAID });
    const r2 = await reversePayment(p.recorded.id, { reason: "Resterstattung" }, { actor: "tester", orgId: ist.orgId, now: PAID });
    failing.originIds.add(r1.reversal.id);
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      await run(ist.orgId);
    } finally {
      failing.originIds.delete(r1.reversal.id);
      spy.mockRestore();
    }
    expect(await taskFor(ist.orgId, "PAYMENT", r1.reversal.id)).toMatchObject({ status: "BLOCKED", reasonCode: "INTERNAL" });
    expect(await taskFor(ist.orgId, "PAYMENT", r2.reversal.id)).toMatchObject({ status: "POSTED" });
    await runLater(ist.orgId);
    expect(await taskFor(ist.orgId, "PAYMENT", r1.reversal.id)).toMatchObject({ status: "POSTED" });
    const back = async (id: string) => (await entriesFor(ist.orgId, "TAX_TRANSFER", id)).flatMap((e) => e.lines).filter((l) => l.accountNumber === acc.VAT_OUT_19);
    const lines = [...(await back(r1.reversal.id)), ...(await back(r2.reversal.id))];
    expect(lines.every((l) => l.side === "D")).toBe(true);
    expect(lines.reduce((s, l) => s + l.amountCents, 0)).toBe(1900);
    expect(lines.reduce((s, l) => s + (l.vatBaseCents ?? 0), 0)).toBe(-10000);
  });

  it("vor dem Buchführungsbeginn: Rechnung und Zahlung SKIPPED, Zahlung danach auf alte Rechnung PRE_START_INVOICE, Journal-Fehler BEFORE_START -> SKIPPED", async () => {
    const o = await mkPostingOrg({ year: 2428, name: "Lauf Beginn GmbH", start: "2428-03-01" });
    const early = new Date("2428-02-10T10:00:00.000Z");
    const a = await mkPostingInvoice(o, early);
    const pa = await pay(o, a.id, 5000, new Date("2428-02-20T10:00:00.000Z"));
    const pb = await pay(o, a.id, 6900, PAID);
    const c = await mkPostingInvoice(o, ISSUE);
    failing.beforeStart.add(c.id);
    try {
      await run(o.orgId);
    } finally {
      failing.beforeStart.delete(c.id);
    }
    expect(await taskFor(o.orgId, "INVOICE", a.id)).toMatchObject({ status: "SKIPPED", reasonCode: "BEFORE_START" });
    expect(await taskFor(o.orgId, "PAYMENT", pa.recorded.id)).toMatchObject({ status: "SKIPPED", reasonCode: "BEFORE_START" });
    expect(await taskFor(o.orgId, "PAYMENT", pb.recorded.id)).toMatchObject({ status: "BLOCKED", reasonCode: "PRE_START_INVOICE" });
    expect(await taskFor(o.orgId, "INVOICE", c.id)).toMatchObject({ status: "SKIPPED", reasonCode: "BEFORE_START", reasonText: "Vor dem Buchführungsbeginn, wird nicht gebucht" });
    expect(await entriesFor(o.orgId, "INVOICE", a.id)).toHaveLength(0);
  });

  it("Zahlung vor, Rechnung nach dem Beginn: Klärfall, solange die Umsatzsteuer auf „nicht fällig“ steht; sonst übergangen", async () => {
    const vorkasse = new Date("2428-02-20T10:00:00.000Z");
    const start = "2428-03-01";
    const [i, s] = await Promise.all([mkPostingOrg({ year: 2428, taxation: "IST", name: "Vorkasse Ist GmbH", start }), mkPostingOrg({ year: 2428, taxation: "SOLL", name: "Vorkasse Soll GmbH", start })]);
    const inv = await mkPostingInvoice(i, ISSUE);
    const p = await pay(i, inv.id, inv.grossCents, vorkasse);
    // Zurückgebuchte Vorkasse: nichts vereinnahmt, kein Klärfall.
    const back = await mkPostingInvoice(i, ISSUE);
    const bp = await pay(i, back.id, back.grossCents, vorkasse);
    const br = await reversePayment(bp.recorded.id, { reason: "Rücklastschrift" }, { actor: "tester", orgId: i.orgId, now: vorkasse });
    const sollInv = await mkPostingInvoice(s, ISSUE);
    const sp = await pay(s, sollInv.id, sollInv.grossCents, vorkasse);
    await run(i.orgId);
    await run(s.orgId);

    const task = await taskFor(i.orgId, "PAYMENT", p.recorded.id);
    expect(task).toMatchObject({ status: "BLOCKED", reasonCode: "MANUAL_REQUIRED", reasonText: expect.stringContaining("Zahlung vor, Rechnung nach dem Buchführungsbeginn") });
    for (const [o, id] of [[i, bp.recorded.id], [i, br.reversal.id], [s, sp.recorded.id]] as const) expect(await taskFor(o.orgId, "PAYMENT", id)).toMatchObject({ status: "SKIPPED", reasonCode: "BEFORE_START" });

    // Der Monat der Rechnung lässt sich erst nach der Klärung schließen.
    const later = { now: new Date("2428-04-10T10:00:00.000Z") };
    await expect(closePeriod(i.orgId, 2428, 3, "tester", later)).rejects.toMatchObject({ code: "PERIOD_OPEN_TASKS" });
    const acc = await systemAccounts(i.orgId);
    const [entry] = await entriesFor(i.orgId, "INVOICE", inv.id);
    await resolveManually(
      i.orgId,
      task!.id,
      {
        reason: "Vorkasse, Steuer mit der Rechnung angemeldet",
        date: "2428-03-02",
        lines: [
          { accountNumber: acc.VAT_OUT_NOT_DUE_19, side: "D", amountCents: 1900, taxCode: "UST19", settlesEntryId: entry.id },
          { accountNumber: acc.VAT_OUT_19, side: "C", amountCents: 1900, taxCode: "UST19", vatBaseCents: 10000, settlesEntryId: entry.id },
        ],
      },
      "tester",
      later,
    );
    expect(await taskFor(i.orgId, "PAYMENT", p.recorded.id)).toMatchObject({ status: "POSTED" });
    expect((await entriesFor(i.orgId, "PAYMENT", p.recorded.id))[0].lines).toContainEqual(expect.objectContaining({ vatKz: "81", vatBaseCents: 10000 }));
    await closePeriod(i.orgId, 2428, 3, "tester", later);
  });

  it("Ist: vorhandene Zahlungsbuchung ohne Umbuchung (Fremdpfad) gilt nicht als erledigt", async () => {
    const inv = await mkPostingInvoice(ist, ISSUE);
    await run(ist.orgId);
    const p = await pay(ist, inv.id, inv.grossCents, PAID);
    await dbInternal.$transaction(async (tx) => {
      const env = await loadPostingEnvironment(tx, ist.orgId);
      const plan = await planPaymentTask(tx, ist.orgId, p.recorded.id, env);
      if (!("entries" in plan)) throw new Error("Plan erwartet");
      expect(plan.entries).toHaveLength(2);
      await writeJournalEntryWithinTx(tx, ist.orgId, plan.entries[0], { actor: "fremd", now: RUN });
    });
    await run(ist.orgId);
    expect(await taskFor(ist.orgId, "PAYMENT", p.recorded.id)).toMatchObject({
      status: "BLOCKED", reasonCode: "MANUAL_REQUIRED", reasonText: "Zahlung bereits gebucht, Umbuchung der Umsatzsteuer fehlt, von Hand klären",
    });
    expect(await entriesFor(ist.orgId, "PAYMENT", p.recorded.id)).toHaveLength(1);
  });
});

describe("Geschlossene Periode", () => {
  it.each([
    ["Soll", "SOLL" as const],
    ["Ist (mit Umbuchung)", "IST" as const],
  ])("%s: Zahlung im geschlossenen Monat PERIOD_CLOSED, nach Ausweichdatum gebucht (Belegdatum unveraendert) (Zuruecksetzen per Hilfsfunktion)", async (_n, taxation) => {
    const o = await mkPostingOrg({ year: 2428, taxation, name: `Lauf Periode ${taxation} GmbH` });
    const inv = await mkPostingInvoice(o, new Date("2428-01-03T10:00:00.000Z"));
    await run(o.orgId);
    await closePeriod(o.orgId, 2428, 1, "tester", { now: new Date("2428-02-10T10:00:00.000Z") });
    const paidAt = new Date("2428-01-20T10:00:00.000Z");
    const p = await pay(o, inv.id, inv.grossCents, paidAt);
    await runPostingTasks({ orgId: o.orgId, now: RUN });
    expect(await taskFor(o.orgId, "PAYMENT", p.recorded.id)).toMatchObject({
      status: "BLOCKED", reasonCode: "PERIOD_CLOSED", reasonText: "Monat geschlossen: wieder öffnen oder im nächsten offenen Monat buchen",
    });
    expect(await entriesFor(o.orgId, "PAYMENT", p.recorded.id)).toHaveLength(0);

    const override = new Date("2428-01-31T23:00:00.000Z"); // 1. Februar, Berlin
    const tk = await taskFor(o.orgId, "PAYMENT", p.recorded.id);
    expect(await dbInternal.$transaction((tx) => resetPostingTaskWithinTx(tx, o.orgId, tk!.id, { bookingDateOverride: override }))).toBe(true);
    expect(await dbInternal.postingTask.findUniqueOrThrow({ where: { id: tk!.id }, select: { status: true, attempts: true, retryAfter: true, reasonCode: true, bookingDateOverride: true } })).toEqual({
      status: "PENDING", attempts: 0, retryAfter: null, reasonCode: null, bookingDateOverride: override,
    });
    await runPostingTasks({ orgId: o.orgId, now: RUN });
    expect(await taskFor(o.orgId, "PAYMENT", p.recorded.id)).toMatchObject({ status: "POSTED" });
    const [pe] = await entriesFor(o.orgId, "PAYMENT", p.recorded.id);
    expect(pe.bookingDate.toISOString()).toBe(override.toISOString());
    if (taxation === "IST") {
      const [tt] = await entriesFor(o.orgId, "TAX_TRANSFER", p.recorded.id);
      expect(tt.bookingDate.toISOString()).toBe(override.toISOString());
    }
    const stored = await dbInternal.journalEntry.findFirstOrThrow({ where: { orgId: o.orgId, origin: "PAYMENT", originId: p.recorded.id }, select: { documentDate: true } });
    expect(stored.documentDate.getTime()).toBeLessThan(override.getTime());
  }, 60_000);
});

describe("Periode wieder geöffnet", () => {
  it("blockierte Zahlung wird nach Wiedereröffnung des Monats ohne Zutun versucht und mit Originaldatum gebucht", async () => {
    const o = await mkPostingOrg({ year: 2428, name: "Lauf Wiedereroeffnung GmbH" });
    const inv = await mkPostingInvoice(o, new Date("2428-01-03T10:00:00.000Z"));
    await run(o.orgId);
    await closePeriod(o.orgId, 2428, 1, "tester", { now: new Date("2428-02-10T10:00:00.000Z") });
    const p = await pay(o, inv.id, inv.grossCents, new Date("2428-01-20T10:00:00.000Z"));
    await run(o.orgId);
    expect(await taskFor(o.orgId, "PAYMENT", p.recorded.id)).toMatchObject({ status: "BLOCKED", reasonCode: "PERIOD_CLOSED", attempts: 1 });
    await run(o.orgId); // keine Aenderung: kein Versuch
    expect((await taskFor(o.orgId, "PAYMENT", p.recorded.id))!.attempts).toBe(1);

    await new Promise((r) => setTimeout(r, 20));
    await reopenPeriod(o.orgId, 2428, 1, { reason: "Nachbuchung", supplement: false }, "tester", { now: new Date("2428-02-11T10:00:00.000Z") });
    await run(o.orgId);
    expect(await taskFor(o.orgId, "PAYMENT", p.recorded.id)).toMatchObject({ status: "POSTED" });
    const [pe] = await entriesFor(o.orgId, "PAYMENT", p.recorded.id);
    expect(pe.bookingDate.toISOString().slice(0, 7)).toBe("2428-01");
  }, 60_000);

  it("Hilfsfunktion: erledigte Aufgaben und fremde Firmen bleiben unberuehrt", async () => {
    const o = await mkPostingOrg({ year: 2428, name: "Lauf Zuruecksetzen GmbH" });
    const inv = await mkPostingInvoice(o, ISSUE);
    await run(o.orgId);
    const t = await taskFor(o.orgId, "INVOICE", inv.id);
    expect(await dbInternal.$transaction((tx) => resetPostingTaskWithinTx(tx, o.orgId, t!.id))).toBe(false);
    expect(await dbInternal.$transaction((tx) => resetPostingTaskWithinTx(tx, "andere-firma", t!.id))).toBe(false);
    expect(await taskFor(o.orgId, "INVOICE", inv.id)).toMatchObject({ status: "POSTED" });
  }, 60_000);
});
