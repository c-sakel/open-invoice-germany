/**
 * Wiedererkennung und Lesart von Umsaetzen: gleiche Merkmale mit verschiedenen Zahlern, Vorzeichen je Einzelposten, gebuchter
 * Betrag bei Fremdwaehrung, Gegenpartei bei Belastungen. Bestandsumsaetze (fruehere Lesart) bleiben erkannt. Testjahr 2457.
 */
import { randomUUID } from "node:crypto";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { dbInternal } from "@/lib/db";
import { resetRateLimits } from "@/lib/rate-limit";
import { importBankStatement } from "@/domain/bank/import";
import { notifyFetchDoubtful } from "@/domain/bank-fetch/notify";
import { parseCamt, transactionFingerprints, type LegacyTransaction } from "@/domain/bank/camt-parse";

const IBAN = "DE89370400440532013000";
const A = { name: "Zahler Alpha GmbH", iban: "GB82WEST12345698765432" };
const B = { name: "Zahler Beta KG", iban: "FR1420041010050500013M02606" };
const OWN = { name: "Eigene Firma GmbH", iban: IBAN };
const NOW = new Date("2457-04-01T10:00:00.000Z");

type Who = { name?: string; iban?: string };
interface Detail { amt?: string; txAmt?: string; ccy?: string; dir?: "CRDT" | "DBIT"; dbtr?: Who; cdtr?: Who; ref?: string; rtr?: string }
interface Entry { amt: string; dir?: "CRDT" | "DBIT"; ccy?: string; day?: string; details: Detail[] }

const party = (tag: string, w?: Who): string =>
  w ? `${w.name ? `<${tag}><Nm>${w.name}</Nm></${tag}>` : ""}${w.iban ? `<${tag}Acct><Id><IBAN>${w.iban}</IBAN></Id></${tag}Acct>` : ""}` : "";

function camt(entries: Entry[], version = 8, id = randomUUID()): string {
  const body = entries
    .map(
      (e) =>
        `<Ntry><Amt Ccy="${e.ccy ?? "EUR"}">${e.amt}</Amt><CdtDbtInd>${e.dir ?? "CRDT"}</CdtDbtInd><Sts>${version >= 8 ? "<Cd>BOOK</Cd>" : "BOOK"}</Sts><BookgDt><Dt>${e.day ?? "2457-03-02"}</Dt></BookgDt><NtryDtls>${e.details
          .map(
            (d) =>
              `<TxDtls>${d.amt ? `<Amt Ccy="${d.ccy ?? "EUR"}">${d.amt}</Amt>` : ""}${d.dir ? `<CdtDbtInd>${d.dir}</CdtDbtInd>` : ""}${d.txAmt ? `<AmtDtls><TxAmt><Amt Ccy="${d.ccy ?? "EUR"}">${d.txAmt}</Amt></TxAmt></AmtDtls>` : ""}<RltdPties>${party("Dbtr", d.dbtr)}${party("Cdtr", d.cdtr)}</RltdPties>${d.rtr ? `<RtrInf><Rsn><Cd>${d.rtr}</Cd></Rsn></RtrInf>` : ""}<RmtInf><Ustrd>${d.ref ?? "Beitrag"}</Ustrd></RmtInf></TxDtls>`,
          )
          .join("")}</NtryDtls></Ntry>`,
    )
    .join("");
  return `<?xml version="1.0" encoding="UTF-8"?><Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.053.001.${String(version).padStart(2, "0")}"><BkToCstmrStmt><Stmt><Id>${id.slice(0, 30)}</Id><Acct><Id><IBAN>${IBAN}</IBAN></Id></Acct>${body}</Stmt></BkToCstmrStmt></Document>`;
}

const parsed = (xml: string, includeDebits = true) => parseCamt(xml, { includeDebits });
const txs = (xml: string, includeDebits = true) => parsed(xml, includeDebits).statements[0].transactions;

async function mkOrg(): Promise<string> {
  return (await dbInternal.organization.create({ data: { legalName: "Umsatz GmbH", addressLine1: "Teststr. 1", postalCode: "10115", city: "Berlin", iban: IBAN }, select: { id: true } })).id;
}
const run = (orgId: string, xml: string) => importBankStatement(orgId, new TextEncoder().encode(xml), { actor: "t", source: "UI", now: NOW });
const names = async (orgId: string): Promise<Array<string | null>> =>
  (await dbInternal.bankTransaction.findMany({ where: { orgId }, select: { counterpartyName: true } })).map((r) => r.counterpartyName).sort();

/** Bestand so anlegen, wie ihn der fruehere Import gespeichert hat (alte Lesart, Fingerabdruck in Dateireihenfolge). */
async function storeLegacy(orgId: string, list: LegacyTransaction[]): Promise<void> {
  const imp = await dbInternal.bankStatementImport.create({
    data: { orgId, fileSha256: randomUUID(), format: "CAMT053", schemaVersion: "camt.053.001.08", entryCount: 0, importedCount: 0, duplicateCount: 0, skippedCount: 0, createdBy: "t" },
    select: { id: true },
  });
  const fps = transactionFingerprints(IBAN, list);
  for (const [i, t] of list.entries()) {
    await dbInternal.bankTransaction.create({
      data: {
        orgId, importId: imp.id, accountIban: IBAN, fingerprint: fps[i], bookingDate: t.bookingDate, valueDate: t.valueDate, amountCents: t.amountCents, currency: t.currency,
        direction: t.direction, counterpartyName: t.counterpartyName, counterpartyIban: t.counterpartyIban, remittance: t.remittance, endToEndId: t.endToEndId, status: t.isReturn ? "RETURN" : "OPEN", kind: t.kind,
      },
    });
  }
}

beforeEach(() => resetRateLimits());

describe("Zwei Zahler, gleicher Tag, Betrag und Zweck", () => {
  const a: Entry = { amt: "50.00", details: [{ dbtr: A }] };
  const b: Entry = { amt: "50.00", details: [{ dbtr: B }] };

  it("zweiter Auszug nennt B vor A: B kommt hinzu, A bleibt einmal", async () => {
    const orgId = await mkOrg();
    await run(orgId, camt([a]));
    const r = await run(orgId, camt([b, a]));
    expect([r.importedCount, r.duplicateCount]).toEqual([1, 1]);
    expect(await names(orgId)).toEqual([A.name, B.name]);
    const again = await run(orgId, camt([a, b]));
    expect([again.importedCount, again.duplicateCount]).toEqual([0, 2]);
  });

  it("derselbe Zahler zweimal bleibt zwei Umsätze; dritter gleicher Umsatz erhält die nächste Nummer", async () => {
    const orgId = await mkOrg();
    await run(orgId, camt([a, a]));
    const r = await run(orgId, camt([b, a, a]));
    expect([r.importedCount, r.duplicateCount]).toEqual([1, 2]);
    expect(await names(orgId)).toEqual([A.name, A.name, B.name]);
  });

  it("früherer Abruf ohne IBAN oder ohne Namen gilt als derselbe Umsatz", async () => {
    const orgId = await mkOrg();
    await run(orgId, camt([{ amt: "50.00", details: [{}] }, { amt: "60.00", details: [{ dbtr: { name: "Zahler Alpha" } }] }]));
    const r = await run(orgId, camt([a, { amt: "60.00", details: [{ dbtr: A }] }]));
    expect([r.importedCount, r.duplicateCount]).toEqual([0, 2]);
  });

  it("gleiche Zahl in anderer Währung ist ein eigener Umsatz", async () => {
    const orgId = await mkOrg();
    await run(orgId, camt([a]));
    const r = await run(orgId, camt([{ ...a, ccy: "USD", details: [{ dbtr: A, ccy: "USD" }] }, a]));
    expect([r.importedCount, r.duplicateCount]).toEqual([1, 1]);
  });

  it("schon entstandener Schaden (A doppelt, B fehlt): B wird beim nächsten Import ergänzt", async () => {
    const orgId = await mkOrg();
    const [t] = txs(camt([a]));
    await storeLegacy(orgId, [t, t]);
    const r = await run(orgId, camt([b, a]));
    expect([r.importedCount, r.duplicateCount]).toEqual([1, 1]);
    expect(await names(orgId)).toEqual([A.name, A.name, B.name]);
  });
});

describe("Vorzeichen je Einzelposten", () => {
  const mixed: Entry = { amt: "90.00", details: [{ amt: "100.00", dir: "CRDT", dbtr: A, ref: "RE-1" }, { amt: "10.00", dir: "DBIT", cdtr: B, ref: "Entgelt" }] };

  it("+100,00 und -10,00 ergeben den Eintrag +90,00", () => {
    expect(txs(camt([mixed])).map((t) => [t.direction, t.amountCents, t.counterpartyName])).toEqual([["CRDT", 10000, A.name], ["DBIT", 1000, B.name]]);
    expect(txs(camt([mixed]), false).map((t) => [t.direction, t.amountCents])).toEqual([["CRDT", 10000]]);
  });

  it("ohne Vorzeichen je Posten (Version 02) gilt der gebuchte Betrag als ein Umsatz, mit Warnung", async () => {
    const xml = camt([{ amt: "90.00", details: [{ txAmt: "100.00", dbtr: A, ref: "RE-1" }, { txAmt: "10.00", dbtr: B, ref: "RE-2" }] }], 2);
    const p = parsed(xml);
    expect(p.mergedBatches).toBe(1);
    expect(p.statements[0].transactions.map((t) => [t.direction, t.amountCents, t.remittance, t.counterpartyName])).toEqual([["CRDT", 9000, "RE-1 RE-2", null]]);
    const r = await run(await mkOrg(), xml);
    expect(r.warnings).toContain("BATCH_MERGED");
  });

  it("Bestand in früherer Lesart (110,00) wird erkannt, nichts doppelt", async () => {
    const orgId = await mkOrg();
    const v2: Entry = { amt: "90.00", day: "2457-03-05", details: [{ txAmt: "100.00", dbtr: A, ref: "RE-1" }, { txAmt: "10.00", dbtr: B, ref: "RE-2" }] };
    for (const [e, v] of [[mixed, 8], [v2, 2]] as const) {
      const [first] = txs(camt([e], v), false);
      const old = v === 8 ? [first, { ...first, amountCents: 1000, remittance: "Entgelt", counterpartyName: B.name, counterpartyIban: B.iban }] : (first.legacy ?? []);
      expect(old.map((t) => t.amountCents)).toEqual([10000, 1000]);
      await storeLegacy(orgId, old);
      const r = await run(orgId, camt([e], v));
      expect(r.importedCount).toBe(0);
    }
  });
});

describe("Gebuchter Betrag und Fremdwährung", () => {
  const usd: Entry = { amt: "92.00", details: [{ txAmt: "100.00", ccy: "USD", dbtr: A, ref: "INV-7" }] };

  it("Version 02: 92,00 EUR gebucht statt 100,00 USD", () => {
    expect(txs(camt([usd], 2)).map((t) => [t.amountCents, t.currency])).toEqual([[9200, "EUR"]]);
  });

  it("Bestand mit 100,00 USD bleibt erkannt", async () => {
    const orgId = await mkOrg();
    const old = txs(camt([usd], 2))[0].legacy ?? [];
    expect(old.map((t) => [t.amountCents, t.currency])).toEqual([[10000, "USD"]]);
    await storeLegacy(orgId, old);
    const r = await run(orgId, camt([usd], 2));
    expect([r.importedCount, r.duplicateCount]).toEqual([0, 1]);
  });
});

describe("Gegenpartei", () => {
  let orgId: string;
  beforeAll(async () => {
    orgId = await mkOrg();
    await dbInternal.accountingSettings.create({ data: { orgId, enabled: true } });
  });

  it("Belastung: Empfänger statt eigener Firma, Gutschrift: Zahler", () => {
    const list = txs(camt([{ amt: "20.00", dir: "DBIT", details: [{ dbtr: OWN, cdtr: B }] }, { amt: "30.00", details: [{ dbtr: A, cdtr: OWN }] }]));
    expect(list.map((t) => [t.counterpartyName, t.counterpartyIban])).toEqual([[B.name, B.iban], [A.name, A.iban]]);
  });

  it("nur die eigene Seite angegeben: keine Gegenpartei", () => {
    const list = txs(camt([{ amt: "20.00", dir: "DBIT", details: [{ dbtr: OWN }] }, { amt: "4.00", dir: "DBIT", details: [{ dbtr: { name: OWN.name } }] }]));
    expect(list.map((t) => [t.counterpartyName, t.counterpartyIban])).toEqual([[null, null], [null, null]]);
  });

  it("Rückgaben nennen die Parteien der ursprünglichen Zahlung", () => {
    const list = txs(
      camt([
        { amt: "20.00", dir: "DBIT", details: [{ dbtr: A, cdtr: { name: OWN.name }, rtr: "MD06" }] },
        { amt: "30.00", details: [{ dbtr: { name: OWN.name }, cdtr: B, rtr: "AC04" }] },
      ]),
    );
    expect(list.map((t) => t.counterpartyName)).toEqual([A.name, B.name]);
  });

  it("Bestand mit eigener Firma als Gegenpartei wird erkannt; von zwei gleichen Belastungen ist nur eine neu", async () => {
    const paid: Entry = { amt: "20.00", dir: "DBIT", details: [{ dbtr: OWN, cdtr: B }] };
    const old = txs(camt([paid]))[0].legacy ?? [];
    expect(old.map((t) => t.counterpartyName)).toEqual([OWN.name]);
    await storeLegacy(orgId, old);
    const r = await run(orgId, camt([{ ...paid, details: [{ dbtr: OWN, cdtr: A }] }, paid]));
    expect([r.importedCount, r.duplicateCount]).toEqual([1, 1]);
  });
});

describe("Wechsel des Auszugsformats: Bestand mit eigenen Angaben oder ohne IBAN", () => {
  // Bestand wie frueher gelesen; der neue Auszug nennt dieselbe Zahlung vollstaendig bzw. mit anderer eigener Seite.
  const paid = (cdtr: Who, dbtr?: Who): Entry => ({ amt: "20.00", dir: "DBIT", details: [{ dbtr, cdtr }] });
  const got = (dbtr: Who, cdtr?: Who): Entry => ({ amt: "50.00", details: [{ dbtr, cdtr }] });
  const stored = (e: Entry, name: string | null, iban: string | null): LegacyTransaction => ({ ...txs(camt([e]))[0], legacy: undefined, counterpartyName: name, counterpartyIban: iban }) as LegacyTransaction;
  const orgWithDebits = async (): Promise<string> => {
    const orgId = await mkOrg();
    await dbInternal.accountingSettings.create({ data: { orgId, enabled: true } });
    return orgId;
  };

  const cases: Array<[string, Entry, string | null, string | null]> = [
    ["Gutschrift, Zahler mit eigener IBAN", got(A, OWN), A.name, IBAN],
    ["Gutschrift, nur eigene IBAN", got(A), null, IBAN],
    ["Belastung, eigene Firma mit eigener IBAN", paid(B), "Umsatz GmbH", IBAN],
    ["Belastung, eigene Firma ohne IBAN", paid(B), "Umsatz GmbH", null],
    ["Belastung, abweichender eigener Name ohne IBAN, neuer Auszug mit IBAN", paid(B, OWN), OWN.name, null],
    ["Belastung, eigene Firma mit IBAN der Gegenpartei", paid({ name: B.name }), "UMSATZ GMBH", B.iban],
  ];
  for (const [title, entry, name, iban] of cases) {
    it(`${title}: kein zweites Mal, zwei gleiche Umsätze bleiben zwei`, async () => {
      const orgId = await orgWithDebits();
      await storeLegacy(orgId, [stored(entry, name, iban)]);
      const r = await run(orgId, camt([entry]));
      expect([r.importedCount, r.duplicateCount]).toEqual([0, 1]);
      const twice = await run(orgId, camt([entry, entry]));
      expect([twice.importedCount, twice.duplicateCount]).toEqual([1, 1]);
      const again = await run(orgId, camt([entry, entry], 2));
      expect([again.importedCount, again.duplicateCount]).toEqual([0, 2]);
    });
  }

  it("Sammler in früherer Lesart ohne IBAN wird erkannt; fehlt ein Teil, ist er neu", async () => {
    const orgId = await orgWithDebits();
    const usd: Entry = { amt: "92.00", details: [{ txAmt: "100.00", ccy: "USD", dbtr: A, ref: "INV-7" }] };
    const batch: Entry = { amt: "90.00", details: [{ txAmt: "100.00", dbtr: A, ref: "RE-1" }, { txAmt: "10.00", dbtr: B, ref: "RE-2" }] };
    for (const e of [usd, batch]) {
      const old = (txs(camt([e], 2))[0].legacy ?? []).map((t) => ({ ...t, counterpartyIban: null }));
      await storeLegacy(orgId, old);
      const r = await run(orgId, camt([e], 2));
      expect([r.importedCount, r.duplicateCount]).toEqual([0, 1]);
    }
    const other = await orgWithDebits();
    await storeLegacy(other, (txs(camt([batch], 2))[0].legacy ?? []).slice(0, 1));
    expect((await run(other, camt([batch], 2))).importedCount).toBe(1);
  });

  it("eindeutige Gegenpartei geht vor: eigene Angaben nehmen keinem bekannten Umsatz den Platz weg", async () => {
    for (const order of [[A, B], [B, A]]) {
      const orgId = await orgWithDebits();
      await storeLegacy(orgId, [stored(paid(B), OWN.name, IBAN), stored(paid(A), "Zahler Alpha", null)]);
      const r = await run(orgId, camt(order.map((w) => paid(w, OWN))));
      expect([r.importedCount, r.duplicateCount]).toEqual([0, 2]);
    }
  });

  it("anderer Zahler mit eigener IBAN im Bestand bleibt ein eigener Umsatz", async () => {
    const orgId = await orgWithDebits();
    await storeLegacy(orgId, [stored(got(A, OWN), A.name, IBAN)]);
    const r = await run(orgId, camt([got(B, OWN), got(A, OWN)]));
    expect([r.importedCount, r.duplicateCount]).toEqual([1, 1]);
    expect(await names(orgId)).toEqual([A.name, B.name]);
  });
});

describe("Gleiche Merkmale in getrennten Auszügen: verschiedene Empfänger sind nie derselbe Umsatz", () => {
  // Der eigene Name steht in den Stammdaten: die frühere Lesart der Belastung nennt niemanden als Gegenpartei.
  const paid = (cdtr: Who, dbtr: Who = { name: "Umsatz GmbH", iban: IBAN }): Entry => ({ amt: "20.00", dir: "DBIT", details: [{ dbtr, cdtr }] });
  const got = (dbtr: Who): Entry => ({ amt: "50.00", details: [{ dbtr }] });
  const orgWithDebits = async (): Promise<string> => {
    const orgId = await mkOrg();
    await dbInternal.accountingSettings.create({ data: { orgId, enabled: true } });
    return orgId;
  };
  const both = async (first: Entry, second: Entry) => {
    const orgId = await orgWithDebits();
    await run(orgId, camt([first]));
    const r = await run(orgId, camt([second]));
    return { orgId, r, all: await names(orgId) };
  };

  it("zwei Überweisungen an verschiedene Empfänger: die zweite kommt hinzu", async () => {
    for (const own of [undefined, OWN, { name: "Umsatz GmbH" }, {}]) {
      const { r, all } = await both(paid(A, own), paid(B, own));
      expect([r.importedCount, r.duplicateCount, r.doubtful]).toEqual([1, 0, []]);
      expect(all).toEqual([A.name, B.name]);
    }
  });

  it("auch ohne IBAN und auch bei gemeinsamer IBAN (Zahlungsdienst), wenn die Namen eindeutig verschieden sind", async () => {
    expect((await both(paid({ name: "Anna Schulz" }), paid({ name: "Bernd Maier" }))).r).toMatchObject({ importedCount: 1, duplicateCount: 0 });
    const { r } = await both(paid({ name: "Bäckerei Krume", iban: A.iban }), paid({ name: "Druckhaus Nord", iban: A.iban }));
    expect(r).toMatchObject({ importedCount: 1, duplicateCount: 0, warnings: expect.arrayContaining(["DOUBTFUL_IMPORTED"]) });
    expect(r.doubtful).toMatchObject([{ counterpartyName: "Druckhaus Nord", knownCounterpartyName: "Bäckerei Krume", imported: true }]);
  });

  const doubt: Array<[string, Who, Who]> = [
    ["Umlaut anders geschrieben", { name: "Mueller" }, { name: "Müller" }],
    ["Vor- und Nachname vertauscht", { name: "Max Mustermann" }, { name: "Mustermann, Max" }],
    ["Name gekürzt", { name: "Zahler Alpha" }, { name: "Zahler Alpha Handels KG" }],
    ["Gegenpartei fehlt im Bestand", {}, A],
  ];
  for (const [title, a, b] of doubt) {
    it(`${title}: übersprungen, aber genannt`, async () => {
      for (const make of [paid, got]) {
        const { r } = await both(make(a), make(b));
        expect([r.importedCount, r.duplicateCount]).toEqual([0, 1]);
        expect(r.warnings).toContain("DOUBTFUL_SKIPPED");
        expect(r.doubtful).toMatchObject([
          { bookingDate: "2457-03-02", amountCents: make === paid ? 2000 : 5000, counterpartyName: b.name, knownCounterpartyName: a.name ?? null, imported: false },
        ]);
      }
    });
  }

  it("ähnlicher Name ohne IBAN: übernommen und als mögliche Dublette genannt", async () => {
    const { r } = await both(got({ name: "Autohaus Berg GmbH" }), got({ name: "Berg Fahrzeuge KG" }));
    expect([r.importedCount, r.duplicateCount]).toEqual([1, 0]);
    expect(r.doubtful).toMatchObject([{ counterpartyName: "Berg Fahrzeuge KG", knownCounterpartyName: "Autohaus Berg GmbH", imported: true }]);
  });

  it("derselbe Umsatz erneut: kein Hinweis, auch wenn nur ein Auszug die IBAN nennt", async () => {
    for (const second of [paid(A), paid({ name: "ZAHLER ALPHA GMBH" })]) {
      const { r } = await both(paid(A), second);
      expect([r.importedCount, r.duplicateCount, r.doubtful, r.doubtfulCount]).toEqual([0, 1, [], 0]);
    }
  });

  it("Vorschau nennt die zweifelhaften Umsätze schon vor dem Import; das Protokoll hält sie fest", async () => {
    const orgId = await orgWithDebits();
    await run(orgId, camt([got({ name: "Mueller" })]));
    const xml = camt([got({ name: "Müller" })]);
    const preview = await importBankStatement(orgId, new TextEncoder().encode(xml), { actor: "t", source: "UI", now: NOW, dryRun: true });
    expect(preview.doubtful).toHaveLength(1);
    const r = await run(orgId, xml);
    const log = await dbInternal.activityLog.findFirstOrThrow({ where: { orgId, entityId: r.importId ?? "" }, select: { dataJson: true } });
    expect(JSON.parse(log.dataJson ?? "{}")).toMatchObject({ doubtful: [{ bookingDate: "2457-03-02", amountCents: 5000, counterpartyName: "Müller", imported: false }] });
  });

  it("automatischer Abruf: je zweifelhaftem Umsatz genau eine Benachrichtigung, auch bei überlappendem Abruf", async () => {
    const { orgId, r } = await both(got({ name: "Mueller" }), got({ name: "Müller" }));
    for (let i = 0; i < 2; i++) await notifyFetchDoubtful(orgId, "zugang", r, NOW);
    const notes = await dbInternal.notification.findMany({ where: { orgId, type: "BANK_FETCH_ACTION" }, select: { title: true, link: true } });
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatchObject({ link: "/bankabgleich", title: expect.stringMatching(/02\.03\.2457.*50,00.*Müller \(vorhanden: Mueller\)/) });
  });
});
