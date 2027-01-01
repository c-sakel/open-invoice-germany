/**
 * Oberfläche Kasse, Geldkonten und Bankregeln: Kern der Actions (feste Texte, Idempotenz, Autobuchung nur mit Bestätigung),
 * Sitzungs- und Ursprungsprüfung der Actions. Testjahr 2473.
 */
import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { dbInternal } from "@/lib/db";
import {
  addCashEntryCore,
  archiveBankRuleCore,
  archiveCashBookCore,
  countCashCore,
  createBankRuleCore,
  createCashBookCore,
  missingReceiptsCountCore,
  reverseCashEntryCore,
  setLedgerIbanCore,
  setRuleAutoBookCore,
  updateBankRuleCore,
} from "@/components/accounting/bank-cash-core";
import { listCashReceiptOptions } from "@/domain/accounting/cash/receipt-options";
import { createManualEntry } from "@/domain/accounting/manual-entry";
import { mkBankAccountingOrg, mkMoneyAccount, TEST_IBANS, type BankAccountingOrg } from "../helpers/bank-accounting";

vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ host: "localhost:3000" }) }));
vi.mock("@/lib/auth/server", () => ({ getCurrentUserId: async () => null }));

const NOW = new Date("2473-06-01T08:00:00.000Z");
const opts = { now: NOW };
const ACTOR = "tester";
const key = () => `k-${randomUUID()}`;

let o: BankAccountingOrg;
let off: BankAccountingOrg;
let other: BankAccountingOrg;
let book: string;

const entry = (cashBookId: string, date: string, direction: "IN" | "OUT", amountCents: number, categoryKey: string, extra: Record<string, unknown> = {}) => ({
  cashBookId,
  date,
  direction,
  amountCents,
  categoryKey,
  text: "Kassenbuchung Muster",
  idempotencyKey: key(),
  ...extra,
});

beforeAll(async () => {
  o = await mkBankAccountingOrg({ year: 2473, name: "Kasse UI Haupt" });
  off = await mkBankAccountingOrg({ year: 2473, name: "Kasse UI Aus", enabled: false });
  other = await mkBankAccountingOrg({ year: 2473, name: "Kasse UI Fremd" });
  const r = await createCashBookCore(o.orgId, ACTOR, { name: "Ladenkasse" }, opts);
  if (!r.ok) throw new Error(r.error);
  book = r.data.id;
}, 120_000);

describe("Actions verlangen eine Sitzung", () => {
  it("jede Action ohne Sitzung abgewiesen, keine Schreibwirkung", async () => {
    const c = await import("@/app/actions/accounting-cash");
    const b = await import("@/app/actions/accounting-bank-settings");
    const before = await dbInternal.journalEntry.count({ where: { orgId: o.orgId } });
    const calls = [
      c.createCashBookAction({ name: "X" }),
      c.archiveCashBookAction({ cashBookId: book }),
      c.addCashEntryAction({}),
      c.reverseCashEntryAction({}),
      c.countCashAction({}),
      c.loadMissingReceiptsCountAction(),
      b.setLedgerIbanAction({}),
      b.createBankRuleAction({}),
      b.updateBankRuleAction({}),
      b.archiveBankRuleAction({}),
      b.setRuleAutoBookAction({}),
    ];
    for (const call of calls) await expect(call).rejects.toThrow("Nicht angemeldet.");
    expect(await dbInternal.journalEntry.count({ where: { orgId: o.orgId } })).toBe(before);
  });

  it("fremder Ursprung wird mit festem Text abgewiesen (Zähler: 0)", async () => {
    const h = await import("next/headers");
    const spy = vi.spyOn(h, "headers").mockResolvedValue(new Headers({ host: "localhost:3000", "sec-fetch-site": "cross-site" }) as unknown as Awaited<ReturnType<typeof h.headers>>);
    const c = await import("@/app/actions/accounting-cash");
    const b = await import("@/app/actions/accounting-bank-settings");
    expect(await c.addCashEntryAction({})).toEqual({ ok: false, error: "Anfrage nicht zulässig." });
    expect(await c.createCashBookAction({ name: "Fremd" })).toEqual({ ok: false, error: "Anfrage nicht zulässig." });
    expect(await b.setRuleAutoBookAction({})).toEqual({ ok: false, error: "Anfrage nicht zulässig." });
    expect(await b.setLedgerIbanAction({})).toEqual({ ok: false, error: "Anfrage nicht zulässig." });
    expect(await c.loadMissingReceiptsCountAction()).toEqual({ enabled: false, count: 0 });
    spy.mockRestore();
  });
});

describe("Kasse: Eintrag, Storno, Zählung", () => {
  it("Einnahme und Ausgabe; negativer Bestand mit Tag im Text; Doppelabsenden = ein Eintrag", async () => {
    const same = entry(book, "2473-03-01", "IN", 10_000, "PRIVATEINLAGE");
    const a = await addCashEntryCore(o.orgId, ACTOR, same, opts);
    const again = await addCashEntryCore(o.orgId, ACTOR, same, opts);
    expect(a).toMatchObject({ ok: true, data: { seq: 1, date: "2473-03-01", replayed: false } });
    expect(again).toMatchObject({ ok: true, data: { seq: 1, replayed: true } });
    expect(await dbInternal.cashEntry.count({ where: { orgId: o.orgId, cashBookId: book } })).toBe(1);

    expect(await addCashEntryCore(o.orgId, ACTOR, entry(book, "2473-03-02", "OUT", 20_000, "PRIVATENTNAHME"), opts)).toEqual({
      ok: false,
      error: "So viel Geld war am 02.03.2473 laut Kassenbuch nicht in der Kasse. Prüf den Betrag und ob vorher eine Einnahme fehlt.",
    });
    expect(await addCashEntryCore(o.orgId, ACTOR, entry(book, "2473-03-02", "OUT", 2_500, "PRIVATENTNAHME"), opts)).toMatchObject({ ok: true, data: { seq: 2 } });
  });

  it("ungültige Eingabe: Zod-Text; Zukunftsdatum; fremdes Kassenbuch", async () => {
    expect(await addCashEntryCore(o.orgId, ACTOR, { ...entry(book, "2473-03-02", "IN", 0, "PRIVATEINLAGE") }, opts)).toEqual({ ok: false, error: "Betrag: ganze Cent von 1 bis 21474836,47 EUR" });
    expect(await addCashEntryCore(o.orgId, ACTOR, entry(book, "2473-06-05", "IN", 100, "PRIVATEINLAGE"), opts)).toEqual({ ok: false, error: "Das Buchungsdatum muss zwischen Belegdatum und morgen liegen." });
    expect(await addCashEntryCore(other.orgId, ACTOR, entry(book, "2473-03-02", "IN", 100, "PRIVATEINLAGE"), opts)).toEqual({ ok: false, error: "Der Eintrag wurde nicht gefunden." });
  });

  it("Storno mit Grund erzeugt Gegeneintrag; doppelt abgewiesen; Wiederholung = Replay", async () => {
    const e = await addCashEntryCore(o.orgId, ACTOR, entry(book, "2473-03-03", "IN", 1_000, "PRIVATEINLAGE"), opts);
    if (!e.ok) throw new Error(e.error);
    expect(await reverseCashEntryCore(o.orgId, ACTOR, { cashEntryId: e.data.id, reason: "kurz", idempotencyKey: key() }, opts)).toEqual({ ok: false, error: "Begründung: 10 bis 500 Zeichen" });
    const k = key();
    const r = await reverseCashEntryCore(o.orgId, ACTOR, { cashEntryId: e.data.id, reason: "Falsch erfasst, Storno", idempotencyKey: k }, opts);
    expect(r).toMatchObject({ ok: true, data: { replayed: false } });
    expect(await reverseCashEntryCore(o.orgId, ACTOR, { cashEntryId: e.data.id, reason: "Falsch erfasst, Storno", idempotencyKey: k }, opts)).toMatchObject({ ok: true, data: { replayed: true } });
    expect(await reverseCashEntryCore(o.orgId, ACTOR, { cashEntryId: e.data.id, reason: "Falsch erfasst, nochmal", idempotencyKey: key() }, opts)).toEqual({
      ok: false,
      error: "Die Buchung ist bereits gegengebucht.",
    });
  });

  it("Zählung: Differenz braucht Kategorie; Differenz wird ohne Steuer gebucht", async () => {
    const acc = await mkMoneyAccount(o.orgId, 1040, null);
    const b = await createCashBookCore(o.orgId, ACTOR, { name: "Zählkasse", accountNumber: acc }, opts);
    if (!b.ok) throw new Error(b.error);
    expect(await addCashEntryCore(o.orgId, ACTOR, entry(b.data.id, "2473-04-01", "IN", 10_000, "PRIVATEINLAGE"), opts)).toMatchObject({ ok: true });
    expect(await countCashCore(o.orgId, ACTOR, { cashBookId: b.data.id, date: "2473-04-02", countedCents: 9_500, idempotencyKey: key() }, opts)).toEqual({
      ok: false,
      error: "Für die Kassendifferenz ist eine Kategorie erforderlich.",
    });
    const k = key();
    const c = await countCashCore(o.orgId, ACTOR, { cashBookId: b.data.id, date: "2473-04-02", countedCents: 9_500, differenceCategoryKey: "BUEROBEDARF", idempotencyKey: k }, opts);
    expect(c).toMatchObject({ ok: true, data: { bookBalanceCents: 10_000, countedCents: 9_500, differenceCents: -500, replayed: false } });
    expect(await countCashCore(o.orgId, ACTOR, { cashBookId: b.data.id, date: "2473-04-02", countedCents: 9_500, differenceCategoryKey: "BUEROBEDARF", idempotencyKey: k }, opts)).toMatchObject({ ok: true, data: { replayed: true } });
    const diff = await dbInternal.cashEntry.findFirstOrThrow({ where: { orgId: o.orgId, cashBookId: b.data.id, kind: "COUNT_DIFF" }, select: { taxCode: true, journalEntryId: true } });
    expect(diff.taxCode).toBeNull();
    const lines = await dbInternal.journalLine.findMany({ where: { entryId: diff.journalEntryId }, select: { accountNumber: true, taxCode: true } });
    expect(lines.every((l) => l.taxCode === null)).toBe(true);
  });

  it("Archivieren: Bestand ≠ 0 mit festem Text, bei 0 möglich; Kasse und Zähler bei ausgeschalteter Buchhaltung gesperrt", async () => {
    const acc = await mkMoneyAccount(o.orgId, 1050, null);
    const b = await createCashBookCore(o.orgId, ACTOR, { name: "Archiv UI", accountNumber: acc }, opts);
    if (!b.ok) throw new Error(b.error);
    await addCashEntryCore(o.orgId, ACTOR, entry(b.data.id, "2473-04-01", "IN", 500, "PRIVATEINLAGE"), opts);
    const blocked = await archiveCashBookCore(o.orgId, ACTOR, { cashBookId: b.data.id }, opts);
    expect(blocked).toMatchObject({ ok: false });
    expect(blocked.ok ? "" : blocked.error).toMatch(/Bestand 0,00 EUR/);
    await addCashEntryCore(o.orgId, ACTOR, entry(b.data.id, "2473-04-02", "OUT", 500, "PRIVATENTNAHME"), opts);
    expect(await archiveCashBookCore(o.orgId, ACTOR, { cashBookId: b.data.id }, opts)).toEqual({ ok: true, data: { changed: true } });

    expect(await createCashBookCore(off.orgId, ACTOR, { name: "Aus" }, opts)).toEqual({ ok: false, error: "Die Buchhaltung ist nicht eingeschaltet." });
    expect(await missingReceiptsCountCore(off.orgId, opts)).toEqual({ enabled: false, count: 0 });
    expect(await missingReceiptsCountCore(o.orgId, opts)).toMatchObject({ enabled: true });
  });

  it("Kassenbuch auf abweichendem Kassenkonto: fester Text CASH_ACCOUNT_MISMATCH", async () => {
    await dbInternal.datevSettings.update({ where: { orgId: other.orgId }, data: { cashAccount: 1010 }, select: { orgId: true } });
    const r = await createCashBookCore(other.orgId, ACTOR, { name: "Abweichend", accountNumber: 1000 }, opts);
    expect(r.ok ? "" : r.error).toMatch(/DATEV/);
  });
});

async function mkReceipt(orgId: string, grossCents: number, docType: string, status = "NEW"): Promise<string> {
  const r = await dbInternal.incomingInvoice.create({
    data: {
      orgId, receivedAt: NOW, channel: "UPLOAD", originalFileName: "q.pdf", originalMime: "application/pdf", originalSize: 1,
      originalSha256: randomUUID().replace(/-/g, "").padEnd(64, "a"), originalPath: "x/q.pdf", kind: "OTHER", createdBy: "t",
      docType, status, issueDate: new Date("2473-03-01T00:00:00.000Z"), currency: "EUR", grossCents, number: "Q-UI",
    },
    select: { id: true },
  });
  return r.id;
}

describe("Kasse: Belegauswahl", () => {
  it("listet nur verknüpfbare Belege der Firma; ein gewählter Beleg landet am Eintrag und fällt aus der Auswahl", async () => {
    const out = await mkReceipt(o.orgId, 4_200, "RECEIPT");
    const credit = await mkReceipt(o.orgId, 900, "CREDIT_NOTE");
    const rejected = await mkReceipt(o.orgId, 100, "RECEIPT", "REJECTED");
    const other_ = await mkReceipt(other.orgId, 4_200, "RECEIPT");
    const list = await listCashReceiptOptions(o.orgId);
    const ids = list.map((r) => r.id);
    expect(ids).toContain(out);
    expect(ids).toContain(credit);
    expect(ids).not.toContain(rejected);
    expect(ids).not.toContain(other_);
    expect(list.find((r) => r.id === out)).toMatchObject({ grossCents: 4_200, direction: "OUT" });
    expect(list.find((r) => r.id === credit)).toMatchObject({ direction: "IN" });

    const need = await addCashEntryCore(o.orgId, ACTOR, entry(book, "2473-03-05", "IN", 50_000, "PRIVATEINLAGE"), opts);
    expect(need.ok).toBe(true);
    const e = await addCashEntryCore(o.orgId, ACTOR, entry(book, "2473-03-06", "OUT", 4_200, "BUEROBEDARF", { receiptId: out }), opts);
    expect(e.ok).toBe(true);
    const linked = await dbInternal.incomingInvoice.findUniqueOrThrow({ where: { id: out }, select: { bookedEntryId: true, bookingMode: true } });
    expect(linked.bookedEntryId).not.toBeNull();
    expect(linked.bookingMode).toBe("CASH");
    expect((await listCashReceiptOptions(o.orgId)).map((r) => r.id)).not.toContain(out);
    expect(await addCashEntryCore(o.orgId, ACTOR, entry(book, "2473-03-06", "OUT", 4_100, "BUEROBEDARF", { receiptId: credit }), opts)).toMatchObject({ ok: false });
  });
});

describe("Geldkonten: IBAN", () => {
  it("ohne Bestätigung abgewiesen; setzen; Wiederholung unverändert; doppelte IBAN; gesperrt nach Buchung", async () => {
    const acc = await mkMoneyAccount(o.orgId, 1290, null);
    expect(await setLedgerIbanCore(o.orgId, ACTOR, { accountNumber: acc, iban: TEST_IBANS.B }, opts)).toEqual({ ok: false, error: "Bestätigung erforderlich" });
    expect(await setLedgerIbanCore(o.orgId, ACTOR, { accountNumber: acc, iban: TEST_IBANS.B, confirm: false }, opts)).toEqual({ ok: false, error: "Bestätigung erforderlich" });
    const set = await setLedgerIbanCore(o.orgId, ACTOR, { accountNumber: acc, iban: TEST_IBANS.B, confirm: true }, opts);
    expect(set).toMatchObject({ ok: true, data: { changed: true } });
    expect(JSON.stringify(set)).not.toContain(TEST_IBANS.B);
    expect(await setLedgerIbanCore(o.orgId, ACTOR, { accountNumber: acc, iban: TEST_IBANS.B, confirm: true }, opts)).toMatchObject({ ok: true, data: { changed: false } });
    expect(await setLedgerIbanCore(o.orgId, ACTOR, { accountNumber: acc, iban: "DE00", confirm: true }, opts)).toEqual({ ok: false, error: "IBAN: ungültig" });
    const acc2 = await mkMoneyAccount(o.orgId, 1291, null);
    expect(await setLedgerIbanCore(o.orgId, ACTOR, { accountNumber: acc2, iban: TEST_IBANS.B, confirm: true }, opts)).toEqual({ ok: false, error: "Die IBAN ist bereits einem anderen Konto zugeordnet." });
    // Nach der ersten Buchung auf dem Konto ist die IBAN gesperrt.
    await createManualEntry(
      o.orgId,
      { mode: "CATEGORY", categoryKey: "PRIVATEINLAGE", flow: "IN", grossCents: 1_000, moneyAccountNumber: acc, date: "2473-02-01", text: "Einlage Muster", reason: "Anfangseinlage für den Test", idempotencyKey: key() },
      ACTOR,
      opts,
    );
    expect(await setLedgerIbanCore(o.orgId, ACTOR, { accountNumber: acc, iban: TEST_IBANS.C, confirm: true }, opts)).toEqual({
      ok: false,
      error: "Die IBAN des Kontos ist gesperrt, weil bereits Bankumsätze darauf zugeordnet sind.",
    });
  });
});

describe("Bankregeln und Autobuchung", () => {
  const rule = (extra: Record<string, unknown> = {}) => ({ name: "Kontoführung", direction: "DBIT", textContains: "Kontoführung", categoryKey: "VERPFLEGUNGSMEHRAUFWAND", idempotencyKey: key(), ...extra });

  it("anlegen ignoriert Autobuchungsfelder; ändern; archivieren", async () => {
    const c = await createBankRuleCore(o.orgId, ACTOR, rule({ autoBook: true, autoBookMaxCents: 100 }), opts);
    if (!c.ok) throw new Error(c.error);
    const row = await dbInternal.bankRule.findUniqueOrThrow({ where: { id: c.data.id }, select: { autoBook: true, autoBookMaxCents: true } });
    expect(row).toEqual({ autoBook: false, autoBookMaxCents: null });
    expect(await updateBankRuleCore(o.orgId, ACTOR, { ruleId: c.data.id, name: "Kontoführung neu", priority: 20, idempotencyKey: key() }, opts)).toMatchObject({ ok: true, data: { changed: true } });
    expect(await updateBankRuleCore(o.orgId, ACTOR, { ruleId: c.data.id, autoBook: true, idempotencyKey: key() }, opts)).toMatchObject({ ok: true, data: { changed: false } });
    expect((await dbInternal.bankRule.findUniqueOrThrow({ where: { id: c.data.id }, select: { autoBook: true } })).autoBook).toBe(false);
    expect(await archiveBankRuleCore(o.orgId, ACTOR, { ruleId: c.data.id }, opts)).toEqual({ ok: true, data: { changed: true } });
    expect(await archiveBankRuleCore(other.orgId, ACTOR, { ruleId: c.data.id }, opts)).toEqual({ ok: false, error: "Der Eintrag wurde nicht gefunden." });
  });

  it("Autobuchung nur mit Bestätigung und Obergrenze; Belegpflicht-Kategorie nicht zulässig; Ausschalten", async () => {
    const c = await createBankRuleCore(o.orgId, ACTOR, rule(), opts);
    if (!c.ok) throw new Error(c.error);
    const id = c.data.id;
    expect(await setRuleAutoBookCore(o.orgId, ACTOR, { ruleId: id, enabled: true, maxCents: 1_000 }, opts)).toEqual({ ok: false, error: "Bestätigung erforderlich" });
    expect(await setRuleAutoBookCore(o.orgId, ACTOR, { ruleId: id, enabled: true, maxCents: 1_000, confirm: false }, opts)).toEqual({ ok: false, error: "Bestätigung erforderlich" });
    expect((await dbInternal.bankRule.findUniqueOrThrow({ where: { id }, select: { autoBook: true } })).autoBook).toBe(false);
    const noMax = await setRuleAutoBookCore(o.orgId, ACTOR, { ruleId: id, enabled: true, confirm: true }, opts);
    expect(noMax.ok).toBe(false);
    expect(await setRuleAutoBookCore(o.orgId, ACTOR, { ruleId: id, enabled: true, maxCents: 50_001, confirm: true }, opts)).toMatchObject({ ok: false });
    expect(await setRuleAutoBookCore(o.orgId, ACTOR, { ruleId: id, enabled: true, maxCents: 1_000, confirm: true }, opts)).toEqual({ ok: true, data: { autoBook: true, changed: true } });
    expect(await setRuleAutoBookCore(o.orgId, ACTOR, { ruleId: id, enabled: false, confirm: true }, opts)).toEqual({ ok: true, data: { autoBook: false, changed: true } });

    const needsReceipt = await createBankRuleCore(o.orgId, ACTOR, rule({ name: "Belegpflicht", categoryKey: "SOFTWARE", taxCode: "VST19" }), opts);
    if (!needsReceipt.ok) throw new Error(needsReceipt.error);
    expect(await setRuleAutoBookCore(o.orgId, ACTOR, { ruleId: needsReceipt.data.id, enabled: true, maxCents: 1_000, confirm: true }, opts)).toEqual({
      ok: false,
      error: "Die automatische Buchung ist für diese Regel nicht zulässig.",
    });
    expect(await setRuleAutoBookCore(off.orgId, ACTOR, { ruleId: id, enabled: false, confirm: true }, opts)).toEqual({ ok: false, error: "Die Buchhaltung ist nicht eingeschaltet." });
  });
});
