/**
 * CAMT-Leser mit Belastungen, Rueckgaben eigener Zahlungen und Salden (nur bei eingeschalteter Buchhaltung).
 * Ohne `includeDebits` bleibt das Ergebnis exakt wie bisher. Testjahr 2456.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseCamt } from "@/domain/bank/camt-parse";
import { CamtFormatError } from "@/domain/bank/errors";
import { buildCamt } from "../helpers/camt-builder";

const fixture = (name: string): string => readFileSync(join(__dirname, "../fixtures/camt", name), "utf8");
const day = (s: string): Date => new Date(`${s}T00:00:00.000Z`);
const IBAN = "DE89370400440532013000";

function bal(code: string, amount: string, dir: "CRDT" | "DBIT", date: string, dateTag: "Dt" | "DtTm" = "Dt"): string {
  return `<Bal><Tp><CdOrPrtry><Cd>${code}</Cd></CdOrPrtry></Tp><Amt Ccy="EUR">${amount}</Amt><CdtDbtInd>${dir}</CdtDbtInd><Dt><${dateTag}>${date}</${dateTag}></Dt></Bal>`;
}

function withBalances(balances: string[]): string {
  const xml = buildCamt({ format: "053", version: 8, iban: IBAN, entries: [{ date: "2456-05-02", txs: [{ amountCents: 100, remittance: "A" }] }] });
  return xml.replace("</Acct>", `</Acct>${balances.join("")}`);
}

describe("CAMT-Leser: Belastungen und Rueckgaben", () => {
  it("ohne includeDebits: Ergebnis wie bisher (Zaehler, Gruende, keine Salden)", () => {
    const xml = fixture("camt053-v08-belastungen.xml");
    for (const r of [parseCamt(xml), parseCamt(xml, { includeDebits: false })]) {
      expect(r.entryCount).toBe(11);
      expect(r.skippedCount).toBe(6);
      expect(r.skippedReasons).toEqual({ OUTGOING: 3, RETURN_OF_OUTGOING: 2, NOT_BOOKED: 1 });
      expect(r.balanceOutOfRange).toBe(0);
      const st = r.statements[0]!;
      expect(st.balances).toEqual([]);
      expect(st.transactions.map((t) => [t.amountCents, t.direction, t.isReturn, t.kind])).toEqual([
        [11900, "CRDT", false, "REGULAR"],
        [11900, "DBIT", true, "REGULAR"],
        [2000, "CRDT", true, "REGULAR"],
        [3000, "CRDT", false, "REGULAR"],
        [700, "DBIT", true, "REGULAR"],
      ]);
    }
  });

  it("mit includeDebits: Belastung REGULAR, Rueckgabe eigener Zahlung OWN_RETURN, Ruecklastschrift bleibt Rueckgabe", () => {
    const r = parseCamt(fixture("camt053-v08-belastungen.xml"), { includeDebits: true });
    expect(r.entryCount).toBe(11);
    expect(r.skippedCount).toBe(2);
    expect(r.skippedReasons).toEqual({ ZERO_AMOUNT: 1, NOT_BOOKED: 1 });
    const tx = r.statements[0]!.transactions;
    expect(tx.map((t) => [t.amountCents, t.direction, t.isReturn, t.isReversal, t.kind])).toEqual([
      [11900, "CRDT", false, false, "REGULAR"],
      [490, "DBIT", false, false, "REGULAR"],
      [5000, "CRDT", false, false, "OWN_RETURN"],
      [11900, "DBIT", true, false, "REGULAR"],
      [2000, "CRDT", true, true, "REGULAR"],
      [3000, "CRDT", false, false, "OWN_RETURN"],
      [3000, "CRDT", false, false, "REGULAR"],
      [700, "DBIT", false, false, "REGULAR"],
      [700, "DBIT", true, false, "REGULAR"],
    ]);
    expect(tx[1]!.remittance).toBe("Kontofuehrung");
    expect(tx[2]!.returnReason).toBe("AC04");
    expect(tx[2]!.counterpartyName).toBe("Beispiel Lieferant AG");
    expect(tx[3]!.returnReason).toBe("MD06");
  });

  it("Salden je Meldung: Code aus BALANCE_CODES, DBIT negativ, DtTm als Berliner Tag, fremde Codes ignoriert", () => {
    const r = parseCamt(fixture("camt053-v08-belastungen.xml"), { includeDebits: true });
    expect(r.balanceOutOfRange).toBe(0);
    expect(r.statements[0]!.balances).toEqual([
      { code: "OPBD", amountCents: -25000, currency: "EUR", balanceDate: day("2456-03-01") },
      // 2456-03-31T23:30Z = 01:30 Uhr am 01.04. in Berlin (Sommerzeit)
      { code: "CLBD", amountCents: 123456, currency: "EUR", balanceDate: day("2456-04-01") },
    ]);
  });

  it("Saldo ueber int4 (30 Mio. EUR) wird verworfen und gezaehlt", () => {
    const xml = withBalances([
      bal("OPBD", "30000000.00", "CRDT", "2456-05-01"),
      bal("CLBD", "30000000.00", "DBIT", "2456-05-31"),
      bal("ITBD", "21474836.47", "CRDT", "2456-05-15"),
      bal("CLAV", "21474836.47", "DBIT", "2456-05-31T10:00:00+02:00", "DtTm"),
    ]);
    const r = parseCamt(xml, { includeDebits: true });
    expect(r.balanceOutOfRange).toBe(2);
    expect(r.statements[0]!.balances).toEqual([
      { code: "ITBD", amountCents: 2147483647, currency: "EUR", balanceDate: day("2456-05-15") },
      { code: "CLAV", amountCents: -2147483647, currency: "EUR", balanceDate: day("2456-05-31") },
    ]);
    // Ohne includeDebits werden Salden gar nicht gelesen.
    const off = parseCamt(xml);
    expect(off.balanceOutOfRange).toBe(0);
    expect(off.statements[0]!.balances).toEqual([]);
  });

  it("ungueltiger Saldo bricht nur mit includeDebits ab", () => {
    const badAmount = withBalances([bal("CLBD", "12,00", "CRDT", "2456-05-31")]);
    const badDate = withBalances([bal("CLBD", "12.00", "CRDT", "2456-02-30")]);
    for (const xml of [badAmount, badDate]) {
      expect(() => parseCamt(xml)).not.toThrow();
      expect(() => parseCamt(xml, { includeDebits: true })).toThrow(CamtFormatError);
    }
  });

  it("Saldo ohne Datum oder Richtung wird verworfen (nicht gezaehlt als Bereichsfehler)", () => {
    const noDate = '<Bal><Tp><CdOrPrtry><Cd>CLBD</Cd></CdOrPrtry></Tp><Amt Ccy="EUR">1.00</Amt><CdtDbtInd>CRDT</CdtDbtInd></Bal>';
    const noDir = '<Bal><Tp><CdOrPrtry><Cd>CLBD</Cd></CdOrPrtry></Tp><Amt Ccy="EUR">1.00</Amt><Dt><Dt>2456-05-31</Dt></Dt></Bal>';
    const r = parseCamt(withBalances([noDate, noDir]), { includeDebits: true });
    expect(r.statements[0]!.balances).toEqual([]);
    expect(r.balanceOutOfRange).toBe(0);
  });

  it("Bestandsfixtures: ohne includeDebits keine Aenderung der Umsatzliste durch die Option", () => {
    for (const name of ["camt053-v02.xml", "camt053-v08.xml", "camt054-v08.xml"]) {
      const a = parseCamt(fixture(name));
      const b = parseCamt(fixture(name), { includeDebits: false });
      expect(b).toEqual(a);
      expect(a.statements.flatMap((s) => s.transactions).every((t) => t.kind === "REGULAR")).toBe(true);
    }
  });
});
