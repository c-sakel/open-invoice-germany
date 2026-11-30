/**
 * „Kontenplan ergänzen“: legt nur Fehlendes an (Konten + Kategorien), zweiter Aufruf 0, Kategorie nur an Konto gleicher Art,
 * ChangeLog, Kette. Testjahr 2476.
 */
import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { dbInternal } from "@/lib/db";
import { AccountingError } from "@/domain/accounting/errors";
import { extendChart } from "@/domain/accounting/chart-extend";
import { chartRows } from "@/domain/accounting/chart";
import { bookWithdrawal } from "@/domain/accounting/withdrawal";
import { verifyOrgChain } from "@/domain/audit/verify-chain";
import { setupAccountingOrg } from "../helpers/accounting";

const NOW = new Date("2476-06-15T08:00:00.000Z");
const key = () => `ext-${randomUUID()}`;
const NEW_ACCOUNT_NUMBERS = [4830, 4832, 4822, 4862, 485, 480, 300, 2310, 2315, 8820, 8801, 8910, 8915, 8921, 8924, 8922, 8925, 8932, 8929];
const NEW_CATEGORY_KEYS = [
  "ANLAGE_BGA", "ANLAGE_GWG", "ANLAGE_SAMMELPOSTEN", "ANLAGENVERKAUF_19", "WERTABGABE_WAREN_19", "WERTABGABE_WAREN_7", "WERTABGABE_KFZ_19",
  "WERTABGABE_KFZ_OHNE", "WERTABGABE_TELEFON_19", "WERTABGABE_LEISTUNG_19", "WERTABGABE_LEISTUNG_7", "WERTABGABE_LEISTUNG_OHNE",
];

const code = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
  } catch (e) {
    return e instanceof AccountingError ? e.code : `OTHER:${String(e)}`;
  }
  return "OK";
};

/** Setzt eine eingerichtete Firma auf den Stand vor der Ergänzung zurück (Konten und Kategorien der Plan-Ergänzung entfernen). */
async function dropNewRows(orgId: string): Promise<void> {
  await dbInternal.bookingCategory.deleteMany({ where: { orgId, key: { in: NEW_CATEGORY_KEYS } } });
  await dbInternal.ledgerAccount.deleteMany({ where: { orgId, number: { in: NEW_ACCOUNT_NUMBERS } } });
}

const accountCount = (orgId: string) => dbInternal.ledgerAccount.count({ where: { orgId } });
const categoryCount = (orgId: string) => dbInternal.bookingCategory.count({ where: { orgId } });

let org: string;

beforeAll(async () => {
  org = (await setupAccountingOrg({ year: 2476, enabled: true, name: "Kontenplan ergänzen" })).orgId;
}, 120_000);

describe("extendChart", () => {
  it("neue Einrichtung enthält die Zeilen schon: nichts zu ergänzen", async () => {
    expect(await extendChart(org, "tester", { idempotencyKey: key(), now: NOW })).toEqual({ accountsCreated: 0, categoriesCreated: 0 });
  });

  it("legt bei eingerichteter Firma nur Fehlendes an, bindet Kategorien und lässt Vorhandenes unberührt", async () => {
    await dropNewRows(org);
    const before = { a: await accountCount(org), c: await categoryCount(org) };
    // Eigene Umbenennung eines vorhandenen Kontos darf nicht überschrieben werden.
    await dbInternal.ledgerAccount.update({ where: { orgId_number: { orgId: org, number: 8400 } }, data: { name: "Meine Erlöse 19" }, select: { id: true } });

    const first = await extendChart(org, "tester", { idempotencyKey: key(), now: NOW });
    expect(first).toEqual({ accountsCreated: NEW_ACCOUNT_NUMBERS.length, categoriesCreated: NEW_CATEGORY_KEYS.length });
    expect(await accountCount(org)).toBe(before.a + NEW_ACCOUNT_NUMBERS.length);
    expect(await categoryCount(org)).toBe(before.c + NEW_CATEGORY_KEYS.length);

    const kfz = await dbInternal.bookingCategory.findUniqueOrThrow({
      where: { orgId_key: { orgId: org, key: "WERTABGABE_KFZ_19" } },
      select: { direction: true, defaultTaxCode: true, receiptRequired: true, system: true, ledgerAccount: { select: { number: true, kind: true, euerKey: true } } },
    });
    expect(kfz).toEqual({ direction: "WITHDRAWAL", defaultTaxCode: "UST19", receiptRequired: false, system: true, ledgerAccount: { number: 8921, kind: "REVENUE", euerKey: "BE_ENTNAHME_KFZ" } });
    const anlage = await dbInternal.bookingCategory.findUniqueOrThrow({
      where: { orgId_key: { orgId: org, key: "ANLAGE_BGA" } },
      select: { direction: true, ledgerAccount: { select: { number: true, kind: true, euerKey: true } } },
    });
    expect(anlage).toEqual({ direction: "ASSET", ledgerAccount: { number: 300, kind: "ASSET", euerKey: "NEUTRAL_ANLAGE" } });
    expect((await dbInternal.ledgerAccount.findUniqueOrThrow({ where: { orgId_number: { orgId: org, number: 8400 } }, select: { name: true } })).name).toBe("Meine Erlöse 19");

    // zweiter Aufruf: 0
    expect(await extendChart(org, "tester", { idempotencyKey: key(), now: NOW })).toEqual({ accountsCreated: 0, categoriesCreated: 0 });
    expect(await accountCount(org)).toBe(before.a + NEW_ACCOUNT_NUMBERS.length);

    // die ergänzte Kategorie ist sofort buchbar
    const r = await bookWithdrawal(org, { categoryKey: "WERTABGABE_KFZ_19", date: "2476-03-10", netCents: 10_000, reason: "Private Kfz-Nutzung März", idempotencyKey: key() }, "tester", { now: NOW });
    expect(r.totalCents).toBe(11_900);
  });

  it("ChangeLog ACCOUNTING_SETTINGS/CHART_EXTEND nur bei Lauf mit Ergebnis, Kette gültig", async () => {
    const logs = await dbInternal.changeLog.findMany({ where: { orgId: org, entity: "ACCOUNTING_SETTINGS", action: "CHART_EXTEND" }, select: { actor: true, diffJson: true } });
    expect(logs).toHaveLength(1);
    expect(logs[0]?.actor).toBe("tester");
    expect(JSON.parse(logs[0]?.diffJson ?? "{}")).toEqual({ accountsCreated: NEW_ACCOUNT_NUMBERS.length, categoriesCreated: NEW_CATEGORY_KEYS.length });
    expect((await verifyOrgChain(org, "UI")).valid).toBe(true);
  });

  it("eigenes Konto gleicher Nummer anderer Art bleibt unberührt, die Kategorie dann ohne Konto", async () => {
    const o = (await setupAccountingOrg({ year: 2476, enabled: true, name: "Kontenplan fremde Art" })).orgId;
    await dropNewRows(o);
    await dbInternal.ledgerAccount.create({ data: { orgId: o, number: 8910, name: "Eigenes Aufwandskonto", kind: "EXPENSE" }, select: { id: true } });
    await dbInternal.ledgerAccount.create({ data: { orgId: o, number: 300, name: "Eigenes Erlöskonto", kind: "REVENUE" }, select: { id: true } });
    const r = await extendChart(o, "tester", { idempotencyKey: key(), now: NOW });
    expect(r.accountsCreated).toBe(NEW_ACCOUNT_NUMBERS.length - 2);
    const own = await dbInternal.ledgerAccount.findUniqueOrThrow({ where: { orgId_number: { orgId: o, number: 8910 } }, select: { name: true, kind: true, euerKey: true } });
    expect(own).toEqual({ name: "Eigenes Aufwandskonto", kind: "EXPENSE", euerKey: null });
    for (const k of ["WERTABGABE_WAREN_19", "ANLAGE_BGA"]) {
      const c = await dbInternal.bookingCategory.findUniqueOrThrow({ where: { orgId_key: { orgId: o, key: k } }, select: { ledgerAccountId: true } });
      expect(c.ledgerAccountId, k).toBeNull();
    }
    // Ohne Konto ist die Wertabgabe nicht buchbar (nie auf ein fremdes Konto raten).
    expect(await code(bookWithdrawal(o, { categoryKey: "WERTABGABE_WAREN_19", date: "2476-03-10", netCents: 100, reason: "Entnahme Ware privat", idempotencyKey: key() }, "tester", { now: NOW }))).toBe("WITHDRAWAL_CATEGORY");
    // Nachträglich frei gewordene Nummer wird nicht still nachgebunden (vorhandene Kategorien bleiben unberührt).
    expect((await extendChart(o, "tester", { idempotencyKey: key(), now: NOW })).categoriesCreated).toBe(0);
  });

  it("Systemkategorien und -konten bleiben unverändert (Seed legt nie über Vorhandenes)", async () => {
    const o = (await setupAccountingOrg({ year: 2476, enabled: true, name: "Kontenplan unverändert" })).orgId;
    await dbInternal.bookingCategory.update({ where: { orgId_key: { orgId: o, key: "PORTO" } }, data: { name: "Mein Porto", archived: true }, select: { id: true } });
    await extendChart(o, "tester", { idempotencyKey: key(), now: NOW });
    expect(await dbInternal.bookingCategory.findUniqueOrThrow({ where: { orgId_key: { orgId: o, key: "PORTO" } }, select: { name: true, archived: true } })).toEqual({ name: "Mein Porto", archived: true });
  });

  it("Voraussetzungen und Eingabe: nicht eingerichtet -> NOT_SET_UP, ungültige Id/Bearbeiter -> VALIDATION", async () => {
    const empty = await dbInternal.organization.create({ data: { legalName: "Ohne Einrichtung", addressLine1: "Weg 1", postalCode: "12345", city: "Teststadt" }, select: { id: true } });
    expect(await code(extendChart(empty.id, "tester", { idempotencyKey: key(), now: NOW }))).toBe("NOT_SET_UP");
    expect(await code(extendChart(org, "tester", { idempotencyKey: "kurz", now: NOW }))).toBe("VALIDATION");
    expect(await code(extendChart(org, " ", { idempotencyKey: key(), now: NOW }))).toBe("VALIDATION");
  });

  it("Rahmen SKR04: Waren 7 % bleibt ohne Konto, der Rest wird angelegt", async () => {
    const o = (await setupAccountingOrg({ year: 2476, chart: "SKR04", enabled: true, name: "Kontenplan SKR04" })).orgId;
    await dbInternal.bookingCategory.deleteMany({ where: { orgId: o, key: { in: NEW_CATEGORY_KEYS } } });
    const numbers = chartRows("SKR04").flatMap((r) => (r.number === null ? [] : [r.number]));
    expect(numbers).toContain(4620);
    const r = await extendChart(o, "tester", { idempotencyKey: key(), now: NOW });
    expect(r).toEqual({ accountsCreated: 0, categoriesCreated: NEW_CATEGORY_KEYS.length });
    const waren7 = await dbInternal.bookingCategory.findUniqueOrThrow({ where: { orgId_key: { orgId: o, key: "WERTABGABE_WAREN_7" } }, select: { ledgerAccountId: true } });
    expect(waren7.ledgerAccountId).toBeNull();
  });
});
