import { describe, expect, it } from "vitest";
import { deriveKz, type KzAccount } from "@/domain/accounting/posting/kz";
import { chartRows } from "@/domain/accounting/chart";
import { AccountingError } from "@/domain/accounting/errors";
import { validateEntryDraft } from "@/domain/accounting/journal/draft";
import { berlinMidnight } from "@/lib/berlin-time";

// Testjahr 2443 (reine Funktionen, keine Datenbank).
const BY_NUMBER = new Map<number, KzAccount>(
  chartRows("SKR03")
    .filter((r): r is typeof r & { number: number } => r.number !== null)
    .map((r) => [r.number, { number: r.number, kind: r.kind, systemKey: r.systemKey ?? null }]),
);

function acc(n: number): KzAccount {
  const a = BY_NUMBER.get(n);
  if (!a) throw new Error(`Konto ${n} fehlt`);
  return a;
}

function expectValidation(fn: () => unknown): void {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(AccountingError);
    expect((e as AccountingError).code).toBe("VALIDATION");
    return;
  }
  throw new Error("kein Fehler, erwartet VALIDATION");
}

describe("deriveKz: Steuerkonten Umsatzsteuer", () => {
  it("VAT_OUT_19 + UST19 -> Kz 81 mit Basis", () => {
    expect(deriveKz({ side: "C", taxCode: "UST19", vatBaseCents: 10000 }, acc(1776))).toEqual({ vatKz: "81", vatBaseCents: 10000 });
  });

  it("VAT_OUT_7 + UST7 -> Kz 86, Minderung im Soll mit negativer Basis", () => {
    expect(deriveKz({ side: "D", taxCode: "UST7", vatBaseCents: -5000 }, acc(1771))).toEqual({ vatKz: "86", vatBaseCents: -5000 });
  });

  it("Basis fehlt -> abgelehnt", () => {
    expectValidation(() => deriveKz({ side: "C", taxCode: "UST19" }, acc(1776)));
    expectValidation(() => deriveKz({ side: "C", taxCode: "UST19", vatBaseCents: null }, acc(1776)));
  });

  it("Basis mit falschem Vorzeichen zur Seite -> abgelehnt", () => {
    expectValidation(() => deriveKz({ side: "C", taxCode: "UST19", vatBaseCents: -10000 }, acc(1776)));
    expectValidation(() => deriveKz({ side: "D", taxCode: "UST19", vatBaseCents: 10000 }, acc(1776)));
  });

  it("Satz passt nicht zum Konto -> abgelehnt", () => {
    expectValidation(() => deriveKz({ side: "C", taxCode: "UST7", vatBaseCents: 10000 }, acc(1776)));
    expectValidation(() => deriveKz({ side: "C", taxCode: "VST19", vatBaseCents: 10000 }, acc(1776)));
  });

  it("§ 13b und ig. Erwerb: Umsatzsteuerkonto -> Basis-Kz 46/84/89", () => {
    expect(deriveKz({ side: "C", taxCode: "RC13B_EU", vatBaseCents: 10000 }, acc(1787))).toEqual({ vatKz: "46", vatBaseCents: 10000 });
    expect(deriveKz({ side: "C", taxCode: "RC13B_OTHER", vatBaseCents: 10000 }, acc(1787))).toEqual({ vatKz: "84", vatBaseCents: 10000 });
    expect(deriveKz({ side: "C", taxCode: "IGE19", vatBaseCents: 10000 }, acc(1774))).toEqual({ vatKz: "89", vatBaseCents: 10000 });
    expectValidation(() => deriveKz({ side: "C", taxCode: "IGE19", vatBaseCents: 10000 }, acc(1787)));
  });

  it("nicht fällig: keine Kennzahl, Satz muss passen, keine Basis", () => {
    expect(deriveKz({ side: "C", taxCode: "UST19" }, acc(1766))).toEqual({ vatKz: null, vatBaseCents: null });
    expect(deriveKz({ side: "D", taxCode: "UST7" }, acc(1761))).toEqual({ vatKz: null, vatBaseCents: null });
    expectValidation(() => deriveKz({ side: "C", taxCode: "UST7" }, acc(1766)));
    expectValidation(() => deriveKz({ side: "C", taxCode: "UST19", vatBaseCents: 10000 }, acc(1766)));
  });
});

describe("deriveKz: Vorsteuerkonten", () => {
  it("INPUT_VAT_19/7 + VST19/VST7 -> Kz 66 ohne Basis", () => {
    expect(deriveKz({ side: "D", taxCode: "VST19" }, acc(1576))).toEqual({ vatKz: "66", vatBaseCents: null });
    expect(deriveKz({ side: "C", taxCode: "VST7" }, acc(1571))).toEqual({ vatKz: "66", vatBaseCents: null });
  });

  it("§ 13b -> 67, ig. Erwerb -> 61, Einfuhr -> 62", () => {
    expect(deriveKz({ side: "D", taxCode: "RC13B_EU" }, acc(1577))).toEqual({ vatKz: "67", vatBaseCents: null });
    expect(deriveKz({ side: "D", taxCode: "IGE19" }, acc(1574))).toEqual({ vatKz: "61", vatBaseCents: null });
    expect(deriveKz({ side: "D", taxCode: "EUST" }, acc(1588))).toEqual({ vatKz: "62", vatBaseCents: null });
  });

  it("unpassend: Ausgangsschlüssel, falscher Satz, Basis angegeben", () => {
    expectValidation(() => deriveKz({ side: "D", taxCode: "UST19" }, acc(1576)));
    expectValidation(() => deriveKz({ side: "D", taxCode: "VST7" }, acc(1576)));
    expectValidation(() => deriveKz({ side: "D", taxCode: "VST19", vatBaseCents: 10000 }, acc(1576)));
  });

  it("Steuerkonto ohne Steuerschlüssel -> abgelehnt", () => {
    expectValidation(() => deriveKz({ side: "D" }, acc(1576)));
    expectValidation(() => deriveKz({ side: "C", vatBaseCents: 100 }, acc(1776)));
    expectValidation(() => deriveKz({ side: "C", taxCode: null }, acc(1766)));
  });
});

describe("deriveKz: Erlös-, Aufwands- und übrige Konten", () => {
  it("Erlöskonto mit 0-%-Schlüssel -> Basis-Kz (41/43/21/60/45)", () => {
    expect(deriveKz({ side: "C", taxCode: "UST0_IGL", vatBaseCents: 50000 }, acc(8125))).toEqual({ vatKz: "41", vatBaseCents: 50000 });
    expect(deriveKz({ side: "C", taxCode: "UST0_AUSFUHR", vatBaseCents: 50000 }, acc(8120))).toEqual({ vatKz: "43", vatBaseCents: 50000 });
    expect(deriveKz({ side: "D", taxCode: "UST0_IG_LEISTUNG", vatBaseCents: -100 }, acc(8730))).toEqual({ vatKz: "21", vatBaseCents: -100 });
    expect(deriveKz({ side: "C", taxCode: "UST0_13B", vatBaseCents: 1 }, acc(8400))).toEqual({ vatKz: "60", vatBaseCents: 1 });
    expect(deriveKz({ side: "C", taxCode: "UST0_NICHT_STEUERBAR", vatBaseCents: 0 }, acc(8400))).toEqual({ vatKz: "45", vatBaseCents: 0 });
  });

  it("Erlöskonto 0 %: Basis Pflicht", () => {
    expectValidation(() => deriveKz({ side: "C", taxCode: "UST0_IGL" }, acc(8125)));
  });

  it("Kleinunternehmer: keine Kennzahl, keine Basis", () => {
    expect(deriveKz({ side: "C", taxCode: "UST0_KU" }, acc(8195))).toEqual({ vatKz: null, vatBaseCents: null });
    expectValidation(() => deriveKz({ side: "C", taxCode: "UST0_KU", vatBaseCents: 100 }, acc(8195)));
  });

  it("Erlöskonto mit Steuersatz: ohne Basis keine Kennzahl (Steuerzeile trägt sie)", () => {
    expect(deriveKz({ side: "C", taxCode: "UST19" }, acc(8400))).toEqual({ vatKz: null, vatBaseCents: null });
  });

  it("Erlöskonto mit Steuersatz, Kleinstbetrag ohne Steuerzeile: Kz mit Basis wie in der Handbuchung", () => {
    expect(deriveKz({ side: "C", taxCode: "UST19", vatBaseCents: 2 }, acc(8400))).toEqual({ vatKz: "81", vatBaseCents: 2 });
    expect(deriveKz({ side: "D", taxCode: "UST7", vatBaseCents: -3 }, acc(8300))).toEqual({ vatKz: "86", vatBaseCents: -3 });
    expectValidation(() => deriveKz({ side: "C", taxCode: "UST19", vatBaseCents: -2 }, acc(8400)));
  });

  it("Erlöskonto mit Eingangsschlüssel -> abgelehnt", () => {
    expectValidation(() => deriveKz({ side: "C", taxCode: "VST19" }, acc(8400)));
  });

  it("Aufwand/Anlage mit Eingangsschlüssel: keine Kennzahl; mit Ausgangsschlüssel abgelehnt", () => {
    expect(deriveKz({ side: "D", taxCode: "VST19" }, acc(4930))).toEqual({ vatKz: null, vatBaseCents: null });
    expect(deriveKz({ side: "D", taxCode: "RC13B_EU" }, acc(3100))).toEqual({ vatKz: null, vatBaseCents: null });
    expect(deriveKz({ side: "D", taxCode: "VST19" }, acc(420))).toEqual({ vatKz: null, vatBaseCents: null });
    expectValidation(() => deriveKz({ side: "D", taxCode: "UST19" }, acc(4930)));
    expectValidation(() => deriveKz({ side: "D", taxCode: "VST19", vatBaseCents: 100 }, acc(4930)));
  });

  it("Geld-, Forderungs-, Privat-, Vorauszahlungskonto mit Steuerschlüssel -> abgelehnt", () => {
    for (const n of [1200, 1600, 1800, 9000, 1780]) {
      expectValidation(() => deriveKz({ side: "D", taxCode: "VST19" }, acc(n)));
    }
  });

  it("ohne Steuerschlüssel: keine Kennzahl; Basis ohne Schlüssel abgelehnt", () => {
    expect(deriveKz({ side: "D" }, acc(1200))).toEqual({ vatKz: null, vatBaseCents: null });
    expect(deriveKz({ side: "C", taxCode: null, vatBaseCents: null }, acc(1400))).toEqual({ vatKz: null, vatBaseCents: null });
    expectValidation(() => deriveKz({ side: "C", vatBaseCents: 100 }, acc(8400)));
  });

  it("unbekannter Steuerschlüssel -> abgelehnt", () => {
    expectValidation(() => deriveKz({ side: "C", taxCode: "UST16", vatBaseCents: 1 }, acc(1776)));
  });
});

describe("deriveKz: Ergebnis besteht die Journalprüfung", () => {
  it("Handauflösung einer Gutschrift: alle abgeleiteten Zeilen gültig", () => {
    const raw = [
      { accountNumber: 8400, side: "D" as const, amountCents: 10000, taxCode: "UST19" },
      { accountNumber: 1776, side: "D" as const, amountCents: 1900, taxCode: "UST19", vatBaseCents: -10000 },
      { accountNumber: 1400, side: "C" as const, amountCents: 11900 },
    ];
    const lines = raw.map((l) => ({ ...l, ...deriveKz(l, acc(l.accountNumber)) }));
    const day = berlinMidnight(2443, 4, 1);
    const v = validateEntryDraft({ origin: "MANUAL", documentDate: day, bookingDate: day, text: "Handauflösung", reason: "Gutschrift von Hand geklärt", lines });
    expect(v.lines.map((l) => l.vatKz)).toEqual([null, "81", null]);
  });
});
