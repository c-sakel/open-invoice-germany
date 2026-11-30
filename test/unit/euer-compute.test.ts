import { describe, expect, it } from "vitest";
import {
  computeEuer,
  invariantViolations,
  isClassifiedBasis,
  summarizeEuerYear,
  type EuerComputation,
  type EuerJournalEntry,
  type EuerYearSummary,
} from "@/domain/accounting/report/euer/compute";
import { A, entry, reverse } from "../helpers/euer-fixtures";

function run(entries: EuerJournalEntry[], opts: { decisions?: Record<string, number>; formYear?: number; smallBusiness?: boolean } = {}): EuerComputation {
  const comp = computeEuer({
    entries,
    yearDecisions: new Map(Object.entries(opts.decisions ?? {})),
    formYear: opts.formYear ?? 2026,
    smallBusiness: opts.smallBusiness ?? false,
  });
  expect(invariantViolations(entries, comp.effects)).toEqual([]);
  return comp;
}

function totals(s: EuerYearSummary): Record<string, number> {
  const out: Record<string, number> = {};
  for (const t of s.totals) if (t.amountCents !== 0) out[t.lineKey] = t.amountCents;
  return out;
}

function year(comp: EuerComputation, y: number): Record<string, number> {
  return totals(summarizeEuerYear(comp, y));
}

const invoice119 = (id: string, date: string) =>
  entry(id, date, [[A.debtor, "D", 11900], [A.rev19, "C", 10000], [A.vat19, "C", 1900]], { origin: "INVOICE" });
const pay = (id: string, date: string, settles: string, cents: number) =>
  entry(id, date, [[A.bank, "D", cents], [A.debtor, "C", cents, { settles }]], { origin: "PAYMENT" });

describe("EÜR-Zeilenbegründung bei gemischten Zeilen", () => {
  const versicherung = { ...A.bankFee, euerKey: "BA_VERSICHERUNG", categoryKey: "VERSICHERUNG" };
  const steuern = { ...A.bankFee, euerKey: "BA_STEUERN", categoryKey: null };
  const versEntry = (id: string) => entry(id, "2026-04-01", [[versicherung, "D", 50000], [A.bank, "C", 50000]], { origin: "BANK" });
  const steuerEntry = (id: string) => entry(id, "2026-04-02", [[steuern, "D", 20000], [A.bank, "C", 20000]], { origin: "BANK" });

  it("Zeile 50 mit Versicherung (Vordruck) und betrieblichen Steuern (Klassifikation): Kennzeichen bleibt, Reihenfolge egal", () => {
    for (const entries of [[versEntry("V1"), steuerEntry("T1")], [steuerEntry("T2"), versEntry("V2")]]) {
      const line = summarizeEuerYear(run(entries), 2026).totals.find((t) => t.lineKey === "Z50:ABZ");
      expect(line?.amountCents).toBe(-70000);
      if (line?.target.kind !== "LINE") throw new Error("Zeile 50 fehlt");
      expect(line.target.basis).toBe("Vordruck Anlage EÜR 2026, Zeile 50; Klassifikation, durch die Kanzlei zu bestätigen: betriebliche Steuern als Abgaben");
      expect(isClassifiedBasis(line.target.basis)).toBe(true);
    }
  });

  it("nur Vordruck: kein Kennzeichen", () => {
    const line = summarizeEuerYear(run([versEntry("V3")]), 2026).totals.find((t) => t.lineKey === "Z50:ABZ");
    if (line?.target.kind !== "LINE") throw new Error("Zeile 50 fehlt");
    expect(line.target.basis).toBe("Vordruck Anlage EÜR 2026, Zeile 50");
    expect(isClassifiedBasis(line.target.basis)).toBe(false);
  });
});

describe("EÜR-Rechenkern: Ausgangsseite", () => {
  it("Soll-Rechnung 119 bezahlt → Zeile 15: 100, Zeile 17: 19", () => {
    const comp = run([invoice119("S1", "2026-03-01"), pay("P1", "2026-03-10", "S1", 11900)]);
    expect(year(comp, 2026)).toEqual({ "Z15:ABZ": 10000, "Z17:ABZ": 1900 });
    const s = summarizeEuerYear(comp, 2026);
    expect(s.complete).toBe(true);
    expect(s.surplusCents).toBe(11900);
    expect(comp.effects.every((e) => e.source === "DISTRIBUTED" && e.entryId === "P1" && e.settledEntryId === "S1")).toBe(true);
    expect(comp.effects.map((e) => [e.year, e.month])).toEqual([[2026, 3], [2026, 3]]);
    const z15 = s.totals.find((t) => t.lineKey === "Z15:ABZ");
    expect(z15?.target).toMatchObject({ kind: "LINE", line: 15, column: "ABZ", kz: 112 });
    expect(z15?.formCents).toBe(10000);
  });

  it("unbezahlte Rechnung wirkt nicht", () => {
    expect(run([invoice119("S1", "2026-03-01")]).effects).toEqual([]);
  });

  it("Ist-Rechnung + Umbuchung → gleiche EÜR wie Soll", () => {
    const s = entry("S1", "2026-03-01", [[A.debtor, "D", 11900], [A.rev19, "C", 10000], [A.notDue19, "C", 1900]], { origin: "INVOICE" });
    const tt = entry("T1", "2026-03-10", [[A.notDue19, "D", 1900, { settles: "S1" }], [A.vat19, "C", 1900, { settles: "S1" }]], { origin: "TAX_TRANSFER" });
    const comp = run([s, pay("P1", "2026-03-10", "S1", 11900), tt]);
    expect(year(comp, 2026)).toEqual({ "Z15:ABZ": 10000, "Z17:ABZ": 1900 });
  });

  it("Teilzahlungen 50/50/19 über den Jahreswechsel: je Jahr Anteil, Summe exakt", () => {
    const comp = run([
      invoice119("S1", "2026-10-01"),
      pay("P1", "2026-11-01", "S1", 5000),
      pay("P2", "2026-12-20", "S1", 5000),
      pay("P3", "2027-01-15", "S1", 1900),
    ]);
    expect(year(comp, 2026)).toEqual({ "Z15:ABZ": 8403, "Z17:ABZ": 1597 });
    expect(year(comp, 2027)).toEqual({ "Z15:ABZ": 1597, "Z17:ABZ": 303 });
  });

  it("Skonto 2 % mindert direkt am Zahlungstag", () => {
    const p = entry(
      "P1",
      "2026-03-10",
      [
        [A.bank, "D", 11662],
        [A.debtor, "C", 11662, { settles: "S1" }],
        [A.skonto19, "D", 200, { settles: "S1" }],
        [A.vat19, "D", 38, { settles: "S1" }],
        [A.debtor, "C", 238, { settles: "S1" }],
      ],
      { origin: "PAYMENT" },
    );
    const comp = run([invoice119("S1", "2026-03-01"), p]);
    expect(year(comp, 2026)).toEqual({ "Z15:ABZ": 9800, "Z17:ABZ": 1862 });
    expect(comp.effects.filter((e) => e.source === "DIRECT").map((e) => e.amountCents)).toEqual([-200, -38]);
  });

  it("Teilgutschrift nur auf die 7-%-Gruppe vor Zahlung: Basis aus der Gutschrift, nicht anteilig", () => {
    const s = entry(
      "S1",
      "2026-03-01",
      [[A.debtor, "D", 22600], [A.rev19, "C", 10000], [A.vat19, "C", 1900], [A.rev7, "C", 10000], [A.vat7, "C", 700]],
      { origin: "INVOICE" },
    );
    const cn = entry(
      "G1",
      "2026-03-05",
      [[A.rev7, "D", 5000, { settles: "S1" }], [A.vat7, "D", 350, { settles: "S1" }], [A.debtor, "C", 5350, { settles: "S1" }]],
      { origin: "INVOICE" },
    );
    const comp = run([s, cn, pay("P1", "2026-03-20", "S1", 17250)]);
    expect(year(comp, 2026)).toEqual({ "Z15:ABZ": 15000, "Z17:ABZ": 2250 });
  });

  it("Abschlag 400 im Vorjahr bezahlt + Schlussrechnung: Abschlag Vorjahr Zeile 15, Rest im Folgejahr", () => {
    const a = entry("A1", "2026-05-01", [[A.debtor, "D", 47600], [A.downpayment19, "C", 40000], [A.notDue19, "C", 7600]], { origin: "INVOICE" });
    const ta = entry("TA", "2026-05-10", [[A.notDue19, "D", 7600, { settles: "A1" }], [A.vat19, "C", 7600, { settles: "A1" }]], { origin: "TAX_TRANSFER" });
    const f = entry(
      "F1",
      "2027-02-01",
      [
        [A.debtor, "D", 119000],
        [A.rev19, "C", 100000],
        [A.vat19, "C", 19000],
        [A.downpayment19, "D", 40000],
        [A.vat19, "D", 7600],
        [A.debtor, "C", 47600],
      ],
      { origin: "INVOICE" },
    );
    const comp = run([a, pay("PA", "2026-05-10", "A1", 47600), ta, f, pay("PF", "2027-02-20", "F1", 71400)]);
    expect(year(comp, 2026)).toEqual({ "Z15:ABZ": 40000, "Z17:ABZ": 7600 });
    expect(year(comp, 2027)).toEqual({ "Z15:ABZ": 60000, "Z17:ABZ": 11400 });
  });

  it("Kleinunternehmer: Einnahmen ohne USt in Zeile 12", () => {
    const s = entry("S1", "2026-03-01", [[A.debtor, "D", 5000], [A.revFree, "C", 5000]], { origin: "INVOICE" });
    const comp = run([s, pay("P1", "2026-03-02", "S1", 5000)], { smallBusiness: true });
    expect(year(comp, 2026)).toEqual({ "Z12:ABZ": 5000 });
  });
});

describe("EÜR-Rechenkern: Eingangsseite und Direktbuchungen", () => {
  it("Eingangsbeleg offen + Zahlung → Aufwand und Vorsteuer Zeile 58", () => {
    const b = entry("B1", "2026-04-01", [[A.ware, "D", 10000], [A.inputVat19, "D", 1900], [A.creditor, "C", 11900]], { origin: "INCOMING" });
    const p = entry("BP", "2026-04-15", [[A.creditor, "D", 11900, { settles: "B1" }], [A.bank, "C", 11900, { settles: "B1" }]], { origin: "INCOMING_PAYMENT" });
    expect(run([b]).effects).toEqual([]);
    const comp = run([b, p]);
    expect(year(comp, 2026)).toEqual({ "Z29:ABZ": -10000, "Z58:ABZ": -1900 });
    const s = summarizeEuerYear(comp, 2026);
    expect(s.totals.find((t) => t.lineKey === "Z29:ABZ")?.formCents).toBe(10000);
    expect(s.surplusCents).toBe(-11900);
    expect(comp.effects.find((e) => e.lineKey === "Z29:ABZ")?.categoryKey).toBe("WARENEINKAUF");
  });

  it("§ 13b-Beleg: Steuer und Vorsteuer neutral (Zeilen 17 und 58 gleich hoch: 0), Aufwand netto", () => {
    const b = entry(
      "B1",
      "2026-04-01",
      [[A.fremd13b, "D", 10000], [A.vat13b, "C", 1900], [A.inputVat13b, "D", 1900], [A.creditor, "C", 10000]],
      { origin: "INCOMING" },
    );
    const p = entry("BP", "2026-04-15", [[A.creditor, "D", 10000, { settles: "B1" }], [A.bank, "C", 10000, { settles: "B1" }]], { origin: "INCOMING_PAYMENT" });
    const t = year(run([b, p]), 2026);
    expect(t).toEqual({ "Z30:ABZ": -10000 });
    expect(t["Z17:ABZ"] ?? 0).toBe(t["Z58:ABZ"] ?? 0);
  });

  it("Beleg sofort bezahlt (Geld in der Buchung) zählt direkt", () => {
    const e = entry("E1", "2026-04-01", [[A.ware, "D", 10000], [A.inputVat19, "D", 1900], [A.bank, "C", 11900]], { origin: "INCOMING" });
    const comp = run([e]);
    expect(year(comp, 2026)).toEqual({ "Z29:ABZ": -10000, "Z58:ABZ": -1900 });
    expect(comp.effects.every((x) => x.source === "DIRECT" && x.settledEntryId === null)).toBe(true);
  });

  it("Bankgebühr → Zeile 61", () => {
    expect(year(run([entry("E1", "2026-04-01", [[A.bankFee, "D", 500], [A.bank, "C", 500]], { origin: "BANK" })]), 2026)).toEqual({ "Z61:ABZ": -500 });
  });

  it("USt-Zahlung → Zeile 59, Erstattung → Zeile 18, Storno einer Zahlung mindert Zeile 59", () => {
    const pay59 = entry("U1", "2026-04-10", [[A.vatPrepayment, "D", 3000], [A.bank, "C", 3000]], { origin: "BANK" });
    const refund = entry("U2", "2026-05-10", [[A.bank, "D", 1200], [A.vatPrepayment, "C", 1200]], { origin: "BANK" });
    const wrong = entry("U3", "2026-06-10", [[A.vatPrepayment, "D", 700], [A.bank, "C", 700]], { origin: "BANK" });
    const [wrongR, rev] = reverse(wrong, "U3R", "2026-06-11");
    expect(year(run([pay59, refund, wrongR, rev]), 2026)).toEqual({ "Z59:ABZ": -3000, "Z18:ABZ": 1200 });
  });

  it("Umbuchung Bank → Geldtransit wirkt nicht", () => {
    expect(run([entry("E1", "2026-04-01", [[A.transit, "D", 5000], [A.bank, "C", 5000]], { origin: "BANK" })]).effects).toEqual([]);
  });

  it("AfA und Wertabgabe ohne Geld zählen am Buchungstag; Entnahme Zeile 107", () => {
    const afa = entry("D1", "2026-12-31", [[A.afa, "D", 2000], [A.asset, "C", 2000]], { origin: "ASSET" });
    const wa = entry("W1", "2026-11-15", [[A.privateWithdrawal, "D", 11900], [A.withdrawalOther, "C", 10000], [A.vat19, "C", 1900]], { origin: "MANUAL" });
    const comp = run([afa, wa]);
    const s = summarizeEuerYear(comp, 2026);
    expect(totals(s)).toEqual({ "Z34:ABZ": -2000, NEUTRAL: 2000, "Z21:ABZ": 10000, "Z17:ABZ": 1900, "P:WITHDRAWAL": -11900 });
    expect(s.withdrawalsCents).toBe(11900);
    expect(s.depositsCents).toBe(0);
    expect(comp.effects.find((e) => e.entryId === "D1")).toMatchObject({ year: 2026, month: 12, source: "DIRECT" });
    expect(s.totals.find((t) => t.lineKey === "P:WITHDRAWAL")?.target).toMatchObject({ kind: "PRIVATE", line: 107, kz: 122 });
  });

  it("Privateinlage über die Bank → Zeile 108", () => {
    const s = summarizeEuerYear(run([entry("E1", "2026-02-01", [[A.bank, "D", 50000], [A.privateDeposit, "C", 50000]], { origin: "BANK" })]), 2026);
    expect(totals(s)).toEqual({ "P:DEPOSIT": 50000 });
    expect(s.depositsCents).toBe(50000);
  });
});

describe("EÜR-Rechenkern: Storno der ausgeglichenen Buchung (D2 d, zeitbezogen P3)", () => {
  const s = () => entry("S1", "2026-06-01", [[A.debtor, "D", 11900], [A.rev19, "C", 10000], [A.vat19, "C", 1900]], { origin: "MANUAL", originId: "M1" });
  const s2 = (id: string, date: string) =>
    entry(id, date, [[A.debtor, "D", 11900], [A.rev19, "C", 8000], [A.vat19, "C", 1520], [A.revFree, "C", 2380]], { origin: "MANUAL", originId: "M1" });

  it("mit genau einer Ersatzbuchung: die nächste Zahlung verteilt über deren Basis (gekennzeichnet), frühere bleiben", () => {
    const [orig, rev] = reverse(s(), "S1R", "2026-06-15");
    const comp = run([orig, pay("P1", "2026-06-10", "S1", 5950), rev, s2("S2", "2026-06-15"), pay("P2", "2026-06-20", "S1", 5950)]);
    expect(comp.effects.filter((e) => e.entryId === "P1").map((e) => [e.lineKey, e.amountCents, e.redistributed])).toEqual([
      ["Z15:ABZ", 5000, false],
      ["Z17:ABZ", 950, false],
    ]);
    expect(comp.effects.filter((e) => e.entryId === "P2").every((e) => e.redistributed && e.settledEntryId === "S2")).toBe(true);
    expect(year(comp, 2026)).toEqual({ "Z15:ABZ": 8000, "Z17:ABZ": 1520, "Z16:ABZ": 2380 });
    expect(summarizeEuerYear(comp, 2026).complete).toBe(true);
  });

  it("Storno mit Ersatz nach der letzten Zahlung ändert frühere Wirkungen nicht", () => {
    const [orig, rev] = reverse(s(), "S1R", "2027-01-15");
    const comp = run([orig, pay("P1", "2026-06-10", "S1", 11900), rev, s2("S2", "2027-01-15")]);
    expect(year(comp, 2026)).toEqual({ "Z15:ABZ": 10000, "Z17:ABZ": 1900 });
    expect(year(comp, 2027)).toEqual({});
  });

  it("ohne Ersatzbuchung: spätere Zahlung → Klärposten SETTLED_ENTRY_REVERSED, nie still", () => {
    const [orig, rev] = reverse(s(), "S1R", "2026-06-15");
    const comp = run([orig, pay("P1", "2026-06-10", "S1", 5000), rev, pay("P2", "2026-06-20", "S1", 6900)]);
    const sum = summarizeEuerYear(comp, 2026);
    expect(totals(sum)).toEqual({ "K:SETTLED_ENTRY_REVERSED": 11900 });
    expect(sum.complete).toBe(false);
    expect(sum.clarifications).toEqual([expect.objectContaining({ code: "SETTLED_ENTRY_REVERSED", amountCents: 11900, count: 1, entryIds: ["P2"] })]);
  });

  it("zwei aktive Buchungen gleicher Herkunft sind nicht eindeutig → ganze Zahlung Klärposten", () => {
    const [orig, rev] = reverse(s(), "S1R", "2026-06-15");
    const comp = run([orig, rev, s2("S2", "2026-06-15"), s2("S3", "2026-06-16"), pay("P1", "2026-06-20", "S1", 11900)]);
    expect(year(comp, 2026)).toEqual({ "K:SETTLED_ENTRY_REVERSED": 11900 });
  });

  it("Storno einer Zahlung mindert den Stand", () => {
    const [p, pr] = reverse(pay("P1", "2026-03-10", "S1", 11900), "P1R", "2026-03-12");
    const comp = run([invoice119("S1", "2026-03-01"), p, pr]);
    expect(year(comp, 2026)).toEqual({});
    expect(comp.effects.filter((e) => e.entryId === "P1R").map((e) => e.amountCents)).toEqual([-10000, -1900]);
  });
});

describe("EÜR-Rechenkern: Zeitbezug (Rulings P3/P5) und Ausgleich je Buchung (P4)", () => {
  it("Storno-Gutschrift + Erstattung 1.190 € in 2027 nach Vollzahlung 2026: 2026 unverändert, 2027 mindert Zeilen 15/17", () => {
    const s = entry("S1", "2026-11-01", [[A.debtor, "D", 119000], [A.rev19, "C", 100000], [A.vat19, "C", 19000]], { origin: "INVOICE" });
    const cn = entry(
      "G1",
      "2027-01-10",
      [[A.rev19, "D", 100000, { settles: "S1" }], [A.vat19, "D", 19000, { settles: "S1" }], [A.debtor, "C", 119000, { settles: "S1" }]],
      { origin: "INVOICE", originId: "G1" },
    );
    const refund = entry("R1", "2027-01-20", [[A.debtor, "D", 119000, { settles: "S1" }], [A.bank, "C", 119000]], { origin: "MANUAL" });
    const comp = run([s, pay("P1", "2026-12-15", "S1", 119000), cn, refund]);
    expect(year(comp, 2026)).toEqual({ "Z15:ABZ": 100000, "Z17:ABZ": 19000 });
    expect(year(comp, 2027)).toEqual({ "Z15:ABZ": -100000, "Z17:ABZ": -19000 });
    expect(summarizeEuerYear(comp, 2027).complete).toBe(true);
  });

  it("Teilgutschrift 2027 nach Teilzahlung 100 € in 2026 lässt 2026 bei 88,50/11,50", () => {
    const s = entry(
      "S1",
      "2026-11-01",
      [[A.debtor, "D", 22600], [A.rev19, "C", 10000], [A.vat19, "C", 1900], [A.rev7, "C", 10000], [A.vat7, "C", 700]],
      { origin: "INVOICE" },
    );
    const cn = entry(
      "G1",
      "2027-02-01",
      [[A.rev7, "D", 5000, { settles: "S1" }], [A.vat7, "D", 350, { settles: "S1" }], [A.debtor, "C", 5350, { settles: "S1" }]],
      { origin: "INVOICE", originId: "G1" },
    );
    const before = run([s, pay("P1", "2026-12-15", "S1", 10000)]);
    const after = run([s, pay("P1", "2026-12-15", "S1", 10000), cn, pay("P2", "2027-02-10", "S1", 7250)]);
    expect(year(before, 2026)).toEqual({ "Z15:ABZ": 8850, "Z17:ABZ": 1150 });
    expect(year(after, 2026)).toEqual({ "Z15:ABZ": 8850, "Z17:ABZ": 1150 });
    expect(year(after, 2027)).toEqual({ "Z15:ABZ": 6150, "Z17:ABZ": 1100 });
  });

  it("Forderungsverlust-Handbuchung 2027 nach Zahlung 595 € in 2026: 2026 Z15 500/Z17 95, 2027 ohne Wirkung", () => {
    const s = entry("S1", "2026-10-01", [[A.debtor, "D", 119000], [A.rev19, "C", 100000], [A.vat19, "C", 19000]], { origin: "INVOICE" });
    const loss = entry(
      "M1",
      "2027-03-01",
      [[A.writeOff, "D", 50000], [A.vat19, "D", 9500], [A.debtor, "C", 59500, { settles: "S1" }]],
      { origin: "MANUAL" },
    );
    const comp = run([s, pay("P1", "2026-11-15", "S1", 59500), loss]);
    expect(year(comp, 2026)).toEqual({ "Z15:ABZ": 50000, "Z17:ABZ": 9500 });
    expect(year(comp, 2027)).toEqual({});
  });

  it("Vorkasse über den Jahreswechsel (Zahlung 20.12.2026, Rechnung 05.01.2027) → EÜR 2026 am Zahlungstag (Ruling P5)", () => {
    const comp = run([pay("P1", "2026-12-20", "S1", 11900), invoice119("S1", "2027-01-05")]);
    expect(year(comp, 2026)).toEqual({ "Z15:ABZ": 10000, "Z17:ABZ": 1900 });
    expect(year(comp, 2027)).toEqual({});
    expect(summarizeEuerYear(comp, 2026).complete).toBe(true);
  });

  it("Erstattung auf eine Gutschrift verteilt über die Gruppe der gutgeschriebenen Rechnung", () => {
    const s = entry("S1", "2026-11-01", [[A.debtor, "D", 11900], [A.rev19, "C", 10000], [A.vat19, "C", 1900]], { origin: "INVOICE" });
    const cn = entry(
      "G1",
      "2027-01-10",
      [[A.rev19, "D", 10000, { settles: "S1" }], [A.vat19, "D", 1900, { settles: "S1" }], [A.debtor, "C", 11900, { settles: "S1" }]],
      { origin: "INVOICE", originId: "G1" },
    );
    const refund = entry("R1", "2027-01-20", [[A.debtor, "D", 11900, { settles: "G1" }], [A.bank, "C", 11900]], { origin: "PAYMENT" });
    const comp = run([s, pay("P1", "2026-12-15", "S1", 11900), cn, refund]);
    expect(year(comp, 2027)).toEqual({ "Z15:ABZ": -10000, "Z17:ABZ": -1900 });
  });

  it("verwiesene Buchung ohne offenen Posten (z. B. AfA) → BASIS_MISMATCH", () => {
    const afa = entry("D1", "2026-01-31", [[A.afa, "D", 2000], [A.asset, "C", 2000]], { origin: "ASSET" });
    expect(year(run([afa, pay("P1", "2026-03-10", "D1", 500)]), 2026)).toEqual({ "Z34:ABZ": -2000, NEUTRAL: 2000, "K:BASIS_MISMATCH": 500 });
  });

  it("complete über die Summe je Klärposten-Code: Überzahlung + Rückzahlung im selben Jahr", () => {
    const back = entry("R1", "2026-03-20", [[A.debtor, "D", 100, { settles: "S1" }], [A.bank, "C", 100]], { origin: "MANUAL" });
    const sum = summarizeEuerYear(run([invoice119("S1", "2026-03-01"), pay("P1", "2026-03-10", "S1", 12000), back]), 2026);
    expect(totals(sum)).toEqual({ "Z15:ABZ": 10000, "Z17:ABZ": 1900 });
    expect(sum.clarifications).toEqual([expect.objectContaining({ code: "OVERPAID", amountCents: 0, count: 2 })]);
    expect(sum.complete).toBe(true);
  });
});

describe("EÜR-Rechenkern: Klärposten statt Raten (D2 f)", () => {
  it("Überzahlung → OVERPAID", () => {
    const sum = summarizeEuerYear(run([invoice119("S1", "2026-03-01"), pay("P1", "2026-03-10", "S1", 12000)]), 2026);
    expect(totals(sum)).toEqual({ "Z15:ABZ": 10000, "Z17:ABZ": 1900, "K:OVERPAID": 100 });
    expect(sum.complete).toBe(false);
  });

  it("Geld an Debitor ohne Ausgleich → OPEN_ITEM_UNSETTLED", () => {
    const comp = run([entry("P1", "2026-03-10", [[A.bank, "D", 5000], [A.debtor, "C", 5000]], { origin: "BANK" })]);
    expect(year(comp, 2026)).toEqual({ "K:OPEN_ITEM_UNSETTLED": 5000 });
  });

  it("ausgeglichene Buchung fehlt → SETTLED_ENTRY_MISSING", () => {
    expect(year(run([pay("P1", "2026-03-10", "X1", 5000)]), 2026)).toEqual({ "K:SETTLED_ENTRY_MISSING": 5000 });
  });

  it("geldlose Ausgleichsbuchung mit fehlendem Ziel: Zeile als SETTLED_ENTRY_MISSING, nie in die Gruppe des anderen Ziels", () => {
    // Verrechnung: Anzahlung (Ziel X9 fehlt) gegen Forderung S1. Die Anzahlungszeile darf nicht in die Basis von S1.
    const v = entry("V1", "2026-03-05", [[A.downpayment19, "D", 2380, { settles: "X9" }], [A.debtor, "C", 2380, { settles: "S1" }]], { origin: "INVOICE", originId: "V1" });
    const comp = run([invoice119("S1", "2026-03-01"), v, pay("P1", "2026-03-10", "S1", 9520)]);
    const y = year(comp, 2026);
    expect(y["K:SETTLED_ENTRY_MISSING"]).toBe(-2380);
    expect(y["Z15:ABZ"]).toBeUndefined();
    expect(y["K:BASIS_MISMATCH"]).toBe(9520);
    expect(summarizeEuerYear(comp, 2026).complete).toBe(false);
  });

  it("geldlose Buchung nur mit fehlendem Ziel: Klärposten, übrige Zeilen am Buchungstag", () => {
    const credit = entry("G1", "2026-04-01", [[A.rev19, "D", 1000], [A.vat19, "D", 190], [A.debtor, "C", 1190, { settles: "X8" }]], { origin: "INVOICE", originId: "G1" });
    expect(year(run([credit]), 2026)).toEqual({ "K:SETTLED_ENTRY_MISSING": 1190, "Z15:ABZ": -1000, "Z17:ABZ": -190 });
  });

  it("ausgeglichene Buchung ist eine Geldbuchung → BASIS_MISMATCH", () => {
    const cashSale = entry("E1", "2026-03-01", [[A.bank, "D", 11900], [A.rev19, "C", 10000], [A.vat19, "C", 1900]], { origin: "BANK" });
    expect(year(run([cashSale, pay("P2", "2026-03-10", "E1", 500)]), 2026)).toEqual({ "Z15:ABZ": 10000, "Z17:ABZ": 1900, "K:BASIS_MISMATCH": 500 });
  });

  it("Teilausgleich per Handbuchung wird wie andere Ausgleichsbuchungen verteilt (ganze Buchung in der Basis)", () => {
    const partial = entry("M1", "2026-03-05", [[A.rev19, "D", 1000, { settles: "S1" }], [A.privateDeposit, "C", 1000]], { origin: "MANUAL" });
    const comp = run([invoice119("S1", "2026-03-01"), partial, pay("P1", "2026-03-10", "S1", 11900)]);
    expect(year(comp, 2026)).toEqual({ "Z15:ABZ": 9000, "Z17:ABZ": 1900, "P:DEPOSIT": 1000 });
  });

  it("geldlose Buchung gleicht zwei Gruppen aus → BASIS_MISMATCH nur für spätere Zahlungen", () => {
    const x = entry("M1", "2026-04-01", [[A.debtor, "D", 500, { settles: "S1" }], [A.debtor, "C", 500, { settles: "S2" }]], { origin: "MANUAL" });
    const comp = run([
      invoice119("S1", "2026-03-01"),
      invoice119("S2", "2026-03-01"),
      pay("P1", "2026-03-10", "S1", 5000),
      x,
      pay("P2", "2026-04-10", "S1", 6900),
    ]);
    expect(comp.effects.filter((e) => e.entryId === "P1").map((e) => e.lineKey)).toEqual(["Z15:ABZ", "Z17:ABZ"]);
    expect(comp.effects.filter((e) => e.entryId === "P2").map((e) => [e.lineKey, e.amountCents])).toEqual([["K:BASIS_MISMATCH", 6900]]);
  });

  it("Aufwandskonto ohne Schlüssel → EUER_KEY_MISSING", () => {
    const comp = run([entry("E1", "2026-04-01", [[A.noKey, "D", 1000], [A.bank, "C", 1000]], { origin: "BANK" })]);
    expect(year(comp, 2026)).toEqual({ "K:EUER_KEY_MISSING": -1000 });
  });

  it("Reisekosten allgemein → LINE_AMBIGUOUS", () => {
    const comp = run([entry("E1", "2026-04-01", [[A.reise, "D", 1000], [A.bank, "C", 1000]], { origin: "BANK" })]);
    expect(year(comp, 2026)).toEqual({ "K:LINE_AMBIGUOUS": -1000 });
    expect(comp.effects[0].target).toMatchObject({ kind: "CLARIFY", code: "LINE_AMBIGUOUS" });
  });

  it("Bewirtung nicht abziehbar → Spalte NICHT_ABZ (Anteil 0 und echtes Konto), zählt nicht zum Überschuss", () => {
    const e = entry(
      "E1",
      "2026-04-01",
      [[A.bewirtungAbz, "D", 7000], [A.bewirtungNichtAbz, "D", 3000], [A.bewirtungNichtAbzKonto, "D", 1000], [A.bank, "C", 11000]],
      { origin: "BANK" },
    );
    const sum = summarizeEuerYear(run([e]), 2026);
    expect(totals(sum)).toEqual({ "Z64:ABZ": -7000, "Z64:NICHT_ABZ": -4000 });
    expect(sum.totals.find((t) => t.lineKey === "Z64:NICHT_ABZ")?.target).toMatchObject({ kz: 165 });
    expect(sum.surplusCents).toBe(-7000);
  });

  it("teilweise abziehbar (1–9999 Basispunkte) in Zeile 63/64/68 → anteilig, abziehbarer Teil kaufmännisch gerundet", () => {
    const e = entry("E1", "2026-04-01", [[A.bewirtung70, "D", 101], [A.bewirtung70, "D", 10000], [A.bank, "C", 10101]], { origin: "BANK" });
    const comp = run([e]);
    expect(comp.effects.map((x) => [x.lineKey, x.amountCents])).toEqual([
      ["Z64:ABZ", -71],
      ["Z64:NICHT_ABZ", -30],
      ["Z64:ABZ", -7000],
      ["Z64:NICHT_ABZ", -3000],
    ]);
    const gst = entry("E2", "2026-04-01", [[A.gewerbesteuer70, "D", 1000], [A.bank, "C", 1000]], { origin: "BANK" });
    expect(year(run([gst]), 2026)).toEqual({ "Z68:NICHT_ABZ": -1000 });
  });

  it("nicht abziehbar in einer Zeile ohne diese Spalte → NOT_DEDUCTIBLE_LINE_MISSING", () => {
    const e = entry("E1", "2026-04-01", [[A.sonstigeNichtAbz, "D", 3000], [A.bank, "C", 3000]], { origin: "BANK" });
    expect(year(run([e]), 2026)).toEqual({ "K:NOT_DEDUCTIBLE_LINE_MISSING": -3000 });
  });

  it("GWG: Belegjahr ≠ Zahlungsjahr → GWG_YEAR_MISMATCH", () => {
    const b = entry("B1", "2026-12-20", [[A.gwg, "D", 50000], [A.inputVat19, "D", 9500], [A.creditor, "C", 59500]], { origin: "INCOMING" });
    const p = entry("BP", "2027-01-10", [[A.creditor, "D", 59500, { settles: "B1" }], [A.bank, "C", 59500, { settles: "B1" }]], { origin: "INCOMING_PAYMENT" });
    expect(year(run([b, p]), 2027)).toEqual({ "K:GWG_YEAR_MISMATCH": -50000, "Z58:ABZ": -9500 });
    const p26 = entry("BQ", "2026-12-28", [[A.creditor, "D", 59500, { settles: "B1" }], [A.bank, "C", 59500, { settles: "B1" }]], { origin: "INCOMING_PAYMENT" });
    expect(year(run([b, p26]), 2026)).toEqual({ "Z37:ABZ": -50000, "Z58:ABZ": -9500 });
  });
});

describe("EÜR-Rechenkern: Jahreszuordnung und Formularjahr", () => {
  it("Jahreszuordnung verschiebt alle Wirkungen der Buchung (direkt und verteilt)", () => {
    const miete = entry("E1", "2026-12-28", [[A.miete, "D", 100000], [A.inputVat19, "D", 19000], [A.bank, "C", 119000]], { origin: "BANK" });
    const s = invoice119("S1", "2026-12-01");
    const p = pay("P1", "2026-12-30", "S1", 11900);
    const comp = run([miete, s, p], { decisions: { E1: 2027, P1: 2027 } });
    expect(year(comp, 2026)).toEqual({});
    expect(year(comp, 2027)).toEqual({ "Z40:ABZ": -100000, "Z58:ABZ": -19000, "Z15:ABZ": 10000, "Z17:ABZ": 1900 });
    expect(comp.effects.every((e) => e.year === 2027 && e.month === 1)).toBe(true);
  });

  it("Zieljahr vor dem Buchungsjahr: Monat 12", () => {
    const comp = run([entry("E1", "2027-01-05", [[A.miete, "D", 1000], [A.bank, "C", 1000]], { origin: "BANK" })], { decisions: { E1: 2026 } });
    expect(comp.effects[0]).toMatchObject({ year: 2026, month: 12 });
  });

  it("fehlendes Formularjahr: Werte nur je EÜR-Schlüssel", () => {
    const comp = run([invoice119("S1", "2030-03-01"), pay("P1", "2030-03-10", "S1", 11900)], { formYear: 2030 });
    const s = summarizeEuerYear(comp, 2030);
    expect(comp.formAvailable).toBe(false);
    expect(totals(s)).toEqual({ "S:BE_UMSATZ_STPFL": 10000, "S:BE_UST_VEREINNAHMT": 1900 });
    expect(s.surplusCents).toBeNull();
    expect(s.totals.every((t) => t.formCents === null)).toBe(true);
  });
});
