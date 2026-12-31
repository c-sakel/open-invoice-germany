/**
 * CSV-Kontoauszuege durch denselben Import wie CAMT: Vorschau, Speicherung, Mandantentrennung, Duplikate bei ueberlappenden
 * Zeitraeumen und zwischen CSV und CAMT, Archiv, Upload-Route. Testjahr 2031, alle Inhalte erfunden.
 */
import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

const orgStore: { id: string | null } = vi.hoisted(() => ({ id: null }));
vi.mock("@/lib/org", () => ({ getActiveOrg: async () => ({ id: orgStore.id }) }));
vi.mock("@/lib/auth/server", () => ({ getCurrentUserId: async () => "user-test" }));

import { dbInternal } from "@/lib/db";
import { resetRateLimits } from "@/lib/rate-limit";
import { POST } from "@/app/api/bank-statements/route";
import { PAYPAL_ACCOUNT_ID } from "@/domain/bank/csv/paypal";
import { importBankStatement, type BankImportOptions } from "@/domain/bank/import";
import { buildCamt, type CamtBuilderEntry } from "../helpers/camt-builder";
import { encodeCsv, lines, OTHER, OWN, PAYPAL_HEADER, SAMPLES, SHOP } from "../helpers/bank-csv";

beforeEach(() => resetRateLimits());

async function mkOrg(accounting = true): Promise<string> {
  const { id } = await dbInternal.organization.create({
    data: { legalName: "Test GmbH", addressLine1: "Weg 1", postalCode: "10115", city: "Berlin", iban: OWN },
    select: { id: true },
  });
  if (accounting) await dbInternal.accountingSettings.create({ data: { orgId: id, enabled: true } });
  return id;
}
const csvImport = (orgId: string, text: string, opts: Partial<BankImportOptions> = {}) =>
  importBankStatement(orgId, encodeCsv(text), { actor: "t", source: "UI", accountIban: OWN, ...opts });
const camtImport = (orgId: string, entries: CamtBuilderEntry[]) =>
  importBankStatement(orgId, new TextEncoder().encode(buildCamt({ format: "053", version: 8, iban: OWN, entries })), { actor: "t", source: "UI" });
const stored = (orgId: string) => dbInternal.bankTransaction.findMany({ where: { orgId }, orderBy: [{ bookingDate: "asc" }, { amountCents: "asc" }] });

const HEAD = "Buchungstag;Name;IBAN;Verwendungszweck;Betrag";
const row = (day: string, name: string, iban: string, text: string, amount: string): string => [day, name, iban, text, amount].join(";");
/** Unterscheidet Dateien gleichen Inhalts (der Datei-Hash waere sonst gleich). */
const file = (...rows: string[]): string => lines(`Export ${randomUUID()}`, HEAD, ...rows);

describe("CSV-Import", () => {
  it("Vorschau speichert nichts und zeigt die ersten Umsätze; Import legt sie an und archiviert die Datei", async () => {
    const orgId = await mkOrg();
    const { text, encoding } = SAMPLES.sparkasseCamt!;
    const bytes = encodeCsv(text, encoding);
    const preview = await importBankStatement(orgId, bytes, { actor: "t", source: "UI", dryRun: true });
    expect(preview).toMatchObject({ status: "preview", format: "CSV", schemaVersion: "sparkasse-camt", importedCount: 2, skippedReasons: { NOT_BOOKED: 1 }, warnings: [] });
    expect(preview.sample).toHaveLength(2);
    expect(preview.sample![0]).toEqual({ bookingDate: "2031-05-05", amountCents: 11900, currency: "EUR", direction: "CRDT", counterpartyName: "Muster GmbH", remittance: "Rechnung RE-1001" });
    expect(await stored(orgId)).toHaveLength(0);

    const done = await importBankStatement(orgId, bytes, { actor: "t", source: "UI", fileName: "umsaetze.csv" });
    expect(done).toMatchObject({ status: "imported", importedCount: 2 });
    expect(done.sample).toBeUndefined();
    const rows = await stored(orgId);
    expect(rows.map((r) => [r.direction, r.amountCents, r.accountIban, r.counterpartyIban, r.status])).toEqual([["DBIT", 123456, OWN, SHOP, "OPEN"], ["CRDT", 11900, OWN, OTHER, "OPEN"]]);
    const imp = await dbInternal.bankStatementImport.findUniqueOrThrow({ where: { id: done.importId! } });
    expect(imp).toMatchObject({ format: "CSV", accountIban: OWN, debitsIncluded: true });
    expect([imp.periodFrom?.toISOString().slice(0, 10), imp.periodTo?.toISOString().slice(0, 10)]).toEqual(["2031-05-04", "2031-05-05"]);
    expect(JSON.parse(imp.archiveJson!)[0].path).toMatch(new RegExp(`^bank-statements/${orgId}/2031/[0-9a-f]{64}\\.csv$`));

    await expect(importBankStatement(orgId, bytes, { actor: "t", source: "UI" })).rejects.toMatchObject({ status: 409 });
  });

  it("ohne Buchhaltung nur Eingänge und kein Archiv", async () => {
    const orgId = await mkOrg(false);
    const done = await csvImport(orgId, SAMPLES.n26!.text);
    expect(done).toMatchObject({ importedCount: 1, skippedReasons: { OUTGOING: 1 } });
    expect((await stored(orgId)).map((r) => r.direction)).toEqual(["CRDT"]);
    expect((await dbInternal.bankStatementImport.findUniqueOrThrow({ where: { id: done.importId! } })).archiveJson).toBeNull();
  });

  it("trennt Mandanten: dieselbe Datei ist in jeder Firma neu", async () => {
    const [a, b] = [await mkOrg(), await mkOrg()];
    const { text } = SAMPLES.dkb!;
    expect((await csvImport(a, text)).importedCount).toBe(2);
    expect((await csvImport(b, text)).importedCount).toBe(2);
    expect(await stored(a)).toHaveLength(2);
  });

  it("überlappende Zeiträume: Bekanntes wird übersprungen, zwei gleiche Zahlungen am selben Tag bleiben zwei", async () => {
    const orgId = await mkOrg();
    const same = row("05.05.2031", "Muster GmbH", OTHER, "Beitrag", "10,00");
    expect((await csvImport(orgId, file(same, same, row("04.05.2031", "Beispiel AG", SHOP, "Miete", "-500,00")))).importedCount).toBe(3);
    // Zweite Datei: dieselben beiden, eine dritte gleiche und ein neuer Umsatz.
    const second = await csvImport(orgId, file(row("06.05.2031", "Beispiel AG", SHOP, "Strom", "-60,00"), same, same, same));
    expect(second).toMatchObject({ importedCount: 2, duplicateCount: 2, doubtfulCount: 0 });
    expect((await stored(orgId)).filter((r) => r.amountCents === 1000)).toHaveLength(3);
  });

  it("eine ähnliche zweite Zahlung aus demselben CSV-Format ist ein neuer Umsatz", async () => {
    const orgId = await mkOrg();
    await csvImport(orgId, file(row("05.05.2031", "Muster GmbH", OTHER, "Miete Januar und Februar 2031", "10,00")));
    expect(await csvImport(orgId, file(row("05.05.2031", "Muster GmbH", OTHER, "Miete Januar und Februar", "10,00")))).toMatchObject({ importedCount: 1, duplicateCount: 0 });
  });
});

describe("CSV und CAMT", () => {
  const credit = (over: Partial<CamtBuilderEntry["txs"][number]> = {}): CamtBuilderEntry => ({
    date: "2031-05-05",
    txs: [{ amountCents: 11900, name: "Muster GmbH", iban: OTHER, remittance: "Rechnung RE-1001", ...over }],
  });
  const line = row("05.05.2031", "Muster GmbH", OTHER, "Rechnung RE-1001", "119,00");

  it("erkennt denselben Umsatz in beide Richtungen, auch mit Referenz nur auf einer Seite", async () => {
    const a = await mkOrg();
    await camtImport(a, [credit({ endToEndId: "E2E-1" })]);
    expect(await csvImport(a, file(line))).toMatchObject({ importedCount: 0, duplicateCount: 1, doubtfulCount: 0 });
    const b = await mkOrg();
    await csvImport(b, file(line));
    expect(await camtImport(b, [credit({ endToEndId: "E2E-1" })])).toMatchObject({ importedCount: 0, duplicateCount: 1, doubtfulCount: 0 });
    // Danach bleibt auch die naechste CSV-Datei erkannt.
    expect((await csvImport(b, file(line))).importedCount).toBe(0);
  });

  it("verliert von zwei gleichen Zahlungen keine", async () => {
    const orgId = await mkOrg();
    await camtImport(orgId, [credit({ endToEndId: "A" })]);
    expect(await csvImport(orgId, file(line, line))).toMatchObject({ importedCount: 1, duplicateCount: 1 });
    expect(await stored(orgId)).toHaveLength(2);
    // Der volle CAMT-Auszug bringt nichts mehr dazu.
    expect((await camtImport(orgId, [credit({ endToEndId: "A" }), credit({ endToEndId: "B" })])).importedCount).toBe(0);
  });

  it("andere Gegenpartei bei gleichem Tag und Betrag ist ein eigener Umsatz", async () => {
    const orgId = await mkOrg();
    await camtImport(orgId, [credit()]);
    expect(await csvImport(orgId, file(row("05.05.2031", "Beispiel AG", SHOP, "Rechnung RE-1001", "119,00")))).toMatchObject({ importedCount: 1, doubtfulCount: 0 });
  });

  it("meldet Zweifelhaftes: gleiche Gegenpartei mit anderem Zweck wird angelegt, fehlender Zweck übersprungen", async () => {
    const orgId = await mkOrg();
    await camtImport(orgId, [credit()]);
    const other = await csvImport(orgId, file(row("05.05.2031", "Muster GmbH", OTHER, "Anzahlung Projekt", "119,00")), { dryRun: true });
    expect(other).toMatchObject({ importedCount: 1, doubtful: [{ imported: true, knownCounterpartyName: "Muster GmbH" }], warnings: ["DOUBTFUL_IMPORTED"] });
    const empty = await csvImport(orgId, file(row("05.05.2031", "Muster GmbH", OTHER, "", "119,00")), { dryRun: true });
    expect(empty).toMatchObject({ importedCount: 0, doubtful: [{ imported: false }] });
    expect(empty.warnings).toContain("DOUBTFUL_SKIPPED");
  });

  it("erkennt Umsätze der Commerzbank, deren Name nur im Text steht", async () => {
    const orgId = await mkOrg();
    await camtImport(orgId, [credit({ endToEndId: "E2E-1" }), { date: "2031-05-04", direction: "DBIT", txs: [{ amountCents: 123456, name: "Beispiel AG", iban: SHOP, remittance: "Büromöbel 4711" }] }]);
    expect(await csvImport(orgId, SAMPLES.commerzbank!.text)).toMatchObject({ importedCount: 0, duplicateCount: 2, doubtfulCount: 0 });
  });

  it("erkennt dieselben Umsätze in einem anderen CSV-Format", async () => {
    const orgId = await mkOrg();
    await csvImport(orgId, SAMPLES.sparkasseCamt!.text);
    expect(await csvImport(orgId, SAMPLES.moneymoney!.text)).toMatchObject({ importedCount: 0, duplicateCount: 2 });
  });

  it("Umsätze anderer Konten und Firmen zählen nie als bekannt", async () => {
    const [a, b] = [await mkOrg(), await mkOrg()];
    await camtImport(a, [credit()]);
    expect((await csvImport(b, file(line))).importedCount).toBe(1);
    expect((await csvImport(a, file(line), { accountIban: SHOP })).importedCount).toBe(1);
  });
});

describe("PayPal", () => {
  it("läuft ohne Rückfrage unter einer festen Kennung", async () => {
    const orgId = await mkOrg();
    const text = lines(PAYPAL_HEADER, '"05.05.2031","10:00","CEST","Muster GmbH","Zahlung","Abgeschlossen","EUR","119,00","-3,32","115,68","TX1","","RE-1001","","115,68","Haben"');
    const done = await importBankStatement(orgId, encodeCsv(text), { actor: "t", source: "API" });
    expect(done).toMatchObject({ importedCount: 2, warnings: ["ACCOUNT_WITHOUT_IBAN"] });
    expect((await stored(orgId)).map((r) => [r.accountIban, r.direction, r.amountCents])).toEqual([[PAYPAL_ACCOUNT_ID, "DBIT", 332], [PAYPAL_ACCOUNT_ID, "CRDT", 11900]]);
    // Ueberlappender Bericht: der Transaktionscode macht jeden Umsatz eindeutig.
    const again = lines(PAYPAL_HEADER, ...text.trim().split("\r\n").slice(1), '"06.05.2031","10:00","CEST","Muster GmbH","Zahlung","Abgeschlossen","EUR","5,00","0,00","5,00","TX2","","","","120,68","Haben"');
    expect(await importBankStatement(orgId, encodeCsv(again), { actor: "t", source: "API" })).toMatchObject({ importedCount: 1, duplicateCount: 2 });
  });
});

describe("andere Dateien", () => {
  it.each([
    ["PDF", "%PDF-1.7 ...", "NOT_CAMT", /PDF/],
    ["MT940", ":20:STARTUMS\r\n:25:12030000/202051", "NOT_CAMT", /MT940/],
    ["Text", "nur Text", "MALFORMED", /weder/],
  ])("%s wird mit klarer Meldung abgelehnt", async (_n, text, code, message) => {
    const orgId = await mkOrg(false);
    await expect(csvImport(orgId, text)).rejects.toMatchObject({ code, status: 422, message: expect.stringMatching(message) });
  });
});

describe("Upload-Route mit CSV", () => {
  interface Reply { error?: string; code?: string; result?: { importedCount: number }; csv?: { columns: string[]; rows: string[][]; accountMissing: boolean; signature: string; accounts: Array<{ key: string; label: string }> } }
  async function send(text: string, fields: Record<string, string> = {}): Promise<{ status: number; data: Reply }> {
    const form = new FormData();
    form.set("file", new File([new Uint8Array(encodeCsv(text))], "umsaetze.csv", { type: "text/csv" }));
    for (const [k, v] of Object.entries({ mode: "preview", ...fields })) form.set(k, v);
    const probe = new Request("http://x/api/bank-statements", { method: "POST", body: form });
    const buf = Buffer.from(await probe.arrayBuffer());
    const headers = new Headers({ "content-type": probe.headers.get("content-type") ?? "", "content-length": String(buf.byteLength) });
    const res = await POST(new Request("http://x/api/bank-statements", { method: "POST", headers, body: buf }));
    return { status: res.status, data: (await res.json()) as Reply };
  }

  it("fragt nach dem Konto, zeigt es nur maskiert und nimmt Auswahl oder IBAN", async () => {
    orgStore.id = await mkOrg();
    const ask = await send(SAMPLES.n26!.text);
    expect(ask).toMatchObject({ status: 422, data: { code: "CSV_ACCOUNT_REQUIRED", csv: { accountMissing: true, accounts: [{ label: "Firmenkonto, DE02 **** 2051" }] } } });
    expect(JSON.stringify(ask.data)).not.toContain(OWN);
    const key = ask.data.csv!.accounts[0]!.key;
    expect(await send(SAMPLES.n26!.text, { account: key })).toMatchObject({ status: 200, data: { result: { importedCount: 2 } } });
    expect(await send(SAMPLES.n26!.text, { account: "de89 3704 0044 0532 0130 00" })).toMatchObject({ status: 200 });
    expect(await send(SAMPLES.n26!.text, { account: "DE00 1234" })).toMatchObject({ status: 422, data: { code: "CSV_ACCOUNT_UNKNOWN" } });
    // Das Kennzeichen gilt nur in der eigenen Firma.
    orgStore.id = (await dbInternal.organization.create({ data: { legalName: "Andere GmbH", addressLine1: "Weg 2", postalCode: "10115", city: "Berlin" }, select: { id: true } })).id;
    expect(await send(SAMPLES.n26!.text, { account: key })).toMatchObject({ status: 422, data: { code: "CSV_ACCOUNT_UNKNOWN" } });
  });

  it("nimmt eine Zuordnung von Hand und lehnt unvollständige ab", async () => {
    orgStore.id = await mkOrg();
    const text = lines("Tag;Wer;Wofür;Wieviel", "05.05.2031;Muster GmbH;A;1,50");
    const ask = await send(text);
    expect(ask).toMatchObject({ status: 422, data: { code: "CSV_COLUMNS_UNKNOWN", csv: { columns: ["Tag", "Wer", "Wofür", "Wieviel"], rows: [["05.05.2031", "Muster GmbH", "A", "1,50"]] } } });
    const mapping = (columns: Record<string, number>): string => JSON.stringify({ delimiter: ";", headerRow: 0, columns });
    const account = ask.data.csv!.accounts[0]!.key;
    expect(await send(text, { account, mapping: mapping({ bookingDate: 0, name: 1 }) })).toMatchObject({ status: 400, data: { error: expect.stringMatching(/Betrag/) } });
    expect(await send(text, { account, mapping: "{" })).toMatchObject({ status: 400 });
    expect(await send(text, { account, mapping: mapping({ bookingDate: 0, name: 1, remittance: 2, amount: 3 }), mode: "commit" })).toMatchObject({ status: 201, data: { result: { importedCount: 1 } } });
  });
});
