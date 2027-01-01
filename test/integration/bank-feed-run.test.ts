/**
 * Verbindung ueber einen Dienst (Kontoinformationsdienst, PayPal): verbinden, abrufen, Dublettenschutz gegen CSV und FinTS,
 * Ablauf der Freigabe, unbrauchbare Zugangsdaten, Job, Trennen, Mandantentrennung. Nie ein Netz. Testjahr 2467.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { dbInternal } from "@/lib/db";
import { resetRateLimits } from "@/lib/rate-limit";
import { NotFoundError } from "@/domain/errors";
import type { ParsedTransaction } from "@/domain/bank/camt-parse";
import { PAYPAL_ACCOUNT_ID } from "@/domain/bank/csv/paypal";
import { importBankStatement } from "@/domain/bank/import";
import { FeedError, type FeedErrorCode, type OnlineFeed, type RemoteAccount } from "@/domain/bank-feed/provider";
import { setOnlineFeedsForTest } from "@/domain/bank-feed/registry";
import { connectFeed, disconnectFeed, selectFeedAccounts } from "@/domain/bank-fetch/feed-connections";
import { startFeedFetch } from "@/domain/bank-fetch/feed-run";
import { runBankFetchJob } from "@/domain/bank-fetch/job";
import { listBankConnections } from "@/domain/bank-fetch/connections";
import { loadBankOverview } from "@/domain/bank-fetch/overview";
import { loadBankFetchStatus } from "@/domain/bank-fetch/status";
import { ruleSuggestions } from "@/domain/accounting/bank/rule-run";
import { mkBankAccountingOrg } from "../helpers/bank-accounting";
import { encodeCsv, PAYPAL_HEADER } from "../helpers/bank-csv";
import { FEED_IBAN, FEED_IBAN_2, keyFile } from "../helpers/bank-feeds";

const NOW = new Date("2467-03-10T10:00:00.000Z");
const at = (minutes: number): Date => new Date(NOW.getTime() + minutes * 60_000);
const day = (d: string): Date => new Date(`${d}T00:00:00.000Z`);
const PAYPAL = { clientId: "Klient-0123456789-abcdef", clientSecret: "Geheim-0123456789-abcdef" };

const tx = (over: Partial<ParsedTransaction>): ParsedTransaction => ({
  bookingDate: day("2467-03-08"), valueDate: null, amountCents: 11900, currency: "EUR", direction: "CRDT", kind: "REGULAR", isReturn: false, isReversal: false,
  counterpartyName: "Kunde Muster", counterpartyIban: null, remittance: "Rechnung RE-1", endToEndId: null, acctSvcrRef: null, bankTxCode: null, returnReason: null, ...over,
});

class FakeFeed implements OnlineFeed {
  accounts: RemoteAccount[] = [];
  transactions = new Map<string, ParsedTransaction[]>();
  error: FeedErrorCode | null = null;
  secrets: string[] = [];
  windows: Array<[string, string, string]> = [];
  constructor(readonly kind: "ONLINE" | "PAYPAL") {}
  private use(secret: string): void {
    this.secrets.push(secret);
    if (this.error) throw new FeedError(this.error);
  }
  async listAccounts(secret: string) {
    this.use(secret);
    return this.accounts;
  }
  async refresh(secret: string) {
    this.use(secret);
  }
  async fetch(secret: string, id: string, from: string, to: string, o: { includeDebits: boolean }) {
    this.use(secret);
    this.windows.push([id, from, to]);
    const list = (this.transactions.get(id) ?? []).filter((t) => o.includeDebits || t.direction === "CRDT" || t.isReturn);
    return { transactions: list, entryCount: list.length, skippedReasons: {}, raw: { id, from, to, list } };
  }
}

const remote = (over: Partial<RemoteAccount> = {}): RemoteAccount => ({
  externalId: "k1", iban: FEED_IBAN, bankName: "Musterbank", name: "Geschäftskonto", currency: "EUR", consentUntil: new Date("2467-09-01T00:00:00Z"), needsRenewal: false, balanceCents: 50000, balanceAt: NOW, ...over,
});

let online: FakeFeed;
let paypal: FakeFeed;
let prevSecret: string | undefined;
beforeAll(() => {
  prevSecret = process.env.AUTH_SECRET;
  process.env.AUTH_SECRET = "dienst-abruf-secret-0123456789";
});
afterAll(() => {
  setOnlineFeedsForTest({});
  if (prevSecret === undefined) delete process.env.AUTH_SECRET;
  else process.env.AUTH_SECRET = prevSecret;
});
afterEach(async () => {
  // Der Job ist firmenuebergreifend: nach jedem Fall ist nichts mehr faellig.
  await dbInternal.bankConnection.updateMany({ data: { autoEnabled: false } });
});

async function mkOrg(name: string, enabled = true): Promise<string> {
  resetRateLimits();
  online = new FakeFeed("ONLINE");
  paypal = new FakeFeed("PAYPAL");
  online.accounts = [remote()];
  paypal.accounts = [remote({ externalId: "EUR", iban: PAYPAL_ACCOUNT_ID, bankName: "PayPal", name: "PayPal", consentUntil: null, balanceCents: 9000 })];
  setOnlineFeedsForTest({ ONLINE: online, PAYPAL: paypal });
  return (await mkBankAccountingOrg({ year: 2467, name, enabled })).orgId;
}
const file = () => ({ keyFile: keyFile().text });
const stored = (orgId: string) => dbInternal.bankTransaction.findMany({ where: { orgId }, orderBy: [{ bookingDate: "asc" }, { amountCents: "desc" }] });
const conn = (id: string) => dbInternal.bankConnection.findUniqueOrThrow({ where: { id }, include: { accounts: { orderBy: { iban: "asc" } } } });
const runsOf = (id: string) => dbInternal.bankFetchRun.findMany({ where: { connectionId: id }, orderBy: [{ startedAt: "asc" }, { id: "asc" }] });
const notes = (orgId: string) => dbInternal.notification.findMany({ where: { orgId, type: { in: ["BANK_FETCH_ACTION", "BANK_FETCH_ERROR"] } }, orderBy: { createdAt: "asc" } });

describe("Verbinden", () => {
  it("speichert erst nach der Prüfung, verschlüsselt, schaltet den täglichen Abruf ein und ordnet ein Geldkonto zu", async () => {
    const orgId = await mkOrg("Verbinden");
    online.error = "CREDENTIALS_REJECTED";
    await expect(connectFeed(orgId, "ONLINE", file(), "tester", NOW)).rejects.toThrow("CREDENTIALS_REJECTED");
    expect(await dbInternal.bankConnection.count({ where: { orgId } })).toBe(0);

    online.error = null;
    online.accounts = [remote(), remote({ externalId: "k2", iban: FEED_IBAN_2, bankName: "Zweitbank" })];
    const id = await connectFeed(orgId, "ONLINE", file(), "tester", NOW);
    const row = await conn(id);
    expect(row).toMatchObject({ kind: "ONLINE", state: "READY", autoEnabled: true, pinEnc: null, bankCode: "", url: "", userId: "" });
    expect(row.secretEnc).toMatch(/^v1:/);
    expect(row.secretEnc).not.toContain("test-schluessel");
    expect(row.nextAutoAt!.getTime()).toBeGreaterThan(NOW.getTime());
    expect(row.accounts.map((a) => [a.bankName, a.selected, a.balanceCents])).toEqual([["Musterbank", true, 50000], ["Zweitbank", true, 50000]]);
    const money = await dbInternal.ledgerAccount.findMany({ where: { orgId, iban: { in: [FEED_IBAN, FEED_IBAN_2] } }, orderBy: { number: "asc" } });
    expect(money.map((m) => m.kind)).toEqual(["MONEY", "MONEY"]);
    // Noch einmal verbinden tauscht nur die Zugangsdaten.
    expect(await connectFeed(orgId, "ONLINE", file(), "tester", at(1))).toBe(id);
    expect((await conn(id)).accounts).toHaveLength(2);
    expect(await dbInternal.ledgerAccount.count({ where: { orgId, iban: { not: null } } })).toBe(money.length + (await dbInternal.ledgerAccount.count({ where: { orgId, iban: { not: null, notIn: [FEED_IBAN, FEED_IBAN_2] } } })));
  });

  it("FinTS-Listen und fremde Firmen sehen die Verbindung nicht; der Status nennt nie Zugangsdaten", async () => {
    const orgId = await mkOrg("Sichtbar");
    const id = await connectFeed(orgId, "PAYPAL", PAYPAL, "tester", NOW);
    expect(await listBankConnections(orgId)).toEqual([]);
    const status = await loadBankFetchStatus(orgId);
    expect(status.connections).toMatchObject([{ kind: "PAYPAL", accounts: [{ balanceCents: 9000 }] }]);
    const text = JSON.stringify(status);
    for (const s of [PAYPAL.clientId, PAYPAL.clientSecret, (await conn(id)).secretEnc!]) expect(text).not.toContain(s);
    const other = await mkOrg("Fremd");
    for (const call of [() => startFeedFetch(other, id, {}, "x", at(2)), () => disconnectFeed(other, id, "x"), () => selectFeedAccounts(other, id, { accountIds: [] }, "x")]) await expect(call()).rejects.toThrow(NotFoundError);
  });
});

describe("Abrufen", () => {
  it("übernimmt Umsätze und Saldo, wiederholt nichts und hält den Zeitraum fort", async () => {
    const orgId = await mkOrg("Abruf");
    const id = await connectFeed(orgId, "ONLINE", file(), "tester", NOW);
    online.transactions.set("k1", [tx({}), tx({ direction: "DBIT", amountCents: 2000, counterpartyName: "Laden", remittance: "Einkauf" })]);
    const first = await startFeedFetch(orgId, id, {}, "tester", at(2));
    expect(first).toMatchObject({ code: null, runs: [{ result: "OK", importedCount: 2, duplicateCount: 0 }] });
    expect((await stored(orgId)).map((t) => [t.direction, t.amountCents, t.accountIban, t.status])).toEqual([["CRDT", 11900, FEED_IBAN, "OPEN"], ["DBIT", 2000, FEED_IBAN, "OPEN"]]);
    const imp = await dbInternal.bankStatementImport.findFirstOrThrow({ where: { orgId, format: "ONLINE" } });
    expect(imp).toMatchObject({ format: "ONLINE", origin: "ONLINE", debitsIncluded: true });
    expect(JSON.parse(imp.archiveJson!)[0].path).toMatch(/\.json$/);
    expect(await dbInternal.bankStatementBalance.findMany({ where: { orgId }, select: { amountCents: true, code: true } })).toEqual([{ amountCents: 50000, code: "ITBD" }]);

    await expect(startFeedFetch(orgId, id, {}, "tester", at(2))).rejects.toThrow("eine Minute");
    online.transactions.get("k1")!.push(tx({ bookingDate: day("2467-03-09"), amountCents: 500, remittance: "Nachzahlung" }));
    const second = await startFeedFetch(orgId, id, {}, "tester", at(60));
    expect(second.runs).toMatchObject([{ importedCount: 1, duplicateCount: 2 }]);
    // Ohne Neues entsteht weder ein Import noch eine Archivdatei.
    expect((await startFeedFetch(orgId, id, {}, "tester", at(120))).runs).toMatchObject([{ result: "OK", importedCount: 0, duplicateCount: 3, importId: null }]);
    expect(await dbInternal.bankStatementImport.count({ where: { orgId, format: "ONLINE" } })).toBe(2);
    expect(online.windows.map((w) => w.slice(1))).toEqual([["2467-02-08", "2467-03-10"], ["2467-03-03", "2467-03-10"], ["2467-03-03", "2467-03-10"]]);
  });

  it("PayPal: dieselben Zahlungen aus CSV-Datei und Abruf stehen nur einmal da; Gebühr und Umbuchung haben einen Vorschlag", async () => {
    const orgId = await mkOrg("PayPal");
    const csv = [
      PAYPAL_HEADER,
      '"08.03.2467","10:00:00","CET","Kunde Muster","Zahlung","Abgeschlossen","EUR","119,00","-3,31","115,69","PAY1","","RE-1","","115,69","Haben"',
    ].join("\r\n");
    await importBankStatement(orgId, encodeCsv(csv), { actor: "t", source: "UI" });
    const id = await connectFeed(orgId, "PAYPAL", PAYPAL, "tester", NOW);
    paypal.transactions.set("EUR", [
      tx({ endToEndId: "PAY1", remittance: "Rechnung RE-1 Zahlung" }),
      tx({ direction: "DBIT", amountCents: 331, counterpartyName: "PayPal", remittance: "PayPal-Gebühr zu PAY1", endToEndId: "PAY1-FEE" }),
      tx({ direction: "DBIT", amountCents: 250, counterpartyName: "PayPal", remittance: "PayPal-Gebühr zu PAY2", endToEndId: "PAY2-FEE", bookingDate: day("2467-03-09") }),
      tx({ direction: "DBIT", amountCents: 10000, counterpartyName: null, remittance: "Umbuchung auf das Bankkonto", endToEndId: "OUT1", bookingDate: day("2467-03-09") }),
    ]);
    const res = await startFeedFetch(orgId, id, {}, "tester", at(2));
    expect(res.runs).toMatchObject([{ importedCount: 2, duplicateCount: 2 }]);
    const rows = await stored(orgId);
    expect(rows).toHaveLength(4);
    const suggested = await ruleSuggestions(orgId, rows.map((r) => r.id));
    const category = (ref: string) => suggested.get(rows.find((r) => r.endToEndId === ref)!.id)?.categoryKey;
    expect([category("PAY1-FEE"), category("PAY2-FEE"), category("OUT1"), category("PAY1")]).toEqual(["BANKGEBUEHREN", "BANKGEBUEHREN", "UMBUCHUNG", undefined]);
    expect(await dbInternal.ledgerAccount.findFirst({ where: { orgId, iban: PAYPAL_ACCOUNT_ID }, select: { name: true, kind: true } })).toEqual({ name: "PayPal", kind: "MONEY" });
    // Umgekehrt: eine CSV-Datei nach dem Abruf bringt nichts Neues.
    const later = [PAYPAL_HEADER, '"09.03.2467","10:00:00","CET","","Allgemeine Abbuchung","Abgeschlossen","EUR","-100,00","0,00","-100,00","OUT1","","","","0,00","Soll"'].join("\r\n");
    expect((await importBankStatement(orgId, encodeCsv(later), { actor: "t", source: "UI" })).importedCount).toBe(0);
  });

  it("ohne Buchhaltung: nur Eingänge, kein Geldkonto, keine Regeln, kein Archiv", async () => {
    const orgId = await mkOrg("Ohne", false);
    await dbInternal.accountingSettings.updateMany({ where: { orgId }, data: { setupCompletedAt: null } });
    const id = await connectFeed(orgId, "PAYPAL", PAYPAL, "tester", NOW);
    paypal.transactions.set("EUR", [tx({}), tx({ direction: "DBIT", amountCents: 1 })]);
    expect((await startFeedFetch(orgId, id, {}, "tester", at(2))).runs).toMatchObject([{ importedCount: 1 }]);
    expect(await dbInternal.bankRule.count({ where: { orgId } })).toBe(0);
    expect(await dbInternal.ledgerAccount.count({ where: { orgId, iban: PAYPAL_ACCOUNT_ID } })).toBe(0);
    expect((await dbInternal.bankStatementImport.findFirstOrThrow({ where: { orgId, format: "PAYPAL" } })).archiveJson).toBeNull();
  });
});

describe("Ablauf und Fehler", () => {
  it("abgelaufene Freigabe: nur dieses Konto wartet, der Stand bleibt, nach der Erneuerung läuft es weiter", async () => {
    const orgId = await mkOrg("Ablauf");
    online.accounts = [remote(), remote({ externalId: "k2", iban: FEED_IBAN_2, bankName: "Zweitbank" })];
    const id = await connectFeed(orgId, "ONLINE", file(), "tester", NOW);
    online.accounts[0] = remote({ needsRenewal: true });
    await dbInternal.bankConnection.updateMany({ where: { id }, data: { nextAutoAt: at(-1) } });
    const sum = await runBankFetchJob(at(5));
    expect(sum).toMatchObject({ connections: 1, accounts: 2, scaRequired: 1, errors: 0 });
    expect(await conn(id)).toMatchObject({ state: "SCA_REQUIRED", autoEnabled: true, lastErrorCode: "CONSENT_EXPIRED" });
    const overview = await loadBankOverview(orgId, at(6));
    expect(overview.accounts.filter((a) => a.source === "ONLINE").map((a) => [a.name, a.health])).toEqual([["Musterbank", "EXPIRED"], ["Zweitbank", "OK"]]);
    expect((await notes(orgId)).map((n) => n.title)).toEqual(["Die Freigabe deiner Bank ist abgelaufen. Es kommen keine neuen Umsätze mehr. Bitte erneut freigeben."]);
    // Am naechsten Tag dieselbe Lage: keine zweite Meldung.
    await dbInternal.bankConnection.updateMany({ where: { id }, data: { nextAutoAt: at(-1) } });
    await runBankFetchJob(at(24 * 60));
    expect(await notes(orgId)).toHaveLength(1);

    online.accounts[0] = remote({ consentUntil: new Date("2468-01-01T00:00:00Z") });
    await dbInternal.bankConnection.updateMany({ where: { id }, data: { nextAutoAt: at(-1) } });
    expect(await runBankFetchJob(at(48 * 60))).toMatchObject({ scaRequired: 0, errors: 0 });
    expect(await conn(id)).toMatchObject({ state: "READY", lastErrorCode: null });
  });

  it("erinnert 14 Tage vor dem Ablauf genau einmal", async () => {
    const orgId = await mkOrg("Erinnerung");
    online.accounts = [remote({ consentUntil: new Date("2467-03-30T08:00:00Z") })];
    await connectFeed(orgId, "ONLINE", file(), "tester", NOW);
    await dbInternal.bankConnection.updateMany({ where: { orgId }, data: { nextAutoAt: new Date("2468-01-01T00:00:00Z") } });
    await runBankFetchJob(NOW);
    expect(await notes(orgId)).toHaveLength(0);
    await runBankFetchJob(new Date("2467-03-17T08:00:00Z"));
    await runBankFetchJob(new Date("2467-03-18T08:00:00Z"));
    expect((await notes(orgId)).map((n) => [n.title, n.link])).toEqual([["Die Freigabe deiner Bank läuft am 30.03.2467 ab. Bitte rechtzeitig erneut freigeben.", "/bankabgleich/verbinden"]]);
  });

  it("abgelehnte Zugangsdaten schalten den Abruf aus, ein Ausfall des Dienstes nicht", async () => {
    const orgId = await mkOrg("Fehler");
    const id = await connectFeed(orgId, "ONLINE", file(), "tester", NOW);
    online.error = "SERVICE_UNREACHABLE";
    await dbInternal.bankConnection.updateMany({ where: { id }, data: { nextAutoAt: at(-1) } });
    await runBankFetchJob(at(5));
    const after = await conn(id);
    expect(after).toMatchObject({ state: "READY", autoEnabled: true, lastErrorCode: "SERVICE_UNREACHABLE" });
    expect(after.nextAutoAt!.getTime() - at(5).getTime()).toBe(2 * 3_600_000);
    online.error = "CREDENTIALS_REJECTED";
    await dbInternal.bankConnection.updateMany({ where: { id }, data: { nextAutoAt: at(-1) } });
    await runBankFetchJob(at(10));
    expect(await conn(id)).toMatchObject({ state: "ERROR", autoEnabled: false, nextAutoAt: null, lastErrorCode: "CREDENTIALS_REJECTED", leaseUntil: null });
    expect((await runsOf(id)).map((r) => r.result)).toEqual(["SERVICE_UNREACHABLE", "CREDENTIALS_REJECTED"]);
    expect((await notes(orgId)).map((n) => n.title)).toEqual(["Die Zugangsdaten für den automatischen Kontoabruf gelten nicht mehr. Bitte das Konto neu verbinden."]);
  });

  it("Trennen löscht die Zugangsdaten und behält Umsätze und Protokoll; danach lässt sich neu verbinden", async () => {
    const orgId = await mkOrg("Trennen");
    const id = await connectFeed(orgId, "ONLINE", file(), "tester", NOW);
    online.transactions.set("k1", [tx({})]);
    await startFeedFetch(orgId, id, {}, "tester", at(2));
    await disconnectFeed(orgId, id, "tester", at(3));
    expect(await conn(id)).toMatchObject({ state: "ARCHIVED", secretEnc: null, autoEnabled: false });
    expect(await stored(orgId)).toHaveLength(1);
    await expect(startFeedFetch(orgId, id, {}, "tester", at(9))).rejects.toThrow(NotFoundError);
    const again = await connectFeed(orgId, "ONLINE", file(), "tester", at(10));
    expect(again).not.toBe(id);
    expect((await startFeedFetch(orgId, again, {}, "tester", at(12))).runs).toMatchObject([{ importedCount: 0, duplicateCount: 1 }]);
  });
});
