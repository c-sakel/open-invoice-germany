import { describe, expect, it } from "vitest";
import {
  rateSplitHint,
  reverseChargeHint,
  entertainmentSplitHint,
  isForeignEuVatId,
  splitEntertainment,
  suggestAllocations,
  suggestWithSource,
  taxCodeForRate,
  type SuggestAllocationsInput,
} from "@/domain/accounting/incoming/suggest-rules";
import { planIncomingEntry } from "@/domain/accounting/posting/incoming";
import { mulDivRoundHalfUp } from "@/lib/money";
import { doc, skr03Accounts, skr03Categories, valid } from "../helpers/posting-incoming";

const categories = skr03Categories();

function suggest(over: Partial<SuggestAllocationsInput>) {
  return suggestAllocations({ doc: { grossCents: null, supplierVatId: null }, extraction: null, supplierHistory: null, categories, ...over });
}

/** Ein Vorschlag mit passendem Brutto ist ohne Änderung buchbar (Summen exakt, Steuer in der Toleranz). */
function bookable(lines: ReturnType<typeof suggest>, grossCents: number): void {
  valid(
    planIncomingEntry({
      doc: doc({ grossCents }),
      lines,
      categories,
      accounts: skr03Accounts(),
      mode: "OPEN",
      moneyAccount: null,
      taxation: "SOLL",
    }),
  );
}

describe("suggestAllocations", () => {
  it("Lieferantenhistorie vor Auslesen: Kategorie und Schlüssel je Satz aus der letzten Kontierung", () => {
    const lines = suggest({
      supplierHistory: [
        { categoryKey: "SOFTWARE", taxCode: "VST19", netCents: 5000 },
        { categoryKey: "FACHLITERATUR", taxCode: "VST7", netCents: 900 },
      ],
      extraction: { taxes: [{ rateBasisPoints: 1900, netCents: 10000, taxCents: 1900 }, { rateBasisPoints: 700, netCents: 2000, taxCents: 140 }] },
    });
    expect(lines).toEqual([
      { categoryKey: "SOFTWARE", netCents: 10000, taxCode: "VST19", taxCents: 1900, source: "SUGGESTION" },
      { categoryKey: "FACHLITERATUR", netCents: 2000, taxCode: "VST7", taxCents: 140, source: "SUGGESTION" },
    ]);
    bookable(lines, 14040);
  });

  it("Historie kennt den Satz nicht: Schlüssel aus dem Satz, Kategorie SONSTIGER_AUFWAND", () => {
    const lines = suggest({
      supplierHistory: [{ categoryKey: "SOFTWARE", taxCode: "VST19", netCents: 5000 }],
      extraction: { taxes: [{ rateBasisPoints: 700, netCents: 2000, taxCents: 140 }] },
    });
    expect(lines).toEqual([{ categoryKey: "SONSTIGER_AUFWAND", netCents: 2000, taxCode: "VST7", taxCents: 140, source: "SUGGESTION" }]);
  });

  it("Auslaendischer Anbieter: Steuer nur, wenn der Beleg sie ausweist oder die Historie sie kennt", () => {
    const foreign = (over: Partial<SuggestAllocationsInput>) => suggest({ doc: { grossCents: 2500, supplierVatId: null }, foreignSupplier: true, ...over });
    expect(foreign({})).toEqual([]);
    expect(foreign({ extraction: { taxes: [{ rateBasisPoints: 0, netCents: 2500, taxCents: 0 }] } })).toEqual([]);
    expect(foreign({ extraction: { taxes: [{ rateBasisPoints: 1900, netCents: 2101, taxCents: 399 }] } })).toMatchObject([{ taxCode: "VST19", taxCents: 399 }]);
    expect(foreign({ extraction: { taxes: [{ rateBasisPoints: 0, netCents: 2500, taxCents: 0, category: "AE" }] } })).toMatchObject([{ taxCode: "RC13B_OTHER" }]);
    expect(foreign({ supplierHistory: [{ categoryKey: "SOFTWARE", taxCode: "RC13B_OTHER", netCents: 2500 }] })).toMatchObject([{ categoryKey: "SOFTWARE", taxCode: "RC13B_OTHER", netCents: 2500 }]);
  });

  it("Auslesen ohne Historie: 19 -> VST19, 7 -> VST7, 0 -> VST0, Kategorie immer SONSTIGER_AUFWAND", () => {
    const lines = suggest({
      extraction: {
        taxes: [
          { rateBasisPoints: 1900, netCents: 10000, taxCents: 1900 },
          { rateBasisPoints: 700, netCents: 2000, taxCents: 140 },
          { rateBasisPoints: 0, netCents: 500, taxCents: 0 },
        ],
      },
    });
    expect(lines).toEqual([
      { categoryKey: "SONSTIGER_AUFWAND", netCents: 10000, taxCode: "VST19", taxCents: 1900, source: "SUGGESTION" },
      { categoryKey: "SONSTIGER_AUFWAND", netCents: 2000, taxCode: "VST7", taxCents: 140, source: "SUGGESTION" },
      { categoryKey: "SONSTIGER_AUFWAND", netCents: 500, taxCode: "VST0", source: "SUGGESTION" },
    ]);
    bookable(lines, 14540);
  });

  it("E-Rechnung AE -> § 13b (EU nur bei ausländischer EU-USt-IdNr.), K -> ig. Erwerb", () => {
    const ae = { taxes: [{ rateBasisPoints: 0, netCents: 10000, taxCents: 0, category: "AE" }] };
    expect(suggest({ extraction: ae, doc: { grossCents: 10000, supplierVatId: "ATU12345678" } })).toEqual([
      { categoryKey: "SONSTIGER_AUFWAND", netCents: 10000, taxCode: "RC13B_EU", source: "SUGGESTION" },
    ]);
    expect(suggest({ extraction: ae, doc: { grossCents: 10000, supplierVatId: "DE123456789" } })[0].taxCode).toBe("RC13B_OTHER");
    expect(suggest({ extraction: ae, doc: { grossCents: 10000, supplierVatId: null } })[0].taxCode).toBe("RC13B_OTHER");
    const k = suggest({ extraction: { taxes: [{ rateBasisPoints: 0, netCents: 7000, taxCents: 0, category: "K" }] }, doc: { grossCents: 7000, supplierVatId: "FR12345678901" } });
    expect(k).toEqual([{ categoryKey: "SONSTIGER_AUFWAND", netCents: 7000, taxCode: "IGE19", source: "SUGGESTION" }]);
    bookable(k, 7000);
    bookable(suggest({ extraction: ae, doc: { grossCents: 10000, supplierVatId: "ATU12345678" } }), 10000);
  });

  it("Historie mit § 13b-Kategorie greift für den 0-%-Satz der Rechnung", () => {
    const lines = suggest({
      supplierHistory: [{ categoryKey: "FREMDLEISTUNG_13B_EU", taxCode: "RC13B_EU", netCents: 40000 }],
      extraction: { taxes: [{ rateBasisPoints: 0, netCents: 10000, taxCents: 0, category: "AE" }] },
      doc: { grossCents: 10000, supplierVatId: "NL123456789B01" },
    });
    expect(lines).toEqual([{ categoryKey: "FREMDLEISTUNG_13B_EU", netCents: 10000, taxCode: "RC13B_EU", source: "SUGGESTION" }]);
  });

  it("ohne Steuerzeilen, mit Historie: eine Zeile über das Brutto mit Kategorie/Schlüssel der Historie", () => {
    const lines = suggest({ doc: { grossCents: 119000, supplierVatId: null }, supplierHistory: [{ categoryKey: "MIETE", taxCode: "VST19", netCents: 100000 }] });
    expect(lines).toEqual([{ categoryKey: "MIETE", netCents: 100000, taxCode: "VST19", taxCents: 19000, source: "SUGGESTION" }]);
    const noVst = suggest({ doc: { grossCents: 4567, supplierVatId: null }, supplierHistory: [{ categoryKey: "VERSICHERUNGEN", taxCode: "NO_VST", netCents: 4000 }] });
    expect(noVst).toEqual([{ categoryKey: "VERSICHERUNGEN", netCents: 4567, taxCode: "NO_VST", source: "SUGGESTION" }]);
  });

  it("ohne Daten: eine Zeile Brutto mit VST19 zurückgerechnet (Netto + Steuer = Brutto)", () => {
    expect(suggest({ doc: { grossCents: 11900, supplierVatId: null } })).toEqual([
      { categoryKey: "SONSTIGER_AUFWAND", netCents: 10000, taxCode: "VST19", taxCents: 1900, source: "SUGGESTION" },
    ]);
    for (const gross of [1, 2, 7, 1000, 9999, 12345, 2147483]) {
      const lines = suggest({ doc: { grossCents: gross, supplierVatId: null } });
      expect(lines).toHaveLength(1);
      expect(lines[0].netCents + (lines[0].taxCents ?? 0)).toBe(gross);
      bookable(lines, gross);
    }
  });

  it("ohne Brutto und ohne Daten: kein Vorschlag", () => {
    expect(suggest({})).toEqual([]);
    expect(suggest({ extraction: { taxes: [] }, supplierHistory: [] })).toEqual([]);
  });

  it("archivierte oder unbrauchbare Kategorien der Historie werden übergangen", () => {
    const archived = skr03Categories({ SOFTWARE: { archived: true } });
    const lines = suggestAllocations({
      doc: { grossCents: 11900, supplierVatId: null },
      extraction: null,
      supplierHistory: [
        { categoryKey: "SOFTWARE", taxCode: "VST19", netCents: 5000 },
        { categoryKey: "EINNAHME_19", taxCode: "VST19", netCents: 9000 },
        { categoryKey: "BUEROBEDARF", taxCode: "UST19", netCents: 9000 },
      ],
      categories: archived,
    });
    expect(lines).toEqual([{ categoryKey: "SONSTIGER_AUFWAND", netCents: 10000, taxCode: "VST19", taxCents: 1900, source: "SUGGESTION" }]);
  });

  it("Bewirtung aus der Historie wird 70/30 geteilt", () => {
    const lines = suggest({
      supplierHistory: [
        { categoryKey: "BEWIRTUNG_ABZ", taxCode: "VST19", netCents: 7000 },
        { categoryKey: "BEWIRTUNG_NICHT_ABZ", taxCode: "VST19", netCents: 3000 },
      ],
      extraction: { taxes: [{ rateBasisPoints: 1900, netCents: 10000, taxCents: 1900 }] },
    });
    expect(lines).toEqual([
      { categoryKey: "BEWIRTUNG_ABZ", netCents: 7000, taxCode: "VST19", taxCents: 1330, source: "SUGGESTION" },
      { categoryKey: "BEWIRTUNG_NICHT_ABZ", netCents: 3000, taxCode: "VST19", taxCents: 570, source: "SUGGESTION" },
    ]);
    bookable(lines, 11900);
  });
});

describe("splitEntertainment", () => {
  it("70/30 mit exakten Summen für viele Beträge, mit und ohne angegebene Steuer", () => {
    for (let net = 0; net <= 3000; net += 7) {
      for (const taxCents of [undefined, Math.round((net * 19) / 100)]) {
        const parts = splitEntertainment({ categoryKey: "BEWIRTUNG_ABZ", netCents: net, taxCode: "VST19", taxCents });
        expect(parts.map((p) => p.categoryKey)).toEqual(["BEWIRTUNG_ABZ", "BEWIRTUNG_NICHT_ABZ"]);
        expect(parts[0].netCents + parts[1].netCents).toBe(net);
        const tax = taxCents ?? mulDivRoundHalfUp(net, 1900, 10000);
        expect((parts[0].taxCents ?? 0) + (parts[1].taxCents ?? 0)).toBe(tax);
        expect(parts[1].netCents).toBeGreaterThanOrEqual(0);
      }
    }
  });

  it("andere Kategorien und Schlüssel ohne Steuer bleiben unverändert", () => {
    const line = { categoryKey: "BUEROBEDARF", netCents: 1000, taxCode: "VST19", taxCents: 190 };
    expect(splitEntertainment(line)).toEqual([line]);
    expect(splitEntertainment({ categoryKey: "BEWIRTUNG_ABZ", netCents: 1000, taxCode: "NO_VST" })).toEqual([
      { categoryKey: "BEWIRTUNG_ABZ", netCents: 700, taxCode: "NO_VST" },
      { categoryKey: "BEWIRTUNG_NICHT_ABZ", netCents: 300, taxCode: "NO_VST" },
    ]);
  });
});

describe("entertainmentSplitHint", () => {
  it("Hinweis, wenn Bewirtung nicht 70/30 geteilt ist", () => {
    expect(entertainmentSplitHint([{ categoryKey: "BUEROBEDARF", netCents: 1000 }])).toBeNull();
    expect(entertainmentSplitHint([{ categoryKey: "BEWIRTUNG_ABZ", netCents: 10000 }])).toBe("ENTERTAINMENT_UNSPLIT");
    expect(entertainmentSplitHint(splitEntertainment({ categoryKey: "BEWIRTUNG_ABZ", netCents: 10001, taxCode: "VST19" }))).toBeNull();
    expect(
      entertainmentSplitHint([
        { categoryKey: "BEWIRTUNG_ABZ", netCents: 6000 },
        { categoryKey: "BEWIRTUNG_NICHT_ABZ", netCents: 4000 },
      ]),
    ).toBe("ENTERTAINMENT_UNSPLIT");
    for (let net = 1; net < 2000; net += 13) {
      expect(entertainmentSplitHint(splitEntertainment({ categoryKey: "BEWIRTUNG_ABZ", netCents: net, taxCode: "VST19" }))).toBeNull();
    }
  });
});

describe("Hilfen", () => {
  it("EU-USt-IdNr. eines anderen Mitgliedstaats", () => {
    expect(isForeignEuVatId("ATU12345678")).toBe(true);
    expect(isForeignEuVatId("el 123456789")).toBe(true);
    expect(isForeignEuVatId("XI123456789")).toBe(true);
    expect(isForeignEuVatId("DE123456789")).toBe(false);
    expect(isForeignEuVatId("CHE123456789")).toBe(false);
    expect(isForeignEuVatId(null)).toBe(false);
  });

  it("Schlüssel aus Satz und Kategorie", () => {
    expect(taxCodeForRate(1900, "S", null)).toBe("VST19");
    expect(taxCodeForRate(700, null, null)).toBe("VST7");
    expect(taxCodeForRate(0, "E", null)).toBe("VST0");
    expect(taxCodeForRate(0, "ae", "ATU1")).toBe("RC13B_EU");
    expect(taxCodeForRate(700, "K", null)).toBe("IGE7");
    expect(taxCodeForRate(0, "K", null)).toBe("IGE19");
  });

  it("ohne Steuerkategorie (ausgelesenes PDF): 0 % eines Lieferanten im Ausland -> § 13b, fremder Satz -> NO_VST", () => {
    expect(taxCodeForRate(0, null, "IE1234567X")).toBe("RC13B_EU");
    expect(taxCodeForRate(0, null, "CHE-123.456.789")).toBe("RC13B_OTHER");
    expect(taxCodeForRate(0, null, "EU123456789")).toBe("RC13B_OTHER");
    expect(taxCodeForRate(0, null, "DE123456789")).toBe("VST0");
    expect(taxCodeForRate(0, "E", "IE1234567X")).toBe("VST0");
    expect(taxCodeForRate(1900, null, "IE1234567X")).toBe("VST19");
    expect(taxCodeForRate(2100, null, "NL123456789B01")).toBe("NO_VST");
    const nl = suggest({ extraction: { taxes: [{ rateBasisPoints: 2100, netCents: 10000, taxCents: 2100 }] }, doc: { grossCents: 12100, supplierVatId: "NL123456789B01" } });
    expect(nl).toEqual([{ categoryKey: "SONSTIGER_AUFWAND", netCents: 12100, taxCode: "NO_VST", source: "SUGGESTION" }]);
    bookable(nl, 12100);
    const none = suggest({ doc: { grossCents: 5000, supplierVatId: "IE1234567X" } });
    expect(none).toEqual([{ categoryKey: "SONSTIGER_AUFWAND", netCents: 5000, taxCode: "RC13B_EU", source: "SUGGESTION" }]);
    bookable(none, 5000);
  });

  it("Hinweis § 13b fehlt: E-Rechnung mit Kategorie AE, Kontierung ohne § 13b", () => {
    const ae = [{ rateBasisPoints: 0, netCents: 10000, taxCents: 0, category: "AE" }];
    expect(reverseChargeHint([{ taxCode: "VST0" }], ae)).toBe("REVERSE_CHARGE_MISSING");
    expect(reverseChargeHint([{ taxCode: "RC13B_OTHER" }], ae)).toBeNull();
    expect(reverseChargeHint([], ae)).toBeNull();
    expect(reverseChargeHint([{ taxCode: "VST0" }], [{ ...ae[0], category: "E" }])).toBeNull();
    expect(reverseChargeHint([{ taxCode: "VST0" }], null)).toBeNull();
  });
});

describe("rateSplitHint", () => {
  const taxes = [
    { rateBasisPoints: 1900, netCents: 10000, taxCents: 1900 },
    { rateBasisPoints: 700, netCents: 5000, taxCents: 350 },
  ];
  it("gleiche Aufteilung (auch auf mehrere Zeilen verteilt) -> kein Hinweis", () => {
    const lines = [
      { netCents: 6000, taxCode: "VST19", taxCents: 1140 },
      { netCents: 4000, taxCode: "VST_NICHT_ABZ", taxCents: 761 },
      { netCents: 5000, taxCode: "VST7", taxCents: 350 },
    ];
    expect(rateSplitHint(lines, taxes)).toBeNull();
  });
  it("anderer Satz, fehlender Satz, Netto verschoben oder Steuer über der Toleranz -> Hinweis", () => {
    expect(rateSplitHint([{ netCents: 15000, taxCode: "VST19", taxCents: 2250 }], taxes)).toBe("RATE_SPLIT_DIFFERS");
    expect(rateSplitHint([{ netCents: 10000, taxCode: "VST19", taxCents: 1900 }], taxes)).toBe("RATE_SPLIT_DIFFERS");
    expect(rateSplitHint([{ netCents: 10001, taxCode: "VST19", taxCents: 1900 }, { netCents: 4999, taxCode: "VST7", taxCents: 350 }], taxes)).toBe("RATE_SPLIT_DIFFERS");
    expect(rateSplitHint([{ netCents: 10000, taxCode: "VST19", taxCents: 1903 }, { netCents: 5000, taxCode: "VST7", taxCents: 350 }], taxes)).toBe("RATE_SPLIT_DIFFERS");
    expect(rateSplitHint([{ netCents: 10000, taxCode: "VST19", taxCents: 1902 }, { netCents: 5000, taxCode: "VST7", taxCents: 350 }], taxes)).toBeNull();
  });
  it("§ 13b/ig. Erwerb zählen als 0 %, EUSt bleibt außen vor; ohne Aufteilung oder Kontierung kein Hinweis", () => {
    const zero = [{ rateBasisPoints: 0, netCents: 43400, taxCents: 0 }];
    expect(rateSplitHint([{ netCents: 43400, taxCode: "RC13B_EU", taxCents: 8246 }], zero)).toBeNull();
    expect(rateSplitHint([{ netCents: 43400, taxCode: "IGE19", taxCents: 8246 }, { netCents: 0, taxCode: "EUST", taxCents: 500 }], zero)).toBeNull();
    expect(rateSplitHint([{ netCents: 43400, taxCode: "VST19", taxCents: 8246 }], null)).toBeNull();
    expect(rateSplitHint([], zero)).toBeNull();
  });
});

describe("Gelerntes gegen Angaben des Belegs", () => {
  const software = { categoryKey: "SOFTWARE", taxCode: "VST19", netCents: 5000 };
  const zero = (category: string | null) => ({ taxes: [{ rateBasisPoints: 0, netCents: 10000, taxCents: 0, category }] });
  const EU = { grossCents: 10000, supplierVatId: "ATU12345678" };
  const run = (over: Partial<SuggestAllocationsInput>) => suggestWithSource({ doc: { grossCents: null, supplierVatId: null }, extraction: null, supplierHistory: null, categories, ...over });

  it("Steuerkategorie AE/K und 0 % aus dem Ausland schlagen den Schlüssel der Historie, die Kategorie bleibt", () => {
    const history = [{ ...software, taxCode: "VST0" }];
    for (const [category, taxCode] of [["AE", "RC13B_EU"], ["K", "IGE19"], [null, "RC13B_EU"]] as const) {
      const r = run({ doc: EU, extraction: zero(category), supplierHistory: history });
      expect(r.lines, String(category)).toEqual([{ categoryKey: "SOFTWARE", netCents: 10000, taxCode, source: "SUGGESTION" }]);
      expect(r.learned).toBe(history[0]);
    }
    expect(run({ doc: { grossCents: 10000, supplierVatId: "CHE123456789" }, extraction: zero(null), supplierHistory: history }).lines[0]!.taxCode).toBe("RC13B_OTHER");
  });

  it("0 % aus der EU ohne Steuerkategorie: eindeutiger ig. Erwerb der Historie geht vor § 13b, nie gegen AE oder im Drittland", () => {
    const history = [{ ...software, taxCode: "IGE7", text: "Ware" }];
    const codes = (over: Partial<SuggestAllocationsInput>) => run({ doc: EU, extraction: zero(null), supplierHistory: history, onlyAcquisitions: true, ...over }).lines.map((l) => l.taxCode);
    expect(codes({})).toEqual(["IGE7"]);
    expect(codes({ onlyAcquisitions: false })).toEqual(["RC13B_EU"]);
    expect(codes({ extraction: zero("AE") })).toEqual(["RC13B_EU"]);
    expect(codes({ categoryOnly: true })).toEqual(["RC13B_EU"]);
    expect(codes({ doc: { ...EU, supplierVatId: "CHE123456789" } })).toEqual(["RC13B_OTHER"]);
    expect(codes({ supplierHistory: [software] })).toEqual(["RC13B_EU"]);
  });

  it("ausgewiesene Steuer schlägt eine Historie mit § 13b; deren Kategorie wird nicht mit Vorsteuer kombiniert", () => {
    const r = run({
      doc: { grossCents: 11900, supplierVatId: "ATU12345678" },
      extraction: { taxes: [{ rateBasisPoints: 1900, netCents: 10000, taxCents: 1900 }] },
      supplierHistory: [{ categoryKey: "FREMDLEISTUNG_13B_EU", taxCode: "RC13B_EU", netCents: 5000 }],
    });
    expect(r).toEqual({ lines: [{ categoryKey: "SONSTIGER_AUFWAND", netCents: 10000, taxCode: "VST19", taxCents: 1900, source: "SUGGESTION" }], learned: null });
  });

  it("nur gleicher Name: Kategorie ja, Steuerschlüssel und Text nie", () => {
    const history = [{ ...software, text: "Lizenz" }, { categoryKey: "FACHLITERATUR", taxCode: "VST7", netCents: 900 }];
    const one = (rateBasisPoints: number, taxCents: number) => run({ categoryOnly: true, extraction: { taxes: [{ rateBasisPoints, netCents: 10000, taxCents }] }, supplierHistory: history }).lines;
    expect(one(1900, 1900)).toEqual([{ categoryKey: "SOFTWARE", netCents: 10000, taxCode: "VST19", taxCents: 1900, source: "SUGGESTION" }]);
    expect(run({ categoryOnly: true, doc: { grossCents: 11900, supplierVatId: null }, supplierHistory: [{ ...software, taxCode: "VST7" }] }).lines[0]).toMatchObject({ categoryKey: "SOFTWARE", taxCode: "VST19" });
  });

  it("Text der Historie nur zusammen mit ihrem Schlüssel", () => {
    const history = [{ ...software, text: "Lizenz" }];
    expect(run({ doc: { grossCents: 11900, supplierVatId: null }, supplierHistory: history }).lines[0]).toMatchObject({ text: "Lizenz", taxCode: "VST19" });
    expect(run({ doc: EU, extraction: zero("AE"), supplierHistory: history }).lines[0]).not.toHaveProperty("text");
  });

  it("feste Vorgabe: Kategorie für jeden Satz, Schlüssel nur beim passenden Satz, nie gegen AE", () => {
    const pinned = { categoryKey: "BUEROBEDARF", taxCode: "VST19" };
    const r = run({ pinned, supplierHistory: [software], extraction: { taxes: [{ rateBasisPoints: 1900, netCents: 10000, taxCents: 1900 }, { rateBasisPoints: 700, netCents: 2000, taxCents: 140 }] } });
    expect(r.lines.map((l) => [l.categoryKey, l.taxCode])).toEqual([["BUEROBEDARF", "VST19"], ["BUEROBEDARF", "VST7"]]);
    expect(r.learned).toBe("PINNED");
    expect(run({ pinned: { categoryKey: "BUEROBEDARF", taxCode: "VST0" }, doc: EU, extraction: zero("AE") }).lines[0]).toMatchObject({ categoryKey: "BUEROBEDARF", taxCode: "RC13B_EU" });
    // Bewusste Vorgabe gegen die bloße Vermutung „0 % aus dem Ausland“.
    expect(run({ pinned: { categoryKey: "BUEROBEDARF", taxCode: "NO_VST" }, doc: EU, extraction: zero(null) }).lines[0]).toMatchObject({ taxCode: "NO_VST" });
  });

  it("archivierte Vorgabe entfällt, Kleinunternehmer ohne Vorsteuer auch bei Vorgabe", () => {
    const pinned = { categoryKey: "SOFTWARE", taxCode: "VST19" };
    const archived = categories.map((c) => (c.key === "SOFTWARE" ? { ...c, archived: true } : c));
    expect(run({ pinned, categories: archived, doc: { grossCents: 11900, supplierVatId: null } })).toMatchObject({ learned: null, lines: [{ categoryKey: "SONSTIGER_AUFWAND" }] });
    expect(run({ pinned, smallBusiness: true, doc: { grossCents: 11900, supplierVatId: null } }).lines[0]!.taxCode).toBe("VST_NICHT_ABZ");
  });
});
