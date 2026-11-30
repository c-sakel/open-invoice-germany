/**
 * Unentgeltliche Wertabgabe buchen (Dienst): Konten, Kennzahl 81/86 mit Basis, Steuer sofort fällig auch bei Ist, Pflichtbegründung,
 * Idempotenz, Kategorie-Prüfungen, nie über Bank/Kasse/Beleg/Handbuchung, Kette. Testjahr 2476.
 */
import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { dbInternal } from "@/lib/db";
import { AccountingError } from "@/domain/accounting/errors";
import { bookWithdrawal } from "@/domain/accounting/withdrawal";
import { createManualEntry } from "@/domain/accounting/manual-entry";
import { addCashEntry } from "@/domain/accounting/cash/entry";
import { createCashBook } from "@/domain/accounting/cash/book";
import { createBankRule } from "@/domain/accounting/bank/rules";
import { INCOMING_CATEGORY_DIRECTIONS } from "@/domain/accounting/posting/incoming";
import { usableIncomingCategory } from "@/domain/accounting/incoming/read";
import { verifyOrgChain } from "@/domain/audit/verify-chain";
import { closePeriod } from "@/domain/accounting/period";
import { setupAccountingOrg } from "../helpers/accounting";
import { mkBankAccountingOrg, type BankAccountingOrg } from "../helpers/bank-accounting";

const NOW = new Date("2476-06-15T08:00:00.000Z");
const opts = { now: NOW };
const key = () => `wd-${randomUUID()}`;
const base = (extra: Record<string, unknown> = {}) => ({
  categoryKey: "WERTABGABE_WAREN_19",
  date: "2476-03-10",
  netCents: 10_000,
  reason: "Ware für den Privatbedarf entnommen",
  idempotencyKey: key(),
  ...extra,
});

const code = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
  } catch (e) {
    return e instanceof AccountingError ? e.code : `OTHER:${String(e)}`;
  }
  return "OK";
};

const lines = (entryId: string) =>
  dbInternal.journalLine.findMany({
    where: { entryId },
    orderBy: { lineNo: "asc" },
    select: { accountNumber: true, side: true, amountCents: true, taxCode: true, vatKz: true, vatBaseCents: true, categoryKey: true, euerKey: true },
  });
const entryCount = (orgId: string) => dbInternal.journalEntry.count({ where: { orgId } });

let soll: BankAccountingOrg;
let ist: string;
let off: string;

beforeAll(async () => {
  soll = await mkBankAccountingOrg({ year: 2476, name: "Wertabgabe Soll" });
  ist = (await setupAccountingOrg({ year: 2476, taxation: "IST", enabled: true, name: "Wertabgabe Ist" })).orgId;
  off = (await setupAccountingOrg({ year: 2476, enabled: false, name: "Wertabgabe Aus" })).orgId;
}, 180_000);

describe("bookWithdrawal", () => {
  it("19 %: netto 100,00 -> D Privatentnahme 119,00 / C Erlös 100,00 / C USt 19,00 mit Kz 81 und Basis", async () => {
    const r = await bookWithdrawal(soll.orgId, base(), "tester", opts);
    expect(r.replayed).toBe(false);
    expect(r.totalCents).toBe(11_900);
    expect(await lines(r.id)).toEqual([
      { accountNumber: 1800, side: "D", amountCents: 11_900, taxCode: null, vatKz: null, vatBaseCents: null, categoryKey: null, euerKey: "NEUTRAL_PRIVAT" },
      { accountNumber: 8910, side: "C", amountCents: 10_000, taxCode: "UST19", vatKz: null, vatBaseCents: null, categoryKey: "WERTABGABE_WAREN_19", euerKey: "BE_ENTNAHME_SONST" },
      { accountNumber: 1776, side: "C", amountCents: 1_900, taxCode: "UST19", vatKz: "81", vatBaseCents: 10_000, categoryKey: null, euerKey: "BE_UST_VEREINNAHMT" },
    ]);
    const head = await dbInternal.journalEntry.findUniqueOrThrow({ where: { id: r.id }, select: { origin: true, text: true, reason: true } });
    expect(head).toEqual({ origin: "MANUAL", text: "Unentgeltliche Wertabgabe", reason: "Ware für den Privatbedarf entnommen" });
  });

  it("7 %: Kz 86 auf dem 7-%-Steuerkonto", async () => {
    const r = await bookWithdrawal(soll.orgId, base({ categoryKey: "WERTABGABE_LEISTUNG_7", netCents: 20_000 }), "tester", opts);
    const l = await lines(r.id);
    expect(l.map((x) => [x.accountNumber, x.side, x.amountCents, x.vatKz, x.vatBaseCents])).toEqual([
      [1800, "D", 21_400, null, null],
      [8932, "C", 20_000, null, null],
      [1771, "C", 1_400, "86", 20_000],
    ]);
  });

  it("auch bei Ist-Versteuerung sofort fällig: Konto 1776 (nicht 1766), Kz 81 mit Basis", async () => {
    const r = await bookWithdrawal(ist, base(), "tester", opts);
    const l = await lines(r.id);
    expect(l.map((x) => x.accountNumber)).toEqual([1800, 8910, 1776]);
    expect(l[2]).toMatchObject({ vatKz: "81", vatBaseCents: 10_000, amountCents: 1_900 });
    expect(l.some((x) => x.accountNumber === 1766 || x.accountNumber === 1761)).toBe(false);
  });

  it("Kleinunternehmer (Ruling P10): Kfz-Nutzung 19 % netto 100,00 -> D Privat 100,00 / C 8921 100,00 (UST0_KU), keine Steuer, keine Kz", async () => {
    const ku = (await setupAccountingOrg({ year: 2476, enabled: true, name: "Wertabgabe KU" })).orgId;
    await dbInternal.organization.update({ where: { id: ku }, data: { smallBusiness: true }, select: { id: true } });
    const r = await bookWithdrawal(ku, base({ categoryKey: "WERTABGABE_KFZ_19" }), "tester", opts);
    expect(r.totalCents).toBe(10_000);
    expect(await lines(r.id)).toEqual([
      { accountNumber: 1800, side: "D", amountCents: 10_000, taxCode: null, vatKz: null, vatBaseCents: null, categoryKey: null, euerKey: "NEUTRAL_PRIVAT" },
      { accountNumber: 8921, side: "C", amountCents: 10_000, taxCode: "UST0_KU", vatKz: null, vatBaseCents: null, categoryKey: "WERTABGABE_KFZ_19", euerKey: "BE_ENTNAHME_KFZ" },
    ]);
  });

  it("ohne USt: D Privat / C Konto, keine Kennzahl; Kfz trägt BE_ENTNAHME_KFZ", async () => {
    const r = await bookWithdrawal(soll.orgId, base({ categoryKey: "WERTABGABE_KFZ_OHNE", netCents: 8_000 }), "tester", opts);
    expect(await lines(r.id)).toEqual([
      { accountNumber: 1800, side: "D", amountCents: 8_000, taxCode: null, vatKz: null, vatBaseCents: null, categoryKey: null, euerKey: "NEUTRAL_PRIVAT" },
      { accountNumber: 8924, side: "C", amountCents: 8_000, taxCode: null, vatKz: null, vatBaseCents: null, categoryKey: "WERTABGABE_KFZ_OHNE", euerKey: "BE_ENTNAHME_KFZ" },
    ]);
    const kfz = await bookWithdrawal(soll.orgId, base({ categoryKey: "WERTABGABE_KFZ_19" }), "tester", opts);
    expect((await lines(kfz.id))[1].euerKey).toBe("BE_ENTNAHME_KFZ");
  });

  it("Pflichtbegründung und Eingabeprüfung (Zod)", async () => {
    const before = await entryCount(soll.orgId);
    expect(await code(bookWithdrawal(soll.orgId, base({ reason: "kurz" }), "tester", opts))).toBe("VALIDATION");
    expect(await code(bookWithdrawal(soll.orgId, base({ reason: undefined }), "tester", opts))).toBe("VALIDATION");
    expect(await code(bookWithdrawal(soll.orgId, base({ netCents: 0 }), "tester", opts))).toBe("VALIDATION");
    expect(await code(bookWithdrawal(soll.orgId, base({ netCents: 1.5 }), "tester", opts))).toBe("VALIDATION");
    expect(await code(bookWithdrawal(soll.orgId, base({ date: "2476-13-01" }), "tester", opts))).toBe("VALIDATION");
    expect(await code(bookWithdrawal(soll.orgId, base({ idempotencyKey: "kurz" }), "tester", opts))).toBe("VALIDATION");
    expect(await code(bookWithdrawal(soll.orgId, base(), "  ", opts))).toBe("VALIDATION");
    expect(await entryCount(soll.orgId)).toBe(before);
  });

  it("Datum: nach morgen -> BOOKING_DATE_INVALID, vor Beginn -> BEFORE_START", async () => {
    expect(await code(bookWithdrawal(soll.orgId, base({ date: "2476-06-20" }), "tester", opts))).toBe("BOOKING_DATE_INVALID");
    expect(await code(bookWithdrawal(soll.orgId, base({ date: "2475-12-31" }), "tester", opts))).toBe("BEFORE_START");
  });

  it("geschlossene Periode -> PERIOD_CLOSED, nichts gebucht", async () => {
    const o = await setupAccountingOrg({ year: 2476, enabled: true, name: "Wertabgabe Periode" });
    for (const m of [1, 2, 3]) await closePeriod(o.orgId, 2476, m, "tester", opts);
    expect(await code(bookWithdrawal(o.orgId, base(), "tester", opts))).toBe("PERIOD_CLOSED");
    expect(await entryCount(o.orgId)).toBe(0);
  });

  it("Replay nach geänderter Kategorie (anderer Steuerschlüssel, anderes Konto) liefert die vorhandene Buchung", async () => {
    const o = await setupAccountingOrg({ year: 2476, enabled: true, name: "Wertabgabe Replay Stamm" });
    const raw = base();
    const first = await bookWithdrawal(o.orgId, raw, "tester", opts);
    await dbInternal.bookingCategory.update({ where: { orgId_key: { orgId: o.orgId, key: "WERTABGABE_WAREN_19" } }, data: { defaultTaxCode: "UST7" }, select: { id: true } });
    expect(await bookWithdrawal(o.orgId, raw, "tester", opts)).toMatchObject({ id: first.id, replayed: true });
    const other = await dbInternal.ledgerAccount.findUniqueOrThrow({ where: { orgId_number: { orgId: o.orgId, number: 8921 } }, select: { id: true } });
    await dbInternal.bookingCategory.update({ where: { orgId_key: { orgId: o.orgId, key: "WERTABGABE_WAREN_19" } }, data: { ledgerAccountId: other.id }, select: { id: true } });
    expect(await bookWithdrawal(o.orgId, raw, "tester", opts)).toMatchObject({ id: first.id, replayed: true });
    expect(await entryCount(o.orgId)).toBe(1);
    expect(await code(bookWithdrawal(o.orgId, { ...raw, netCents: 10_001 }, "tester", opts))).toBe("IDEMPOTENCY_CONFLICT");
  });

  it("Kategorie: unbekannt, keine Wertabgabe, ohne Konto -> WITHDRAWAL_CATEGORY", async () => {
    expect(await code(bookWithdrawal(soll.orgId, base({ categoryKey: "GIBT_ES_NICHT" }), "tester", opts))).toBe("WITHDRAWAL_CATEGORY");
    expect(await code(bookWithdrawal(soll.orgId, base({ categoryKey: "EINNAHME_19" }), "tester", opts))).toBe("WITHDRAWAL_CATEGORY");
    expect(await code(bookWithdrawal(soll.orgId, base({ categoryKey: "PRIVATENTNAHME" }), "tester", opts))).toBe("WITHDRAWAL_CATEGORY");
    const o = await setupAccountingOrg({ year: 2476, chart: "SKR04", enabled: true, name: "Wertabgabe SKR04" });
    const waren7 = await dbInternal.bookingCategory.findUniqueOrThrow({ where: { orgId_key: { orgId: o.orgId, key: "WERTABGABE_WAREN_7" } }, select: { ledgerAccountId: true } });
    expect(waren7.ledgerAccountId).toBeNull();
    expect(await code(bookWithdrawal(o.orgId, base({ categoryKey: "WERTABGABE_WAREN_7" }), "tester", opts))).toBe("WITHDRAWAL_CATEGORY");
    expect(await code(bookWithdrawal(o.orgId, base({ categoryKey: "WERTABGABE_WAREN_19" }), "tester", opts))).toBe("OK");
  });

  it("archivierte Kategorie und archiviertes Konto werden abgelehnt", async () => {
    const o = await setupAccountingOrg({ year: 2476, enabled: true, name: "Wertabgabe Archiv" });
    await dbInternal.bookingCategory.update({ where: { orgId_key: { orgId: o.orgId, key: "WERTABGABE_TELEFON_19" } }, data: { archived: true }, select: { id: true } });
    expect(await code(bookWithdrawal(o.orgId, base({ categoryKey: "WERTABGABE_TELEFON_19" }), "tester", opts))).toBe("WITHDRAWAL_CATEGORY");
    await dbInternal.ledgerAccount.update({ where: { orgId_number: { orgId: o.orgId, number: 1800 } }, data: { archived: true }, select: { id: true } });
    expect(await code(bookWithdrawal(o.orgId, base(), "tester", opts))).toBe("ACCOUNT_ARCHIVED");
  });

  it("Buchhaltung AUS -> NOT_ENABLED, nichts gebucht", async () => {
    expect(await code(bookWithdrawal(off, base(), "tester", opts))).toBe("NOT_ENABLED");
    expect(await entryCount(off)).toBe(0);
  });

  it("fremde Firma: Kategorien und Konten sind je Firma getrennt", async () => {
    const o = await setupAccountingOrg({ year: 2476, enabled: true, name: "Wertabgabe Fremd" });
    const r = await bookWithdrawal(o.orgId, base(), "tester", opts);
    const entry = await dbInternal.journalEntry.findUniqueOrThrow({ where: { id: r.id }, select: { orgId: true } });
    expect(entry.orgId).toBe(o.orgId);
  });

  it("Idempotenz: gleiche Id und Inhalt -> Replay ohne neue Buchung; anderer Inhalt -> IDEMPOTENCY_CONFLICT; Handbuchung gleicher Id kollidiert nicht", async () => {
    const raw = base();
    const first = await bookWithdrawal(soll.orgId, raw, "tester", opts);
    const n = await entryCount(soll.orgId);
    const again = await bookWithdrawal(soll.orgId, raw, "tester", opts);
    expect(again).toMatchObject({ id: first.id, replayed: true, totalCents: first.totalCents, seq: first.seq });
    expect(await entryCount(soll.orgId)).toBe(n);
    expect(await code(bookWithdrawal(soll.orgId, { ...raw, netCents: 10_001 }, "tester", opts))).toBe("IDEMPOTENCY_CONFLICT");
    expect(await code(bookWithdrawal(soll.orgId, { ...raw, categoryKey: "WERTABGABE_KFZ_19" }, "tester", opts))).toBe("IDEMPOTENCY_CONFLICT");
    expect(await code(bookWithdrawal(soll.orgId, { ...raw, reason: "Andere Begründung ausreichend" }, "tester", opts))).toBe("IDEMPOTENCY_CONFLICT");
    expect(await code(bookWithdrawal(soll.orgId, { ...raw, date: "2476-03-11" }, "tester", opts))).toBe("IDEMPOTENCY_CONFLICT");
    // dieselbe Id als Handbuchung: eigener Schlüsselraum (Hash über Firma und Id)
    const manual = await createManualEntry(
      soll.orgId,
      { mode: "CATEGORY", date: "2476-03-10", text: "Handbuchung", reason: "Beleg liegt in Papierform vor", idempotencyKey: raw.idempotencyKey, categoryKey: "EINNAHME_19", flow: "IN", grossCents: 1_190, moneyAccountNumber: soll.bank },
      "tester",
      opts,
    );
    expect(manual.replayed).toBe(false);
  });

  it("Replay bleibt gültig, wenn die Kategorie danach archiviert wurde", async () => {
    const o = await setupAccountingOrg({ year: 2476, enabled: true, name: "Wertabgabe Replay" });
    const raw = base({ categoryKey: "WERTABGABE_LEISTUNG_19" });
    const first = await bookWithdrawal(o.orgId, raw, "tester", opts);
    await dbInternal.bookingCategory.update({ where: { orgId_key: { orgId: o.orgId, key: "WERTABGABE_LEISTUNG_19" } }, data: { archived: true }, select: { id: true } });
    expect(await bookWithdrawal(o.orgId, raw, "tester", opts)).toMatchObject({ id: first.id, replayed: true });
    expect(await code(bookWithdrawal(o.orgId, { ...raw, netCents: 99 }, "tester", opts))).toBe("IDEMPOTENCY_CONFLICT");
  });

  it("parallele Wiederholung derselben Id erzeugt genau eine Buchung", async () => {
    const o = await setupAccountingOrg({ year: 2476, enabled: true, name: "Wertabgabe Parallel" });
    const raw = base();
    const results = await Promise.all([1, 2, 3].map(() => bookWithdrawal(o.orgId, raw, "tester", opts)));
    expect(new Set(results.map((r) => r.id)).size).toBe(1);
    expect(results.filter((r) => !r.replayed)).toHaveLength(1);
    expect(await entryCount(o.orgId)).toBe(1);
  });

  it("Kette gültig", async () => {
    expect((await verifyOrgChain(soll.orgId, "UI")).valid).toBe(true);
    expect((await verifyOrgChain(ist, "UI")).valid).toBe(true);
  });
});

describe("WITHDRAWAL nie über Handbuchung, Bank, Kasse oder Beleg", () => {
  it("Handbuchung (beide Richtungen) -> VALIDATION", async () => {
    for (const flow of ["IN", "OUT"] as const) {
      expect(
        await code(
          createManualEntry(soll.orgId, { mode: "CATEGORY", date: "2476-03-10", text: "x", reason: "Beleg liegt in Papierform vor", idempotencyKey: key(), categoryKey: "WERTABGABE_WAREN_19", flow, grossCents: 1_190, moneyAccountNumber: soll.bank }, "tester", opts),
        ),
        flow,
      ).toBe("VALIDATION");
    }
  });

  it("Bankregel mit Wertabgabe-Kategorie -> BANK_DIRECTION_MISMATCH", async () => {
    for (const direction of ["DBIT", "CRDT"]) {
      expect(await code(createBankRule(soll.orgId, { name: "Wertabgabe", direction, textContains: "Entnahme", categoryKey: "WERTABGABE_WAREN_19" }, "tester", opts)), direction).toBe("BANK_DIRECTION_MISMATCH");
    }
  });

  it("Kassenbuch (Einnahme und Ausgabe) -> BANK_DIRECTION_MISMATCH", async () => {
    const book = (await createCashBook(soll.orgId, { name: "Kasse Wertabgabe" }, "tester", opts)).id;
    for (const direction of ["IN", "OUT"] as const) {
      const raw = { cashBookId: book, date: "2476-03-04", direction, amountCents: 1_190, categoryKey: "WERTABGABE_KFZ_19", text: "Kassenbuchung Muster", idempotencyKey: key() };
      expect(await code(addCashEntry(soll.orgId, raw, "tester", opts)), direction).toBe("BANK_DIRECTION_MISMATCH");
    }
  });

  it("Beleg (Eingang): Richtung WITHDRAWAL ist keine Belegkategorie", () => {
    expect(INCOMING_CATEGORY_DIRECTIONS.has("WITHDRAWAL")).toBe(false);
    expect(usableIncomingCategory({ key: "WERTABGABE_WAREN_19", direction: "WITHDRAWAL", archived: false, accountNumber: 8910, deductibleBasisPoints: 10000 })).toBe(false);
  });
});
