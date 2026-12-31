import { describe, expect, it } from "vitest";
import { planManualEntry, type ManualAccount, type ManualCategory, type ManualContext } from "@/domain/accounting/posting/manual";
import { categoryRows, chartRows } from "@/domain/accounting/chart";
import { deriveKz } from "@/domain/accounting/posting/kz";
import { validateEntryDraft, type JournalEntryDraft } from "@/domain/accounting/journal/draft";
import { AccountingError } from "@/domain/accounting/errors";
import { berlinMidnight } from "@/lib/berlin-time";
import type { ManualEntryInput } from "@/schemas/accounting";

// Testjahr 2443 (reine Funktionen, keine Datenbank).
const accounts: ManualAccount[] = chartRows("SKR03")
  .filter((r): r is typeof r & { number: number } => r.number !== null)
  .map((r) => ({ number: r.number, kind: r.kind, systemKey: r.systemKey ?? null, archived: false }));

const categories: ManualCategory[] = categoryRows("SKR03").map((c) => ({
  key: c.key,
  direction: c.direction,
  accountNumber: c.accountNumber,
  defaultTaxCode: c.defaultTaxCode,
  deductibleBasisPoints: c.deductibleBasisPoints,
  archived: false,
}));

const ctx = (over: Partial<ManualContext> = {}): ManualContext => ({ categories, accounts, taxation: "SOLL", ...over });

const base = { date: "2443-03-15", text: "Handbuchung Test", reason: "Beleg liegt in Papierform vor", idempotencyKey: "manual-2443-0001" };

function cat(over: Partial<Extract<ManualEntryInput, { mode: "CATEGORY" }>> = {}): ManualEntryInput {
  return { mode: "CATEGORY", categoryKey: "BUEROBEDARF", flow: "OUT", grossCents: 11900, moneyAccountNumber: 1000, ...base, ...over };
}

function pair(over: Partial<Extract<ManualEntryInput, { mode: "ACCOUNTS" }>> = {}): ManualEntryInput {
  return { mode: "ACCOUNTS", debitAccount: 1360, creditAccount: 1200, amountCents: 50000, ...base, ...over };
}

function expectCode(fn: () => unknown, code: string): void {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(AccountingError);
    expect((e as AccountingError).code).toBe(code);
    return;
  }
  throw new Error(`kein Fehler, erwartet ${code}`);
}

function lineOf(d: JournalEntryDraft, accountNumber: number) {
  const l = d.lines.find((x) => x.accountNumber === accountNumber);
  if (!l) throw new Error(`Zeile ${accountNumber} fehlt`);
  return l;
}

describe("Kopf der Handbuchung", () => {
  it("Herkunft MANUAL ohne Id, mit Begründung, Idempotenz-Id, Berliner Mitternacht", () => {
    const d = planManualEntry(cat(), ctx());
    expect(d.origin).toBe("MANUAL");
    expect(d.originId ?? null).toBeNull();
    expect(d.reason).toBe(base.reason);
    expect(d.idempotencyKey).toBe(base.idempotencyKey);
    expect(d.text).toBe("Handbuchung Test");
    expect(d.bookingDate.getTime()).toBe(berlinMidnight(2443, 3, 15).getTime());
    expect(d.documentDate.getTime()).toBe(berlinMidnight(2443, 3, 15).getTime());
    expect(validateEntryDraft(d).totalCents).toBe(11900);
  });
});

describe("Kategorie: Ausgabe", () => {
  it("Ausgabe 19 % bar: Aufwand netto, Vorsteuer mit Kz 66, Kasse brutto", () => {
    const d = planManualEntry(cat(), ctx());
    validateEntryDraft(d);
    expect(d.lines).toHaveLength(3);
    expect(lineOf(d, 4930)).toMatchObject({ side: "D", amountCents: 10000, taxCode: "VST19", categoryKey: "BUEROBEDARF", deductibleBasisPoints: 10000 });
    expect(lineOf(d, 1576)).toMatchObject({ side: "D", amountCents: 1900, taxCode: "VST19", vatKz: "66" });
    expect(lineOf(d, 1576).vatBaseCents ?? null).toBeNull();
    expect(lineOf(d, 1000)).toMatchObject({ side: "C", amountCents: 11900 });
    expect(lineOf(d, 1000).taxCode ?? null).toBeNull();
  });

  it("Steuer aus Brutto kaufmännisch gerundet (10,00 brutto -> 1,60 Vorsteuer)", () => {
    const d = planManualEntry(cat({ grossCents: 1000 }), ctx());
    expect(lineOf(d, 1576).amountCents).toBe(160);
    expect(lineOf(d, 4930).amountCents).toBe(840);
  });

  it("7 % (Fachliteratur, Standardschlüssel der Kategorie) über die Bank", () => {
    const d = planManualEntry(cat({ categoryKey: "FACHLITERATUR", grossCents: 10700, moneyAccountNumber: 1200 }), ctx());
    validateEntryDraft(d);
    expect(lineOf(d, 4940)).toMatchObject({ side: "D", amountCents: 10000, taxCode: "VST7" });
    expect(lineOf(d, 1571)).toMatchObject({ side: "D", amountCents: 700, vatKz: "66" });
    expect(lineOf(d, 1200)).toMatchObject({ side: "C", amountCents: 10700 });
  });

  it("ohne Vorsteuer (Versicherung NO_VST): nur zwei Zeilen", () => {
    const d = planManualEntry(cat({ categoryKey: "VERSICHERUNGEN", grossCents: 25000, moneyAccountNumber: 1200 }), ctx());
    expect(d.lines).toHaveLength(2);
    expect(lineOf(d, 4360)).toMatchObject({ side: "D", amountCents: 25000, taxCode: "NO_VST" });
  });

  it("Vorsteuer nicht abziehbar: Brutto in den Aufwand, keine Steuerzeile", () => {
    const d = planManualEntry(cat({ categoryKey: "GESCHENKE_NICHT_ABZ", grossCents: 5950 }), ctx());
    expect(d.lines).toHaveLength(2);
    expect(lineOf(d, 4635)).toMatchObject({ side: "D", amountCents: 5950, taxCode: "VST_NICHT_ABZ" });
  });

  it("Bewirtung: abzugsfähiger Anteil der Kategorie an der Aufwandszeile, Vorsteuer voll", () => {
    const d = planManualEntry(cat({ categoryKey: "BEWIRTUNG_ABZ", grossCents: 11900 }), ctx());
    expect(lineOf(d, 4650)).toMatchObject({ amountCents: 10000, deductibleBasisPoints: 10000 });
    expect(lineOf(d, 1576).deductibleBasisPoints ?? 10000).toBe(10000);
  });

  it("Ausgangsschlüssel bei Ausgabe -> VALIDATION", () => {
    expectCode(() => planManualEntry(cat({ taxCode: "UST19" }), ctx()), "VALIDATION");
  });

  it("Einfuhrumsatzsteuer nur über den Eingangsbeleg -> IMPORT_VAT_VIA_RECEIPT", () => {
    expectCode(() => planManualEntry(cat({ taxCode: "EUST" }), ctx()), "IMPORT_VAT_VIA_RECEIPT");
  });

  it("§ 13b und ig. Erwerb: gezahlter Betrag = Netto, Steuer und Vorsteuer gleich hoch mit Kennzahlen", () => {
    for (const [taxCode, out, input, base, vst] of [
      ["RC13B_EU", 1787, 1577, "46", "67"],
      ["RC13B_OTHER", 1787, 1577, "84", "67"],
      ["IGE19", 1774, 1574, "89", "61"],
    ] as const) {
      const d = validateEntryDraft(planManualEntry(cat({ taxCode, grossCents: 10_003 }), ctx()));
      expect(d.lines).toHaveLength(4);
      expect(d.lines[0]).toMatchObject({ side: "D", amountCents: 10_003, taxCode, vatKz: null });
      expect(lineOf(d, out)).toMatchObject({ side: "C", amountCents: 1901, taxCode, vatKz: base, vatBaseCents: 10_003 });
      expect(lineOf(d, input)).toMatchObject({ side: "D", amountCents: 1901, taxCode, vatKz: vst, vatBaseCents: null });
      expect(d.lines[3]).toMatchObject({ side: "C", amountCents: 10_003 });
    }
  });

  it("§ 13b: Kleinstbetrag trägt die Basis an der Aufwandszeile, Kleinunternehmer ohne Vorsteuer, Einnahme abgelehnt", () => {
    const small = planManualEntry(cat({ taxCode: "RC13B_EU", grossCents: 2 }), ctx());
    expect(small.lines).toHaveLength(2);
    expect(small.lines[0]).toMatchObject({ vatKz: "46", vatBaseCents: 2 });
    const ku = validateEntryDraft(planManualEntry(cat({ taxCode: "RC13B_EU", grossCents: 10_000 }), { ...ctx(), smallBusiness: true }));
    expect(ku.lines.some((l) => l.vatKz === "67")).toBe(false);
    expect(ku.lines.filter((l) => l.accountNumber === ku.lines[0].accountNumber).map((l) => [l.side, l.amountCents, l.categoryKey !== null])).toEqual([["D", 10_000, true], ["D", 1900, false]]);
    expectCode(() => planManualEntry(cat({ categoryKey: "EINNAHME_19", flow: "IN", taxCode: "RC13B_EU" }), ctx()), "VALIDATION");
  });

  it("Ausgabe auf eine Einnahmen-Kategorie -> VALIDATION", () => {
    expectCode(() => planManualEntry(cat({ categoryKey: "EINNAHME_19" }), ctx()), "VALIDATION");
  });
});

describe("Kategorie: Einnahme", () => {
  for (const taxation of ["SOLL", "IST"] as const) {
    it(`Einnahme 19 % bei ${taxation}: Umsatzsteuer sofort fällig mit Kz 81 und Basis`, () => {
      const d = planManualEntry(cat({ categoryKey: "EINNAHME_19", flow: "IN", grossCents: 11900, moneyAccountNumber: 1200 }), ctx({ taxation }));
      validateEntryDraft(d);
      expect(d.lines).toHaveLength(3);
      expect(lineOf(d, 1200)).toMatchObject({ side: "D", amountCents: 11900 });
      expect(lineOf(d, 8400)).toMatchObject({ side: "C", amountCents: 10000, taxCode: "UST19", categoryKey: "EINNAHME_19" });
      expect(lineOf(d, 8400).vatKz ?? null).toBeNull();
      expect(lineOf(d, 1776)).toMatchObject({ side: "C", amountCents: 1900, taxCode: "UST19", vatKz: "81", vatBaseCents: 10000 });
      expect(d.lines.some((l) => l.accountNumber === 1766)).toBe(false);
    });
  }

  it("Einnahme 7 %: Kz 86", () => {
    const d = planManualEntry(cat({ categoryKey: "EINNAHME_7", flow: "IN", grossCents: 10700 }), ctx({ taxation: "IST" }));
    expect(lineOf(d, 1771)).toMatchObject({ side: "C", amountCents: 700, vatKz: "86", vatBaseCents: 10000 });
  });

  it("steuerfreie Ausfuhr: Kz 43 an der Erlöszeile, keine Steuerzeile", () => {
    const d = planManualEntry(cat({ categoryKey: "EINNAHME_AUSFUHR", flow: "IN", grossCents: 50000, moneyAccountNumber: 1200 }), ctx());
    validateEntryDraft(d);
    expect(d.lines).toHaveLength(2);
    expect(lineOf(d, 8120)).toMatchObject({ side: "C", amountCents: 50000, taxCode: "UST0_AUSFUHR", vatKz: "43", vatBaseCents: 50000 });
  });

  it("sonstige Leistung EU / § 13b-Leistung (Steuerschuld des Empfängers): Kz 21 bzw. 60 an der Erlöszeile", () => {
    const ig = planManualEntry(cat({ categoryKey: "EINNAHME_19", flow: "IN", grossCents: 40000, taxCode: "UST0_IG_LEISTUNG" }), ctx());
    validateEntryDraft(ig);
    expect(ig.lines).toHaveLength(2);
    expect(lineOf(ig, 8400)).toMatchObject({ amountCents: 40000, taxCode: "UST0_IG_LEISTUNG", vatKz: "21", vatBaseCents: 40000 });
    const rc = planManualEntry(cat({ categoryKey: "EINNAHME_19", flow: "IN", grossCents: 40000, taxCode: "UST0_13B" }), ctx());
    expect(lineOf(rc, 8400)).toMatchObject({ vatKz: "60", vatBaseCents: 40000 });
  });

  it("Kleinunternehmer: keine Kennzahl", () => {
    const d = planManualEntry(cat({ categoryKey: "EINNAHME_KU", flow: "IN", grossCents: 50000 }), ctx());
    expect(lineOf(d, 8195)).toMatchObject({ side: "C", amountCents: 50000, taxCode: "UST0_KU" });
    expect(lineOf(d, 8195).vatKz ?? null).toBeNull();
  });

  it("Einnahme ohne Steuerschlüssel (Zinserträge): Geld an Ertrag", () => {
    const d = planManualEntry(cat({ categoryKey: "ZINSERTRAG", flow: "IN", grossCents: 1234, moneyAccountNumber: 1200 }), ctx());
    expect(d.lines).toEqual([
      expect.objectContaining({ accountNumber: 1200, side: "D", amountCents: 1234 }),
      expect.objectContaining({ accountNumber: 2650, side: "C", amountCents: 1234, taxCode: null }),
    ]);
  });

  it("Kleinstbetrag ohne Steuer: Kz an der Erlöszeile (keine Zeile mit Betrag 0)", () => {
    const d = planManualEntry(cat({ categoryKey: "EINNAHME_19", flow: "IN", grossCents: 2 }), ctx());
    validateEntryDraft(d);
    expect(d.lines).toHaveLength(2);
    expect(lineOf(d, 8400)).toMatchObject({ amountCents: 2, vatKz: "81", vatBaseCents: 2 });
  });

  it("Eingangsschlüssel bei Einnahme -> VALIDATION", () => {
    expectCode(() => planManualEntry(cat({ categoryKey: "EINNAHME_19", flow: "IN", taxCode: "VST19" }), ctx()), "VALIDATION");
  });

  it("Einnahme auf eine Ausgaben-Kategorie -> VALIDATION", () => {
    expectCode(() => planManualEntry(cat({ flow: "IN" }), ctx()), "VALIDATION");
  });
});

describe("Kategorie: Privat", () => {
  it("Privatentnahme bar: 1800 an Kasse, ohne Steuer", () => {
    const d = planManualEntry(cat({ categoryKey: "PRIVATENTNAHME", grossCents: 30000 }), ctx());
    validateEntryDraft(d);
    expect(d.lines).toEqual([
      expect.objectContaining({ accountNumber: 1800, side: "D", amountCents: 30000, taxCode: null, categoryKey: "PRIVATENTNAHME" }),
      expect.objectContaining({ accountNumber: 1000, side: "C", amountCents: 30000 }),
    ]);
  });

  it("Privatentnahme über die Bank", () => {
    const d = planManualEntry(cat({ categoryKey: "PRIVATENTNAHME", grossCents: 30000, moneyAccountNumber: 1200 }), ctx());
    expect(lineOf(d, 1200)).toMatchObject({ side: "C", amountCents: 30000 });
  });

  it("Privateinlage: Bank an 1890", () => {
    const d = planManualEntry(cat({ categoryKey: "PRIVATEINLAGE", flow: "IN", grossCents: 100000, moneyAccountNumber: 1200 }), ctx());
    validateEntryDraft(d);
    expect(d.lines).toEqual([
      expect.objectContaining({ accountNumber: 1200, side: "D", amountCents: 100000 }),
      expect.objectContaining({ accountNumber: 1890, side: "C", amountCents: 100000, taxCode: null, categoryKey: "PRIVATEINLAGE" }),
    ]);
  });

  it("Steuerschlüssel bei Privat abgelehnt", () => {
    expectCode(() => planManualEntry(cat({ categoryKey: "PRIVATENTNAHME", taxCode: "VST19" }), ctx()), "VALIDATION");
    expectCode(() => planManualEntry(cat({ categoryKey: "PRIVATEINLAGE", flow: "IN", taxCode: "UST19" }), ctx()), "VALIDATION");
    expectCode(() => planManualEntry(cat({ categoryKey: "PRIVATENTNAHME", taxCode: "NO_VST" }), ctx()), "VALIDATION");
  });

  it("Entnahme als Einnahme bzw. Einlage als Ausgabe -> VALIDATION", () => {
    expectCode(() => planManualEntry(cat({ categoryKey: "PRIVATENTNAHME", flow: "IN" }), ctx()), "VALIDATION");
    expectCode(() => planManualEntry(cat({ categoryKey: "PRIVATEINLAGE", flow: "OUT" }), ctx()), "VALIDATION");
  });

  it("Steuerzahlung (Kategorie Steuer): ohne Schlüssel, Standardschlüssel der Kategorie entfällt", () => {
    const d = planManualEntry(cat({ categoryKey: "UST_ZAHLUNG", grossCents: 80000, moneyAccountNumber: 1200 }), ctx());
    expect(d.lines).toEqual([
      expect.objectContaining({ accountNumber: 1780, side: "D", amountCents: 80000, taxCode: null }),
      expect.objectContaining({ accountNumber: 1200, side: "C", amountCents: 80000 }),
    ]);
  });
});

describe("Kategorie: Geldkonto und Kategorie prüfen", () => {
  it("Geldkonto muss Art MONEY oder Systemkonto Bank/Kasse sein", () => {
    expectCode(() => planManualEntry(cat({ moneyAccountNumber: 1400 }), ctx()), "VALIDATION");
    expectCode(() => planManualEntry(cat({ moneyAccountNumber: 4930 }), ctx()), "VALIDATION");
  });

  it("unbekanntes bzw. archiviertes Geldkonto", () => {
    expectCode(() => planManualEntry(cat({ moneyAccountNumber: 1299 }), ctx()), "ACCOUNT_UNKNOWN");
    const archived = accounts.map((a) => (a.number === 1000 ? { ...a, archived: true } : a));
    expectCode(() => planManualEntry(cat(), ctx({ accounts: archived })), "ACCOUNT_ARCHIVED");
  });

  it("Systemkonto Bank ohne Art MONEY gilt als Geldkonto", () => {
    const odd = accounts.map((a) => (a.number === 1200 ? { ...a, kind: "ASSET" as const } : a));
    const d = planManualEntry(cat({ moneyAccountNumber: 1200 }), ctx({ accounts: odd }));
    expect(lineOf(d, 1200).side).toBe("C");
  });

  it("unbekannte, archivierte oder kontolose Kategorie -> CATEGORY_UNUSABLE", () => {
    expectCode(() => planManualEntry(cat({ categoryKey: "GIBT_ES_NICHT" }), ctx()), "CATEGORY_UNUSABLE");
    const archived = categories.map((c) => (c.key === "BUEROBEDARF" ? { ...c, archived: true } : c));
    expectCode(() => planManualEntry(cat(), ctx({ categories: archived })), "CATEGORY_UNUSABLE");
    const noAccount = categories.map((c) => (c.key === "BUEROBEDARF" ? { ...c, accountNumber: null } : c));
    expectCode(() => planManualEntry(cat(), ctx({ categories: noAccount })), "CATEGORY_UNUSABLE");
  });

  it("fehlendes Vorsteuerkonto -> ACCOUNT_UNKNOWN (nie raten)", () => {
    const without = accounts.filter((a) => a.systemKey !== "INPUT_VAT_19");
    expectCode(() => planManualEntry(cat(), ctx({ accounts: without })), "ACCOUNT_UNKNOWN");
  });

  it("Geldkonto gleich Kategoriekonto -> VALIDATION", () => {
    expectCode(() => planManualEntry(cat({ categoryKey: "UMBUCHUNG", moneyAccountNumber: 1360 }), ctx()), "VALIDATION");
  });
});

describe("Kontenpaar", () => {
  it("Soll an Haben ohne Steuer", () => {
    const d = planManualEntry(pair(), ctx());
    validateEntryDraft(d);
    expect(d.origin).toBe("MANUAL");
    expect(d.lines).toEqual([
      { accountNumber: 1360, side: "D", amountCents: 50000 },
      { accountNumber: 1200, side: "C", amountCents: 50000 },
    ]);
  });

  it("Steuerkonto abgelehnt (Umsatzsteuer, nicht fällig, Vorsteuer, Vorauszahlung)", () => {
    for (const n of [1776, 1766, 1576, 1787, 1577, 1588, 1780]) {
      expectCode(() => planManualEntry(pair({ debitAccount: n }), ctx()), "VALIDATION");
      expectCode(() => planManualEntry(pair({ creditAccount: n }), ctx()), "VALIDATION");
    }
  });

  it("Debitoren-/Kreditoren-Sammelkonto abgelehnt (offene Posten nur über Belege und Zahlungen)", () => {
    for (const n of [1400, 1600]) {
      expectCode(() => planManualEntry(pair({ debitAccount: n }), ctx()), "VALIDATION");
      expectCode(() => planManualEntry(pair({ creditAccount: n }), ctx()), "VALIDATION");
    }
  });

  it("Kleinstbetrag: Erlöszeile aus der Handbuchung entspricht deriveKz (gleiche Regel)", () => {
    const d = planManualEntry(cat({ categoryKey: "EINNAHME_19", flow: "IN", grossCents: 2 }), ctx());
    const l = lineOf(d, 8400);
    const kind = accounts.find((a) => a.number === 8400)?.kind ?? "REVENUE";
    expect(deriveKz({ side: l.side, taxCode: l.taxCode, vatBaseCents: l.vatBaseCents }, { number: 8400, kind, systemKey: null })).toEqual({
      vatKz: l.vatKz,
      vatBaseCents: l.vatBaseCents,
    });
  });

  it("gleiche Konten -> VALIDATION, unbekannt -> ACCOUNT_UNKNOWN, archiviert -> ACCOUNT_ARCHIVED", () => {
    expectCode(() => planManualEntry(pair({ creditAccount: 1360 }), ctx()), "VALIDATION");
    expectCode(() => planManualEntry(pair({ debitAccount: 1299 }), ctx()), "ACCOUNT_UNKNOWN");
    const archived = accounts.map((a) => (a.number === 1200 ? { ...a, archived: true } : a));
    expectCode(() => planManualEntry(pair(), ctx({ accounts: archived })), "ACCOUNT_ARCHIVED");
  });
});
