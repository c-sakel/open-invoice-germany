import { describe, expect, it } from "vitest";
import { computeLineTax, payableOf, planIncomingEntry, type IncomingAllocationLine, type PlanIncomingEntryInput } from "@/domain/accounting/posting/incoming";
import { splitEntertainment } from "@/domain/accounting/incoming/suggest-rules";
import { taxCodeByValue, type TaxCode } from "@/domain/accounting/tax-code/codes";
import { berlinMidnight } from "@/lib/berlin-time";
import { ACC, SUPPLIER_ID, YEAR, balances, doc, expectCode, skr03Accounts, skr03Categories, valid } from "../helpers/posting-incoming";

function code(v: string): TaxCode {
  const c = taxCodeByValue(v);
  if (c === null) throw new Error(v);
  return c;
}

function plan(lines: IncomingAllocationLine[], over: Partial<PlanIncomingEntryInput> = {}) {
  return planIncomingEntry({
    doc: doc(),
    lines,
    categories: skr03Categories(),
    accounts: skr03Accounts(),
    mode: "OPEN",
    moneyAccount: null,
    taxation: "SOLL",
    ...over,
  });
}

function strip(lines: ReturnType<typeof valid>["lines"]) {
  return lines.map((l) => ({ a: l.accountNumber, s: l.side, c: l.amountCents, kz: l.vatKz, base: l.vatBaseCents, tc: l.taxCode }));
}

describe("computeLineTax", () => {
  it("rechnet 19 %/7 %/nicht abziehbar aus dem Netto", () => {
    expect(computeLineTax({ netCents: 10000 }, code("VST19"))).toBe(1900);
    expect(computeLineTax({ netCents: 3333 }, code("VST7"))).toBe(233);
    expect(computeLineTax({ netCents: 5000 }, code("VST_NICHT_ABZ"))).toBe(950);
    expect(computeLineTax({ netCents: 5000, taxCents: 350 }, code("VST_NICHT_ABZ7"))).toBe(350);
    expectCode(() => computeLineTax({ netCents: 5000, taxCents: 950 }, code("VST_NICHT_ABZ7")), "TAX_MISMATCH");
    expect(computeLineTax({ netCents: 5 }, code("VST19"))).toBe(1);
  });

  it("übernimmt eine Angabe bis ±2 Cent, lehnt ±3 Cent ab", () => {
    expect(computeLineTax({ netCents: 10000, taxCents: 1902 }, code("VST19"))).toBe(1902);
    expect(computeLineTax({ netCents: 10000, taxCents: 1898 }, code("VST19"))).toBe(1898);
    expectCode(() => computeLineTax({ netCents: 10000, taxCents: 1903 }, code("VST19")), "TAX_MISMATCH");
    expectCode(() => computeLineTax({ netCents: 10000, taxCents: 1897 }, code("VST19")), "TAX_MISMATCH");
    expectCode(() => computeLineTax({ netCents: 0, taxCents: 1 }, code("VST19")), "TAX_MISMATCH");
  });

  it("§ 13b und ig. Erwerb immer gerechnet, Angabe ohne Wirkung", () => {
    expect(computeLineTax({ netCents: 100000, taxCents: 0 }, code("RC13B_EU"))).toBe(19000);
    expect(computeLineTax({ netCents: 100000, taxCents: 5 }, code("RC13B_OTHER"))).toBe(19000);
    expect(computeLineTax({ netCents: 100000 }, code("IGE19"))).toBe(19000);
    expect(computeLineTax({ netCents: 100000 }, code("IGE7"))).toBe(7000);
  });

  it("VST0/NO_VST ergeben 0, EUSt = Angabe bei Netto 0", () => {
    expect(computeLineTax({ netCents: 5000 }, code("VST0"))).toBe(0);
    expect(computeLineTax({ netCents: 5000, taxCents: 2 }, code("NO_VST"))).toBe(0);
    expectCode(() => computeLineTax({ netCents: 5000, taxCents: 3 }, code("NO_VST")), "TAX_MISMATCH");
    expect(computeLineTax({ netCents: 0, taxCents: 4321 }, code("EUST"))).toBe(4321);
    expectCode(() => computeLineTax({ netCents: 1, taxCents: 4321 }, code("EUST")), "VALIDATION");
    expectCode(() => computeLineTax({ netCents: 0 }, code("EUST")), "VALIDATION");
  });

  it("lehnt Ausgangsschlüssel und ungültige Beträge ab", () => {
    expectCode(() => computeLineTax({ netCents: 100 }, code("UST19")), "VALIDATION");
    expectCode(() => computeLineTax({ netCents: -1 }, code("VST19")), "VALIDATION");
    expectCode(() => computeLineTax({ netCents: 1.5 }, code("VST19")), "VALIDATION");
  });
});

describe("payableOf", () => {
  it("zahlungswirksamer Beitrag je Schlüssel", () => {
    expect(payableOf({ netCents: 10000, taxCents: 1900 }, code("VST19"))).toBe(11900);
    expect(payableOf({ netCents: 5000, taxCents: 950 }, code("VST_NICHT_ABZ"))).toBe(5950);
    expect(payableOf({ netCents: 5000, taxCents: 350 }, code("VST_NICHT_ABZ7"))).toBe(5350);
    expect(payableOf({ netCents: 5000, taxCents: 0 }, code("NO_VST"))).toBe(5000);
    expect(payableOf({ netCents: 100000, taxCents: 19000 }, code("RC13B_EU"))).toBe(100000);
    expect(payableOf({ netCents: 100000, taxCents: 7000 }, code("IGE7"))).toBe(100000);
    expect(payableOf({ netCents: 0, taxCents: 4321 }, code("EUST"))).toBe(4321);
  });
});

describe("planIncomingEntry", () => {
  it("19 % offen: Aufwand, Vorsteuer Kz 66, Verbindlichkeit mit Lieferant", () => {
    const v = valid(plan([{ categoryKey: "BUEROBEDARF", netCents: 10000, taxCode: "VST19" }]));
    expect(v.origin).toBe("INCOMING");
    expect(v.originId).toBe("beleg-2442-1");
    expect(v.text).toBe("Muster Bürobedarf GmbH RE-2442-001");
    expect(v.documentDate.getTime()).toBe(berlinMidnight(YEAR, 3, 10).getTime());
    expect(v.bookingDate.getTime()).toBe(v.documentDate.getTime());
    expect(strip(v.lines)).toEqual([
      { a: ACC.buero, s: "D", c: 10000, kz: null, base: null, tc: "VST19" },
      { a: ACC.vst19, s: "D", c: 1900, kz: "66", base: null, tc: "VST19" },
      { a: ACC.payables, s: "C", c: 11900, kz: null, base: null, tc: null },
    ]);
    expect(v.lines[0].categoryKey).toBe("BUEROBEDARF");
    expect(v.lines[0].deductibleBasisPoints).toBe(10000);
    expect(v.lines[2].customerId).toBe(SUPPLIER_ID);
    expect(v.totalCents).toBe(11900);
  });

  it("19/7 gemischt und ohne Vorsteuer: Gegenzeile = Brutto", () => {
    const v = valid(
      plan(
        [
          { categoryKey: "BUEROBEDARF", netCents: 10000, taxCode: "VST19" },
          { categoryKey: "FACHLITERATUR", netCents: 3333, taxCode: "VST7" },
          { categoryKey: "VERSICHERUNGEN", netCents: 5000, taxCode: "NO_VST" },
        ],
        { doc: doc({ grossCents: 20466 }) },
      ),
    );
    expect(strip(v.lines)).toEqual([
      { a: ACC.buero, s: "D", c: 10000, kz: null, base: null, tc: "VST19" },
      { a: ACC.vst19, s: "D", c: 1900, kz: "66", base: null, tc: "VST19" },
      { a: ACC.literatur, s: "D", c: 3333, kz: null, base: null, tc: "VST7" },
      { a: ACC.vst7, s: "D", c: 233, kz: "66", base: null, tc: "VST7" },
      { a: ACC.versicherung, s: "D", c: 5000, kz: null, base: null, tc: "NO_VST" },
      { a: ACC.payables, s: "C", c: 20466, kz: null, base: null, tc: null },
    ]);
  });

  it("sofort bezahlt: Gegenzeile Geldkonto ohne Lieferant; ohne Geldkonto abgelehnt", () => {
    const v = valid(plan([{ categoryKey: "BUEROBEDARF", netCents: 10000, taxCode: "VST19" }], { mode: "PAID", moneyAccount: ACC.bank }));
    const last = v.lines[v.lines.length - 1];
    expect(last).toMatchObject({ accountNumber: ACC.bank, side: "C", amountCents: 11900, customerId: null });
    expectCode(() => plan([{ categoryKey: "BUEROBEDARF", netCents: 10000, taxCode: "VST19" }], { mode: "PAID", moneyAccount: null }), "VALIDATION");
  });

  it("nicht abziehbare Vorsteuer 19 % und 7 %: Steuer im Aufwand, keine Vorsteuerzeile, Anteil 0", () => {
    const v = valid(plan([{ categoryKey: "GESCHENKE_NICHT_ABZ", netCents: 5000, taxCode: "VST_NICHT_ABZ" }], { doc: doc({ grossCents: 5950 }) }));
    expect(strip(v.lines)).toEqual([
      { a: ACC.geschenkNichtAbz, s: "D", c: 5950, kz: null, base: null, tc: "VST_NICHT_ABZ" },
      { a: ACC.payables, s: "C", c: 5950, kz: null, base: null, tc: null },
    ]);
    expect(v.lines[0].deductibleBasisPoints).toBe(0);
    const v7 = valid(plan([{ categoryKey: "GESCHENKE_NICHT_ABZ", netCents: 5000, taxCode: "VST_NICHT_ABZ7", taxCents: 350 }], { doc: doc({ grossCents: 5350 }) }));
    expect(strip(v7.lines)).toEqual([
      { a: ACC.geschenkNichtAbz, s: "D", c: 5350, kz: null, base: null, tc: "VST_NICHT_ABZ7" },
      { a: ACC.payables, s: "C", c: 5350, kz: null, base: null, tc: null },
    ]);
  });

  it("Bewirtung 70/30: Summe exakt, je Teil eigene Kategorie", () => {
    const parts = splitEntertainment({ categoryKey: "BEWIRTUNG_ABZ", netCents: 10001, taxCode: "VST19", taxCents: 1900 });
    expect(parts).toEqual([
      { categoryKey: "BEWIRTUNG_ABZ", netCents: 7001, taxCode: "VST19", taxCents: 1330 },
      { categoryKey: "BEWIRTUNG_NICHT_ABZ", netCents: 3000, taxCode: "VST19", taxCents: 570 },
    ]);
    const v = valid(plan(parts, { doc: doc({ grossCents: 11901 }) }));
    expect(strip(v.lines)).toEqual([
      { a: ACC.bewirtungAbz, s: "D", c: 7001, kz: null, base: null, tc: "VST19" },
      { a: ACC.vst19, s: "D", c: 1330, kz: "66", base: null, tc: "VST19" },
      { a: ACC.bewirtungNichtAbz, s: "D", c: 3000, kz: null, base: null, tc: "VST19" },
      { a: ACC.vst19, s: "D", c: 570, kz: "66", base: null, tc: "VST19" },
      { a: ACC.payables, s: "C", c: 11901, kz: null, base: null, tc: null },
    ]);
    // Abzugsfähiger Anteil je Zeile: die Teilung 70/30 geschieht über die Kategorien (abzugsfähig 10000, nicht abzugsfähig 0).
    expect(v.lines[0].deductibleBasisPoints).toBe(10000);
    expect(v.lines[2].deductibleBasisPoints).toBe(0);
  });

  it("§ 13b EU-Leistung: Kz 46 (Basis) / 47 (Steuer) / 67 (Vorsteuer), Steuer = Vorsteuer, Kreditor = Netto", () => {
    const v = valid(plan([{ categoryKey: "FREMDLEISTUNG_13B_EU", netCents: 100000, taxCode: "RC13B_EU", taxCents: 0 }], { doc: doc({ grossCents: 100000 }) }));
    expect(strip(v.lines)).toEqual([
      { a: ACC.fremd, s: "D", c: 100000, kz: null, base: null, tc: "RC13B_EU" },
      { a: ACC.rcOut, s: "C", c: 19000, kz: "46", base: 100000, tc: "RC13B_EU" },
      { a: ACC.rcIn, s: "D", c: 19000, kz: "67", base: null, tc: "RC13B_EU" },
      { a: ACC.payables, s: "C", c: 100000, kz: null, base: null, tc: null },
    ]);
    // Die Steuerzeile mit Basis-Kz 46 meldet ihren Betrag unter der Steuer-Kz 47 des Schlüssels.
    expect(code("RC13B_EU").vatKzTax).toBe(47);
    const b = balances(v.lines);
    expect(-(b.get(ACC.rcOut) ?? 0)).toBe(b.get(ACC.rcIn));
  });

  it("§ 13b Drittland/Inland: Kz 84 (Basis) / 85 (Steuer), Vorsteuer 67", () => {
    const v = valid(plan([{ categoryKey: "FREMDLEISTUNG_13B", netCents: 25000, taxCode: "RC13B_OTHER" }], { doc: doc({ grossCents: 25000 }) }));
    expect(strip(v.lines)).toEqual([
      { a: ACC.fremd, s: "D", c: 25000, kz: null, base: null, tc: "RC13B_OTHER" },
      { a: ACC.rcOut, s: "C", c: 4750, kz: "84", base: 25000, tc: "RC13B_OTHER" },
      { a: ACC.rcIn, s: "D", c: 4750, kz: "67", base: null, tc: "RC13B_OTHER" },
      { a: ACC.payables, s: "C", c: 25000, kz: null, base: null, tc: null },
    ]);
    expect(code("RC13B_OTHER").vatKzTax).toBe(85);
  });

  it("§ 13b Kleinstbetrag mit Steuer 0: Basis-Kz an der Aufwandszeile", () => {
    const v = valid(plan([{ categoryKey: "FREMDLEISTUNG_13B_EU", netCents: 2, taxCode: "RC13B_EU" }], { doc: doc({ grossCents: 2 }) }));
    expect(strip(v.lines)).toEqual([
      { a: ACC.fremd, s: "D", c: 2, kz: "46", base: 2, tc: "RC13B_EU" },
      { a: ACC.payables, s: "C", c: 2, kz: null, base: null, tc: null },
    ]);
  });

  it("ig. Erwerb 19 % (Kz 89/61) und 7 % (Kz 93/61); fehlende 7-%-Konten -> ACCOUNT_UNKNOWN", () => {
    const v19 = valid(plan([{ categoryKey: "WARENEINKAUF", netCents: 50000, taxCode: "IGE19" }], { doc: doc({ grossCents: 50000 }) }));
    expect(strip(v19.lines)).toEqual([
      { a: ACC.waren, s: "D", c: 50000, kz: null, base: null, tc: "IGE19" },
      { a: ACC.igeOut19, s: "C", c: 9500, kz: "89", base: 50000, tc: "IGE19" },
      { a: ACC.igeIn19, s: "D", c: 9500, kz: "61", base: null, tc: "IGE19" },
      { a: ACC.payables, s: "C", c: 50000, kz: null, base: null, tc: null },
    ]);
    const line7: IncomingAllocationLine = { categoryKey: "WARENEINKAUF_7", netCents: 50000, taxCode: "IGE7" };
    expectCode(() => plan([line7], { doc: doc({ grossCents: 50000 }) }), "ACCOUNT_UNKNOWN");
    const v7 = valid(plan([line7], { doc: doc({ grossCents: 50000 }), accounts: skr03Accounts({ VAT_OUT_IGE_7: ACC.igeOut7, INPUT_VAT_IGE_7: ACC.igeIn7 }) }));
    expect(strip(v7.lines).slice(1, 3)).toEqual([
      { a: ACC.igeOut7, s: "C", c: 3500, kz: "93", base: 50000, tc: "IGE7" },
      { a: ACC.igeIn7, s: "D", c: 3500, kz: "61", base: null, tc: "IGE7" },
    ]);
  });

  it("Einfuhrumsatzsteuer: Netto 0, Vorsteuer EUSt Kz 62 = Betrag aus dem Bescheid", () => {
    const v = valid(plan([{ categoryKey: "WARENEINKAUF", netCents: 0, taxCode: "EUST", taxCents: 4321 }], { doc: doc({ grossCents: 4321 }) }));
    expect(strip(v.lines)).toEqual([
      { a: ACC.eust, s: "D", c: 4321, kz: "62", base: null, tc: "EUST" },
      { a: ACC.payables, s: "C", c: 4321, kz: null, base: null, tc: null },
    ]);
  });

  it("Gutschrift: spiegelbildlich, Bemessungsgrundlage negativ, Saldo Rechnung + Gutschrift 0", () => {
    const lines: IncomingAllocationLine[] = [
      { categoryKey: "BUEROBEDARF", netCents: 10000, taxCode: "VST19" },
      { categoryKey: "FREMDLEISTUNG_13B_EU", netCents: 20000, taxCode: "RC13B_EU" },
    ];
    const inv = valid(plan(lines, { doc: doc({ grossCents: 31900 }) }));
    const cn = valid(plan(lines, { doc: doc({ docType: "CREDIT_NOTE", grossCents: 31900 }) }));
    expect(cn.lines.map((l) => l.side)).toEqual(inv.lines.map((l) => (l.side === "D" ? "C" : "D")));
    expect(cn.lines.find((l) => l.vatKz === "46")?.vatBaseCents).toBe(-20000);
    for (const [, v] of balances([...inv.lines, ...cn.lines])) expect(v).toBe(0);
  });

  it("Steuer ±2 Cent akzeptiert, ±3 Cent abgelehnt", () => {
    valid(plan([{ categoryKey: "BUEROBEDARF", netCents: 10000, taxCode: "VST19", taxCents: 1902 }], { doc: doc({ grossCents: 11902 }) }));
    valid(plan([{ categoryKey: "BUEROBEDARF", netCents: 10000, taxCode: "VST19", taxCents: 1898 }], { doc: doc({ grossCents: 11898 }) }));
    expectCode(() => plan([{ categoryKey: "BUEROBEDARF", netCents: 10000, taxCode: "VST19", taxCents: 1903 }], { doc: doc({ grossCents: 11903 }) }), "TAX_MISMATCH");
    expectCode(() => plan([{ categoryKey: "BUEROBEDARF", netCents: 10000, taxCode: "VST19", taxCents: 1897 }], { doc: doc({ grossCents: 11897 }) }), "TAX_MISMATCH");
  });

  it("Summe ≠ Brutto abgelehnt", () => {
    expectCode(() => plan([{ categoryKey: "BUEROBEDARF", netCents: 10000, taxCode: "VST19" }], { doc: doc({ grossCents: 11901 }) }), "ALLOCATION_SUM_MISMATCH");
    // § 13b: Steuer ist nicht zahlungswirksam
    expectCode(() => plan([{ categoryKey: "FREMDLEISTUNG_13B_EU", netCents: 100000, taxCode: "RC13B_EU" }], { doc: doc({ grossCents: 119000 }) }), "ALLOCATION_SUM_MISMATCH");
  });

  it("Kategorie unbrauchbar: unbekannt, archiviert, ohne Konto, Einnahme", () => {
    const line = (categoryKey: string): IncomingAllocationLine[] => [{ categoryKey, netCents: 10000, taxCode: "VST19" }];
    expectCode(() => plan(line("GIBT_ES_NICHT")), "CATEGORY_UNUSABLE");
    expectCode(() => plan(line("BUEROBEDARF"), { categories: skr03Categories({ BUEROBEDARF: { archived: true } }) }), "CATEGORY_UNUSABLE");
    expectCode(() => plan(line("BUEROBEDARF"), { categories: skr03Categories({ BUEROBEDARF: { accountNumber: null } }) }), "CATEGORY_UNUSABLE");
    expectCode(() => plan(line("EINNAHME_19")), "CATEGORY_UNUSABLE");
    valid(plan(line("ANLAGE_BUEROEINRICHTUNG")));
  });

  it("fehlende Systemkonten -> ACCOUNT_UNKNOWN", () => {
    const l: IncomingAllocationLine[] = [{ categoryKey: "BUEROBEDARF", netCents: 10000, taxCode: "VST19" }];
    expectCode(() => plan(l, { accounts: skr03Accounts({ PAYABLES: null }) }), "ACCOUNT_UNKNOWN");
    expectCode(() => plan(l, { accounts: skr03Accounts({ INPUT_VAT_19: null }) }), "ACCOUNT_UNKNOWN");
    expectCode(
      () => plan([{ categoryKey: "FREMDLEISTUNG_13B_EU", netCents: 100, taxCode: "RC13B_EU" }], { doc: doc({ grossCents: 100 }), accounts: skr03Accounts({ VAT_OUT_13B_19: null }) }),
      "ACCOUNT_UNKNOWN",
    );
    // ohne Steuer wird kein Vorsteuerkonto gebraucht
    valid(plan([{ categoryKey: "VERSICHERUNGEN", netCents: 5000, taxCode: "NO_VST" }], { doc: doc({ grossCents: 5000 }), accounts: skr03Accounts({ INPUT_VAT_19: null }) }));
  });

  it("Belegdatum = Berliner Tag, Buchungsdatum aus der Eingabe", () => {
    const v = valid(
      plan([{ categoryKey: "BUEROBEDARF", netCents: 10000, taxCode: "VST19" }], {
        doc: doc({ issueDate: new Date(`${YEAR}-12-31T23:30:00.000Z`) }),
        bookingDate: new Date(`${YEAR + 1}-01-05T12:00:00.000Z`),
      }),
    );
    expect(v.documentDate.getTime()).toBe(berlinMidnight(YEAR + 1, 1, 1).getTime());
    expect(v.bookingDate.getTime()).toBe(berlinMidnight(YEAR + 1, 1, 5).getTime());
  });

  it("Text bereinigt und gekürzt, ohne Angaben „Eingangsbeleg“, Zeilentext übernommen", () => {
    const long = valid(
      plan([{ categoryKey: "BUEROBEDARF", netCents: 10000, taxCode: "VST19", text: "  Papier\nund Toner " }], {
        doc: doc({ supplierName: `Lieferant‮ mit\tSteuerzeichen ${"x".repeat(300)}` }),
      }),
    );
    expect(long.text.length).toBeLessThanOrEqual(200);
    expect(long.text.startsWith("Lieferant mit Steuerzeichen")).toBe(true);
    expect(long.lines[0].text).toBe("Papier und Toner");
    const none = valid(plan([{ categoryKey: "BUEROBEDARF", netCents: 10000, taxCode: "VST19" }], { doc: doc({ supplierName: null, number: null }) }));
    expect(none.text).toBe("Eingangsbeleg");
  });

  it("Belegtyp OTHER nicht buchbar, leere Kontierung abgelehnt", () => {
    expectCode(() => plan([{ categoryKey: "BUEROBEDARF", netCents: 10000, taxCode: "VST19" }], { doc: doc({ docType: "OTHER" }) }), "INCOMING_NOT_BOOKABLE");
    expectCode(() => plan([]), "VALIDATION");
    expectCode(() => plan([{ categoryKey: "BUEROBEDARF", netCents: 10000, taxCode: "UST19" }]), "VALIDATION");
  });
});
