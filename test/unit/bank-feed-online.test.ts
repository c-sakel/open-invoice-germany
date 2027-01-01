/** Kontoinformationsdienst und PayPal hinter der Naht: Zugangsdatei, Entschluesselung, Umsatzgestalt, Fehlercodes. Ohne Netz. */
import { createPrivateKey } from "node:crypto";
import { describe, expect, it } from "vitest";
import { openBankingFeed, openEnvelope, readKeyFile } from "@/domain/bank-feed/open-banking-io";
import { paypalEvent, paypalFeed } from "@/domain/bank-feed/paypal-feed";
import { createFeedTransport } from "@/domain/bank-feed/transport";
import { decimalToCents } from "@/domain/bank-feed/amount";
import { PAYPAL_ACCOUNT_ID } from "@/domain/bank/csv/paypal";
import { FEED_IBAN, fakeTransport, keyFile, seal } from "../helpers/bank-feeds";

const ALL = { includeDebits: true };

describe("Beträge", () => {
  it("liest Dezimaltext ohne Rundung und lehnt Bruchteile von Cent ab", () => {
    expect([decimalToCents("12.3"), decimalToCents("-0.05"), decimalToCents("1000"), decimalToCents("7.5000")]).toEqual([1230, -5, 100000, 750]);
    for (const bad of ["12,30", "1.005", "", "1e3", "99999999999"]) expect(() => decimalToCents(bad), bad).toThrow("SERVICE_ANSWER");
  });
});

describe("Zugangsdatei", () => {
  it("nimmt nur Schlüssel und Zugangsschlüssel und verlangt die feste Adresse des Dienstes", () => {
    const { text } = keyFile();
    expect(Object.keys(readKeyFile(text)).sort()).toEqual(["apiKey", "privateKey"]);
    for (const url of ["https://open-banking.io.example.org", "http://open-banking.io", "https://open-banking.io:8443", "https://user@open-banking.io", "https://example.org"]) {
      expect(() => readKeyFile(keyFile({ apiBaseUrl: url }).text), url).toThrow("KEY_FILE_INVALID");
    }
    expect(() => readKeyFile(keyFile({ scheme: "anders" }).text)).toThrow("KEY_FILE_INVALID");
    expect(() => readKeyFile("kein json")).toThrow("KEY_FILE_INVALID");
  });

  it("ein Umschlag für einen anderen Schlüssel lässt sich nicht öffnen", () => {
    const mine = keyFile();
    const key = createPrivateKey({ key: Buffer.from(readKeyFile(mine.text).privateKey, "base64"), format: "der", type: "pkcs8" });
    expect(openEnvelope(key, seal(mine.publicKey, { a: 1 }))).toEqual({ a: 1 });
    expect(() => openEnvelope(key, seal(keyFile().publicKey, { a: 1 }))).toThrow("KEY_FILE_INVALID");
  });
});

describe("Kontoinformationsdienst", () => {
  const file = keyFile();
  const secret = JSON.stringify(readKeyFile(file.text));
  const enc = (v: unknown) => seal(file.publicKey, v);
  const account = (over: Record<string, unknown> = {}) => ({
    id: "konto-1", aspspName: "Musterbank", currency: "EUR", needsReconnect: false,
    enc: enc({ iban: FEED_IBAN, accountName: "Geschäftskonto" }), displayNameEnc: null, uidEnc: enc({ uid: "uid-1" }),
    balances: [{ type: "ITAV", currency: "EUR", referenceDate: "2031-05-06", enc: enc({ amount: "1.00" }) }, { type: "CLBD", currency: "EUR", referenceDate: "2031-05-06", enc: enc({ amount: "1234.56" }) }],
    ...over,
  });
  const connections = [{ aspspName: "Musterbank", validUntil: "2031-10-01T00:00:00Z", status: "Active", isLive: true, accountIds: ["konto-1"] }];
  const tx = (id: string, over: Record<string, unknown>, details: Record<string, unknown>) => ({
    id, currency: "EUR", creditDebitIndicator: "CRDT", status: "BOOK", bookingDate: "2031-05-05", valueDate: "2031-05-05", bankTransactionCode: null, enc: enc({ amount: "119.00", ...details }), ...over,
  });

  it("liest Konto, gebuchten Saldo und Ablauf der Freigabe; Konten ohne IBAN entfallen", async () => {
    const { transport, requests } = fakeTransport((p) => (p === "/api/accounts" ? [account(), account({ id: "karte", enc: enc({ iban: null }) })] : connections));
    expect(await openBankingFeed(transport).listAccounts(secret)).toEqual([
      { externalId: "konto-1", iban: FEED_IBAN, bankName: "Musterbank", name: "Geschäftskonto", currency: "EUR", consentUntil: new Date("2031-10-01T00:00:00Z"), needsRenewal: false, balanceCents: 123456, balanceAt: new Date("2031-05-06") },
    ]);
    expect(requests.every((r) => r.url.startsWith("https://open-banking.io/api/"))).toBe(true);
  });

  it("stößt den Abruf nur für verbundene Konten an und meldet abgelaufene als zu erneuern", async () => {
    const { transport, requests } = fakeTransport((p) => (p === "/api/accounts" ? [account(), account({ id: "konto-2", needsReconnect: true })] : p === "/api/sync" ? { failures: [{ accountId: "konto-1", reason: "rate_limited" }] } : connections));
    const feed = openBankingFeed(transport);
    await feed.refresh(secret, ["konto-1", "konto-2"]);
    expect(JSON.parse(requests.at(-1)!.body!)).toEqual({ items: [{ accountId: "konto-1", uid: "uid-1" }] });
    expect((await feed.listAccounts(secret)).map((a) => a.needsRenewal)).toEqual([false, true]);
  });

  it("übernimmt nur gebuchte EUR-Umsätze, Gegenseite je Richtung, Rücklastschrift als Rückbuchung", async () => {
    const items = [
      tx("t4", { status: "PDNG" }, {}),
      tx("t3", { creditDebitIndicator: "DBIT", bankTransactionCode: "PMNT-RDDT-UPDD" }, { amount: "-50.00", creditorName: "Kunde Muster", referenceNumber: "E2E-3" }),
      tx("t2", { creditDebitIndicator: "DBIT" }, { amount: "20.00", creditorName: "Laden Muster", remittanceInformation: ["Einkauf", "Mai"], referenceNumber: "NOTPROVIDED" }),
      tx("t1", {}, { debtorName: "Kunde  Muster", debtorIban: FEED_IBAN, remittanceInformation: "Rechnung RE-1" }),
      tx("t0", { currency: "USD" }, {}),
    ];
    const { transport, requests } = fakeTransport(() => ({ items, total: 5 }));
    const feed = openBankingFeed(transport);
    const all = await feed.fetch(secret, "konto-1", "2031-05-01", "2031-05-06", ALL);
    expect(all.transactions.map((t) => [t.acctSvcrRef, t.direction, t.amountCents, t.counterpartyName, t.remittance, t.endToEndId, t.isReturn])).toEqual([
      ["t1", "CRDT", 11900, "Kunde Muster", "Rechnung RE-1", null, false],
      ["t2", "DBIT", 2000, "Laden Muster", "Einkauf Mai", null, false],
      ["t3", "DBIT", 5000, "Kunde Muster", "", "E2E-3", true],
    ]);
    expect(all).toMatchObject({ entryCount: 5, skippedReasons: { NOT_BOOKED: 1, NON_EUR: 1 } });
    expect(new URL(requests[0]!.url).searchParams.get("from")).toBe("2031-05-01");
    // Ohne Buchhaltung bleiben Ausgaben weg, Rücklastschriften nicht.
    expect((await feed.fetch(secret, "konto-1", "2031-05-01", "2031-05-06", { includeDebits: false })).transactions.map((t) => t.acctSvcrRef)).toEqual(["t1", "t3"]);
  });

  it("übersetzt Ablehnungen in feste Codes", async () => {
    for (const [status, code] of [[401, "CREDENTIALS_REJECTED"], [403, "CREDENTIALS_REJECTED"], [429, "RATE_LIMITED_REMOTE"], [503, "SERVICE_UNREACHABLE"], [404, "SERVICE_ANSWER"]] as const) {
      await expect(openBankingFeed(fakeTransport(() => ({ status, json: { secret: "x" } })).transport).listAccounts(secret), String(status)).rejects.toThrow(code);
    }
    await expect(openBankingFeed(fakeTransport(() => ({ ganz: "anders" })).transport).listAccounts(secret)).rejects.toThrow("SERVICE_ANSWER");
  });
});

describe("PayPal", () => {
  const secret = JSON.stringify({ clientId: "A".repeat(30), clientSecret: "B".repeat(30) });
  const SCOPE = "openid https://uri.paypal.com/services/reporting/search/read";
  const token = { access_token: "tok", scope: SCOPE };
  const detail = (id: string, code: string, amount: string, over: Record<string, unknown> = {}, name = "Kunde Muster") => ({
    transaction_info: { transaction_id: id, transaction_event_code: code, transaction_initiation_date: "2031-05-05T22:30:00+0000", transaction_amount: { currency_code: "EUR", value: amount }, transaction_status: "S", ...over },
    payer_info: { payer_name: name === "" ? {} : { alternate_full_name: name } },
  });

  it("prüft Anmeldung und Recht getrennt", async () => {
    const rejected = paypalFeed(fakeTransport(() => ({ status: 401, json: {} })).transport);
    await expect(rejected.listAccounts(secret)).rejects.toThrow("CREDENTIALS_REJECTED");
    await expect(paypalFeed(fakeTransport(() => ({ ...token, scope: "openid" })).transport).listAccounts(secret)).rejects.toThrow("SEARCH_NOT_ENABLED");
    await expect(paypalFeed(fakeTransport((p) => (p.endsWith("/token") ? token : { status: 403, json: {} })).transport).listAccounts(secret)).rejects.toThrow("SEARCH_NOT_ENABLED");
    const ok = fakeTransport((p) => (p.endsWith("/token") ? token : { balances: [{ currency: "EUR", total_balance: { currency_code: "EUR", value: "99.10" } }], as_of_time: "2031-05-06T08:00:00Z" }));
    expect(await paypalFeed(ok.transport).listAccounts(secret)).toMatchObject([{ iban: PAYPAL_ACCOUNT_ID, balanceCents: 9910, bankName: "PayPal" }]);
  });

  it("trennt Zahlung und Gebühr, erkennt Erstattung und Umbuchung, lässt Einbehalte und Fremdwährung weg", async () => {
    const list = [
      detail("PAY1", "T0006", "119.00", { fee_amount: { currency_code: "EUR", value: "-3.31" }, invoice_id: "RE-1", transaction_subject: "Bestellung" }),
      detail("HOLD", "T1503", "-20.00"),
      detail("USD1", "T0006", "10.00", { transaction_amount: { currency_code: "USD", value: "10.00" } }),
      detail("REF1", "T1107", "-19.00", { paypal_reference_id: "PAY1" }, ""),
      detail("OUT1", "T0400", "-96.69", {}, ""),
      detail("PEND", "T0006", "5.00", { transaction_status: "P" }),
    ];
    const { transport } = fakeTransport((p) => (p.endsWith("/token") ? token : { transaction_details: list, total_pages: 1, total_items: 6 }));
    const res = await paypalFeed(transport).fetch(secret, "EUR", "2031-05-01", "2031-05-06", ALL);
    expect(res.transactions.map((t) => [t.endToEndId, t.direction, t.amountCents, t.counterpartyName, t.remittance, t.isReturn])).toEqual([
      ["PAY1", "CRDT", 11900, "Kunde Muster", "Bestellung Rechnung RE-1 Zahlung", false],
      ["PAY1-FEE", "DBIT", 331, "PayPal", "PayPal-Gebühr zu PAY1", false],
      ["REF1", "DBIT", 1900, "Kunde Muster", "Rückerstattung", true],
      ["OUT1", "DBIT", 9669, null, "Umbuchung auf das Bankkonto", false],
    ]);
    // 22:30 UTC im Mai ist in Berlin schon der nächste Tag.
    expect(res.transactions[0]!.bookingDate.toISOString().slice(0, 10)).toBe("2031-05-06");
    expect(res.skippedReasons).toEqual({ NO_BALANCE_EFFECT: 1, NON_EUR: 1, NOT_BOOKED: 1 });
  });

  it("teilt lange Zeiträume in Abfragen von höchstens 31 Tagen, blättert und zählt Doppeltes einmal", async () => {
    const { transport, requests } = fakeTransport((p, _r, url) => (p.endsWith("/token") ? token : { transaction_details: [detail("PAY1", "T0006", "1.00")], total_pages: url.searchParams.get("start_date")!.startsWith("2031-01") ? 2 : 1 }));
    const res = await paypalFeed(transport).fetch(secret, "EUR", "2031-02-01", "2031-03-31", ALL);
    const calls = requests.filter((r) => r.method === "GET").map((r) => new URL(r.url).searchParams);
    expect(calls.map((c) => [c.get("start_date"), c.get("end_date"), c.get("page")])).toEqual([
      ["2031-01-31T23:00:00Z", "2031-03-03T22:59:59Z", "1"],
      ["2031-01-31T23:00:00Z", "2031-03-03T22:59:59Z", "2"],
      ["2031-03-03T23:00:00Z", "2031-03-31T21:59:59Z", "1"],
    ]);
    expect(res.transactions).toHaveLength(1);
  });

  it("ordnet die Vorgangsarten ein", () => {
    expect(["T0000", "T0107", "T0200", "T0300", "T0400", "T1107", "T1201"].map((c) => paypalEvent(c)?.label)).toEqual([
      "Zahlung", "PayPal-Gebühr", "Währungsumrechnung", "Einzahlung vom Bankkonto", "Umbuchung auf das Bankkonto", "Rückerstattung", "Rückbuchung",
    ]);
    expect(["T1501", "T2101", "T1105", "T9700"].map(paypalEvent)).toEqual([null, null, null, null]);
  });
});

describe("Netzzugang der Dienste", () => {
  it("nur der feste Rechner, in Tests ohne Attrappe gar nicht", async () => {
    await expect(createFeedTransport("open-banking.io")({ method: "GET", url: "https://open-banking.io/api/accounts" })).rejects.toThrow("NETWORK_BLOCKED");
    const impl = (async () => new Response("{}", { status: 200 })) as typeof fetch;
    await expect(createFeedTransport("open-banking.io", impl)({ method: "GET", url: "https://example.org/" })).rejects.toThrow("NETWORK_BLOCKED");
    expect(await createFeedTransport("open-banking.io", impl)({ method: "GET", url: "https://open-banking.io/x" })).toEqual({ status: 200, json: {} });
  });
});
