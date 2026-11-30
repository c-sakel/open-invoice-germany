/**
 * Goldtest Fingerabdruecke: Umsaetze, die schon ohne Belastungen importiert werden, behalten mit Belastungen
 * exakt ihren Fingerabdruck (Zaehler gleicher Merkmale verschiebt sich nie). Testjahr 2456.
 * Feste Werte: test/fixtures/camt-fingerprints-4a935771.json, berechnet mit Parser + Fingerabdruck der Basis 4a935771.
 * Neue Fixture -> Eintrag dort ergaenzen (Werte des AUS-Pfads; sie muessen der alten Formel entsprechen).
 */
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseCamt, transactionFingerprints, type ParsedCamt, type ParsedTransaction } from "@/domain/bank/camt-parse";
import { buildCamt } from "../helpers/camt-builder";

const dir = join(__dirname, "../fixtures/camt");
const IBAN = "DE89370400440532013000";

/** Fingerabdruecke je Konto ueber alle Meldungen (wie der Import), mit Kennzeichen, ob der Umsatz schon ohne Belastungen kaeme. */
function fingerprintsByAccount(parsed: ParsedCamt): Array<{ fp: string; tx: ParsedTransaction }> {
  const byAccount = new Map<string, ParsedTransaction[]>();
  for (const st of parsed.statements) byAccount.set(st.accountIban, [...(byAccount.get(st.accountIban) ?? []), ...st.transactions]);
  const out: Array<{ fp: string; tx: ParsedTransaction }> = [];
  for (const [iban, txs] of byAccount) {
    const fps = transactionFingerprints(iban, txs);
    txs.forEach((tx, i) => out.push({ fp: fps[i]!, tx }));
  }
  return out;
}

/** Konto-IBAN der Meldung, zu der der Umsatz gehoert. */
function ibanOf(tx: ParsedTransaction, parsed: ParsedCamt): string {
  return parsed.statements.find((st) => st.transactions.includes(tx))!.accountIban;
}

/** Wuerde der Umsatz auch ohne Belastungen uebernommen? (Gutschriften ohne Rueckgabeinfo, Rueckgaben/Rueckbuchungen) */
const importedWithoutDebits = (t: ParsedTransaction): boolean => t.kind === "REGULAR" && (t.direction === "CRDT" || t.isReturn);

describe("Fingerabdruecke stabil", () => {
  const files = readdirSync(dir).filter((f) => f.endsWith(".xml")).sort();

  it("es gibt Fixtures, darunter eine mit Belastungen und Rueckgaben", () => {
    expect(files.length).toBeGreaterThanOrEqual(4);
    expect(files).toContain("camt053-v08-belastungen.xml");
  });

  /** Fingerabdruecke aller Fixtures, berechnet mit Parser + Fingerabdruck der Basis 4a935771 (vor Belastungen). */
  const snapshot = JSON.parse(readFileSync(join(__dirname, "../fixtures/camt-fingerprints-4a935771.json"), "utf8")) as Record<
    string,
    Array<{ accountIban: string; fingerprint: string; amountCents: number; direction: string; isReturn: boolean }>
  >;

  it("Snapshot deckt jede Fixture ab (inkl. Ruecklastschrift und Rueckbuchung)", () => {
    expect(Object.keys(snapshot).sort()).toEqual(files);
    const all = Object.values(snapshot).flat();
    expect(all.some((r) => r.direction === "DBIT" && r.isReturn)).toBe(true);
    expect(all.some((r) => r.direction === "CRDT" && r.isReturn)).toBe(true);
  });

  for (const name of files) {
    it(`Snapshot ${name}: Buchhaltung AUS und AN liefern die festen Werte der Basis`, () => {
      const xml = readFileSync(join(dir, name), "utf8");
      const expected = snapshot[name]!.map((r) => [r.accountIban, r.fingerprint, r.amountCents, r.direction, r.isReturn]);
      const rows = (parsed: ParsedCamt, keep: (t: ParsedTransaction) => boolean) =>
        fingerprintsByAccount(parsed)
          .filter((x) => keep(x.tx))
          .map((x) => [ibanOf(x.tx, parsed), x.fp, x.tx.amountCents, x.tx.direction, x.tx.isReturn]);
      // AUS: alle Umsaetze
      expect(rows(parseCamt(xml), () => true)).toEqual(expected);
      // AN: nur Umsaetze, die schon ohne Belastungen uebernommen werden (Gutschriften, Rueckgaben)
      expect(rows(parseCamt(xml, { includeDebits: true }), importedWithoutDebits)).toEqual(expected);
    });
  }

  for (const name of files) {
    it(`Goldtest ${name}: gleiche Fingerabdruecke mit und ohne Belastungen`, () => {
      const xml = readFileSync(join(dir, name), "utf8");
      const off = fingerprintsByAccount(parseCamt(xml));
      const on = fingerprintsByAccount(parseCamt(xml, { includeDebits: true })).filter((x) => importedWithoutDebits(x.tx));
      expect(on.map((x) => x.fp)).toEqual(off.map((x) => x.fp));
    });
  }

  it("alle Fingerabdruecke einer Datei sind verschieden (auch Belastung/Rueckgabe gleicher Merkmale)", () => {
    const xml = readFileSync(join(dir, "camt053-v08-belastungen.xml"), "utf8");
    const all = fingerprintsByAccount(parseCamt(xml, { includeDebits: true })).map((x) => x.fp);
    expect(all).toHaveLength(9);
    expect(new Set(all).size).toBe(all.length);
  });

  it("Rueckgabe eigener Zahlung erhaelt RTRN: anderer Wert als eine gleiche Gutschrift", () => {
    const xml = buildCamt({
      format: "053",
      version: 8,
      iban: IBAN,
      entries: [
        { date: "2456-06-01", txs: [{ amountCents: 4200, remittance: "Gleich", returnReason: "AC04" }] },
        { date: "2456-06-01", txs: [{ amountCents: 4200, remittance: "Gleich" }] },
      ],
    });
    const on = parseCamt(xml, { includeDebits: true }).statements[0]!.transactions;
    expect(on.map((t) => t.kind)).toEqual(["OWN_RETURN", "REGULAR"]);
    const [ret, reg] = transactionFingerprints(IBAN, on);
    // Gleiche Gutschrift allein (ohne Rueckgabe davor) behaelt Zaehler 1.
    const [alone] = transactionFingerprints(IBAN, [on[1]!]);
    expect(reg).toBe(alone);
    expect(ret).not.toBe(reg);
    // Zwei gleiche Rueckgaben bleiben zwei Umsaetze.
    const twice = transactionFingerprints(IBAN, [on[0]!, on[0]!]);
    expect(twice[0]).not.toBe(twice[1]);
  });

  it("Verwendungszweck mit \"|RTRN\" bzw. \"|OUT\" kollidiert nicht mit dem Kennzeichen", () => {
    const xml = buildCamt({
      format: "053",
      version: 8,
      iban: IBAN,
      entries: [
        { date: "2456-06-03", txs: [{ amountCents: 4200, remittance: "Gleich", returnReason: "AC04" }] },
        { date: "2456-06-03", txs: [{ amountCents: 4200, remittance: "Gleich|RTRN" }] },
        { date: "2456-06-03", direction: "DBIT", txs: [{ amountCents: 500, remittance: "Zweck" }] },
        { date: "2456-06-03", direction: "DBIT", txs: [{ amountCents: 500, remittance: "Zweck|OUT", returnReason: "MD06" }] },
      ],
    });
    const on = parseCamt(xml, { includeDebits: true }).statements[0]!.transactions;
    expect(on.map((t) => t.remittance)).toEqual(["Gleich", "Gleich|RTRN", "Zweck", "Zweck|OUT"]);
    const fps = transactionFingerprints(IBAN, on);
    // Die Gutschrift bzw. Ruecklastschrift behaelt den Wert, den sie allein (ohne neue Umsaetze davor) haette.
    expect(fps[1]).toBe(transactionFingerprints(IBAN, [on[1]!])[0]);
    expect(fps[3]).toBe(transactionFingerprints(IBAN, [on[3]!])[0]);
    expect(new Set(fps).size).toBe(4);
  });

  it("Bestandswerte unveraendert (Gutschrift, Rueckbuchung)", () => {
    const base: ParsedTransaction = {
      bookingDate: new Date("2456-06-02T00:00:00.000Z"),
      valueDate: null,
      amountCents: 11900,
      currency: "EUR",
      direction: "CRDT",
      kind: "REGULAR",
      isReturn: false,
      isReversal: false,
      counterpartyName: null,
      counterpartyIban: null,
      remittance: "RE-1",
      endToEndId: "E2E",
      acctSvcrRef: null,
      bankTxCode: null,
      returnReason: null,
    };
    const [credit, reversal] = transactionFingerprints(IBAN, [base, { ...base, isReturn: true, isReversal: true }]);
    // Erwartungswerte aus der bisherigen Formel: sha256("<iban>|<tag>|<cent>|<richtung>|<e2e>|<zweck>[|RVSL]|<zaehler>")
    const h = (s: string): string => createHash("sha256").update(s).digest("hex");
    expect(credit).toBe(h(`${IBAN}|2456-06-02|11900|CRDT|E2E|RE-1|1`));
    expect(reversal).toBe(h(`${IBAN}|2456-06-02|11900|CRDT|E2E|RE-1|RVSL|1`));
  });
});
