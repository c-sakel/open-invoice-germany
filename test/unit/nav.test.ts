// test/unit/nav.test.ts
import { describe, it, expect } from "vitest";
import { MOBILE_NAV, NAV_GROUPS, SETTINGS_GROUPS, SETTINGS_ITEMS, activeGroupKey, findPages, itemMatches } from "@/lib/nav";

const ITEMS = NAV_GROUPS.flatMap((g) => g.items);

describe("nav — aktive Gruppe/Item aus Pfad", () => {
  it("Übersicht nur bei exakt '/'", () => {
    expect(activeGroupKey("/", "")).toBe("home");
    expect(activeGroupKey("/rechnungen", "")).not.toBe("home");
  });
  it("Rechnungen-Detail gehört zu Verkauf", () => {
    expect(activeGroupKey("/rechnungen/abc123", "")).toBe("verkauf");
  });
  it("Gutschriften-Item matcht nur mit type=CREDIT_NOTE, Rechnungen-Item nur ohne", () => {
    const rechnungen = ITEMS.find((i) => i.label === "Rechnungen")!;
    const gutschriften = ITEMS.find((i) => i.label === "Gutschriften")!;
    expect(itemMatches(gutschriften, "/rechnungen", "?type=CREDIT_NOTE")).toBe(true);
    expect(itemMatches(rechnungen, "/rechnungen", "?type=CREDIT_NOTE")).toBe(false);
    expect(itemMatches(rechnungen, "/rechnungen", "")).toBe(true);
    expect(itemMatches(rechnungen, "/rechnungen/neu", "")).toBe(true);
  });
  it("Dokumente-Items unterscheiden nach kind", () => {
    const angebote = ITEMS.find((i) => i.label === "Angebote")!;
    const ab = ITEMS.find((i) => i.label === "Auftragsbestätigungen")!;
    expect(itemMatches(angebote, "/dokumente", "?kind=ANGEBOT")).toBe(true);
    expect(itemMatches(ab, "/dokumente", "?kind=ANGEBOT")).toBe(false);
    expect(itemMatches(angebote, "/dokumente", "")).toBe(true); // ohne kind: Angebote als Default aktiv
  });
  it("Einstellungen-Unterseiten gehören zu verwaltung", () => {
    expect(activeGroupKey("/einstellungen/briefpapier", "")).toBe("verwaltung");
    expect(activeGroupKey("/kunden/xyz", "")).toBe("verkauf");
  });
  it("jede Gruppe hat eindeutige hrefs", () => {
    const hrefs = NAV_GROUPS.flatMap((g) => g.items.map((i) => i.href));
    expect(new Set(hrefs).size).toBe(hrefs.length);
  });
  it("SETTINGS_ITEMS[0] (Stammdaten) ist exact — matcht nicht auf Unterseiten", () => {
    expect(itemMatches(SETTINGS_ITEMS[0], "/einstellungen", "")).toBe(true);
    expect(itemMatches(SETTINGS_ITEMS[0], "/einstellungen/briefpapier", "")).toBe(false);
  });
  it("SETTINGS_ITEMS enthält kein /einstellungen/druckoptionen mehr (Phase 11b, Task 7: Reiter der Briefpapier-Seite, Route leitet um) und keine Duplikate/leeren Keys", () => {
    expect(SETTINGS_ITEMS.some((i) => i.href === "/einstellungen/druckoptionen")).toBe(false);
    const keys = SETTINGS_ITEMS.map((i) => i.key);
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys.every((k) => k.length > 0)).toBe(true);
  });
  it("Hint einer Detailseite ueberstimmt Pfad/Query (11a-M12: /dokumente/<id> als AB)", () => {
    const ab = ITEMS.find((i) => i.label === "Auftragsbestätigungen")!;
    const angebote = ITEMS.find((i) => i.label === "Angebote")!;
    expect(itemMatches(ab, "/dokumente", "?kind=AUFTRAGSBESTAETIGUNG")).toBe(true);
    expect(itemMatches(angebote, "/dokumente", "?kind=AUFTRAGSBESTAETIGUNG")).toBe(false);
  });
});

describe("SETTINGS_GROUPS", () => {
  it("enthält jeden Einstellungsschlüssel (auch Prüfung) genau einmal", () => {
    const grouped = SETTINGS_GROUPS.flatMap((g) => g.keys);
    expect([...grouped].sort()).toEqual(SETTINGS_ITEMS.map((i) => i.key).sort());
    expect(grouped).toContain("pruefung");
    expect(grouped).toContain("datev");
  });
  it("Reiter DATEV steht direkt nach Prüfung", () => {
    const keys = SETTINGS_ITEMS.map((i) => i.key);
    expect(keys.indexOf("datev")).toBe(keys.indexOf("pruefung") + 1);
    expect(SETTINGS_ITEMS.find((i) => i.key === "datev")?.href).toBe("/einstellungen/datev");
  });
});

describe("nav — Belege und Einstellungsreiter Auslesen", () => {
  it("Belege zeigt auf /eingang, ein Eintrag „Eingang“ gibt es nicht mehr", () => {
    const items = NAV_GROUPS.flatMap((g) => g.items);
    const belege = items.find((i) => i.label === "Belege");
    expect(belege?.href).toBe("/eingang");
    expect(items.some((i) => i.label === "Eingang")).toBe(false);
    expect(activeGroupKey("/eingang/abc", "")).toBe("buchhaltung");
  });
  it("Einstellungsreiter auslesen steht in SETTINGS_ITEMS und in genau einer Gruppe (System)", () => {
    const item = SETTINGS_ITEMS.find((i) => i.key === "auslesen");
    expect(item?.href).toBe("/einstellungen/auslesen");
    const groups = SETTINGS_GROUPS.filter((g) => g.keys.includes("auslesen"));
    expect(groups.map((g) => g.label)).toEqual(["System"]);
  });
});

describe("nav — einfaches Menü", () => {
  it("Alltägliches offen in Alltagswörtern, Fachliches unter „Mehr für Fortgeschrittene“ eingeklappt", () => {
    expect(NAV_GROUPS.map((g) => [g.label, g.defaultCollapsed === true])).toEqual([
      ["Start", false],
      ["Verkauf", false],
      ["Buchhaltung", false],
      ["Weitere Dokumente", true],
      ["Mehr für Fortgeschrittene", true],
      ["Verwaltung", false],
    ]);
    const of = (key: string) => NAV_GROUPS.find((g) => g.key === key)?.items.map((i) => [i.href, i.label]);
    expect(of("buchhaltung")).toEqual([
      ["/eingang", "Belege"],
      ["/bankabgleich", "Zahlungen"],
      ["/buchhaltung/belege-fehlen", "Fehlende Belege"],
      ["/buchhaltung/ueberweisungen", "Lieferanten bezahlen"],
      ["/buchhaltung/regelmaessig", "Regelmäßige Ausgaben"],
      ["/buchhaltung/geldvorschau", "Geldvorschau"],
      ["/buchhaltung/kasse", "Kasse"],
      ["/buchhaltung/fahrten", "Fahrten & Reisen"],
      ["/buchhaltung/umsatzsteuer", "Umsatzsteuer"],
      ["/buchhaltung/uebersicht", "Finanzübersicht"],
      ["/buchhaltung/offene-posten", "Offene Posten"],
      ["/buchhaltung/umsaetze", "Umsätze und Ausgaben"],
      ["/buchhaltung/planung", "Planung"],
    ]);
    expect(of("fortgeschritten")?.map(([href]) => href)).toEqual([
      "/buchhaltung/klaeren",
      "/buchhaltung/auswertungen",
      "/buchhaltung/perioden",
      "/buchhaltung/datev",
      "/buchhaltung/journal",
      "/buchhaltung/handbuchung",
      "/buchhaltung/anlagen",
      "/buchhaltung/wertabgabe",
    ]);
  });
  it("Zähler an Fehlende Belege und Buchungen klären", () => {
    expect(ITEMS.filter((i) => i.badge).map((i) => [i.href, i.badge])).toEqual([
      ["/buchhaltung/belege-fehlen", "receipts"],
      ["/buchhaltung/klaeren", "clarify"],
      ["/benachrichtigungen", "notifications"],
    ]);
  });
  it("Unterseiten markieren genau einen Eintrag und ihre Gruppe", () => {
    const expected: Array<[string, string, string]> = [
      ["/buchhaltung/uebersicht", "buchhaltung", "/buchhaltung/uebersicht"],
      ["/buchhaltung/umsatzsteuer", "buchhaltung", "/buchhaltung/umsatzsteuer"],
      ["/buchhaltung/kasse/abc123", "buchhaltung", "/buchhaltung/kasse"],
      ["/buchhaltung/regelmaessig/neu", "buchhaltung", "/buchhaltung/regelmaessig"],
      ["/buchhaltung/fahrten", "buchhaltung", "/buchhaltung/fahrten"],
      ["/zeiten", "verkauf", "/zeiten"],
      ["/buchhaltung/belege-fehlen", "buchhaltung", "/buchhaltung/belege-fehlen"],
      ["/bankabgleich", "buchhaltung", "/bankabgleich"],
      ["/buchhaltung/journal", "fortgeschritten", "/buchhaltung/journal"],
      ["/buchhaltung/klaeren", "fortgeschritten", "/buchhaltung/klaeren"],
      ["/buchhaltung/perioden", "fortgeschritten", "/buchhaltung/perioden"],
      ["/buchhaltung/handbuchung", "fortgeschritten", "/buchhaltung/handbuchung"],
      ["/buchhaltung/anlagen/afa", "fortgeschritten", "/buchhaltung/anlagen"],
      ["/buchhaltung/wertabgabe", "fortgeschritten", "/buchhaltung/wertabgabe"],
      ["/buchhaltung/auswertungen/euer", "fortgeschritten", "/buchhaltung/auswertungen"],
      ["/buchhaltung/auswertungen/umsatzsteuer", "fortgeschritten", "/buchhaltung/auswertungen"],
      ["/lieferscheine/abc", "dokumente", "/lieferscheine"],
    ];
    for (const [path, group, href] of expected) {
      expect(activeGroupKey(path, ""), path).toBe(group);
      expect(ITEMS.filter((i) => itemMatches(i, path, "")).map((i) => i.href), path).toEqual([href]);
    }
  });
  it("untere Leiste: vier Ziele aus dem Menü mit demselben Namen", () => {
    expect(MOBILE_NAV.map((i) => i.label)).toEqual(["Start", "Belege", "Zahlungen", "Rechnungen"]);
    for (const m of MOBILE_NAV.slice(1)) expect(ITEMS.find((i) => i.href === m.href)?.label).toBe(m.label);
  });
});

describe("nav — Einstellungsreiter der Buchhaltung", () => {
  it("buchhaltung, geldkonten und bankregeln: genau eine Gruppe, Pfad unter den Buchhaltungseinstellungen", () => {
    for (const [key, href] of [
      ["buchhaltung", "/einstellungen/buchhaltung"],
      ["geldkonten", "/einstellungen/buchhaltung/geldkonten"],
      ["bankregeln", "/einstellungen/buchhaltung/bankregeln"],
    ] as const) {
      expect(SETTINGS_ITEMS.find((i) => i.key === key)?.href).toBe(href);
      expect(SETTINGS_GROUPS.filter((g) => g.keys.includes(key))).toHaveLength(1);
    }
    const keys = SETTINGS_ITEMS.map((i) => i.key);
    expect(keys.indexOf("geldkonten")).toBe(keys.indexOf("buchhaltung") + 1);
    expect(keys.indexOf("bankregeln")).toBe(keys.indexOf("buchhaltung") + 2);
  });
});

describe("findPages", () => {
  const first = (q: string) => findPages(q)[0]?.href;
  it("findet Seiten auch unter früheren und fachlichen Namen", () => {
    for (const [q, href] of [
      ["Übersicht Dashboard", "/"],
      ["Bankabgleich", "/bankabgleich"],
      ["Mahnwesen", "/mahnwesen"],
      ["Belege fehlen", "/buchhaltung/belege-fehlen"],
      ["Wiederkehrend", "/abos"],
      ["ustva", "/buchhaltung/umsatzsteuer"],
      ["SEPA", "/buchhaltung/ueberweisungen"],
      ["Liquidität", "/buchhaltung/geldvorschau"],
      ["EÜR", "/buchhaltung/auswertungen"],
      ["euer", "/buchhaltung/auswertungen"],
      ["Umsaetze", "/bankabgleich"],
      ["Journal", "/buchhaltung/journal"],
      ["Briefpapier", "/einstellungen/briefpapier"],
      ["Gutschriften", "/rechnungen?type=CREDIT_NOTE"],
    ] as const) {
      expect(first(q), q).toBe(href);
    }
    expect(findPages("Mahnwesen").map((p) => p.href)).toContain("/einstellungen/mahnwesen");
  });
  it("jeder Menüeintrag und jeder Einstellungsreiter ist über seinen Namen auffindbar", () => {
    for (const i of [...ITEMS, ...SETTINGS_ITEMS]) expect(findPages(i.label, 20).map((p) => p.href), i.label).toContain(i.href);
  });
  it("leer, ohne Treffer, begrenzt", () => {
    expect(findPages("  ")).toEqual([]);
    expect(findPages("xyzqq")).toEqual([]);
    expect(findPages("e", 3)).toHaveLength(3);
  });
});
