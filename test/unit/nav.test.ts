// test/unit/nav.test.ts
import { describe, it, expect } from "vitest";
import { MOBILE_NAV, NAV_GROUPS, SETTINGS_GROUPS, SETTINGS_ITEMS, activeGroupKey, findPages, itemMatches } from "@/lib/nav";

const ITEMS = NAV_GROUPS.flatMap((g) => g.items);

describe("nav — aktive Gruppe/Item aus Pfad", () => {
  it("Übersicht nur bei exakt '/'", () => {
    expect(activeGroupKey("/", "")).toBe("home");
    expect(activeGroupKey("/rechnungen", "")).not.toBe("home");
  });
  it("Rechnungen-Detail gehört zu Rechnungen", () => {
    expect(activeGroupKey("/rechnungen/abc123", "")).toBe("rechnungen");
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
  it("Einstellungen-Unterseiten gehören zu Einstellungen", () => {
    expect(activeGroupKey("/einstellungen/briefpapier", "")).toBe("einstellungen");
    expect(activeGroupKey("/kunden/xyz", "")).toBe("kunden");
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
    expect(activeGroupKey("/eingang/abc", "")).toBe("belege");
  });
  it("Einstellungsreiter auslesen steht in SETTINGS_ITEMS und in genau einer Gruppe (System)", () => {
    const item = SETTINGS_ITEMS.find((i) => i.key === "auslesen");
    expect(item?.href).toBe("/einstellungen/auslesen");
    const groups = SETTINGS_GROUPS.filter((g) => g.keys.includes("auslesen"));
    expect(groups.map((g) => g.label)).toEqual(["System"]);
  });
});

describe("nav — einfaches Menü", () => {
  it("elf Bereiche in Alltagswörtern; jeder führt auf seinen ersten Eintrag", () => {
    expect(NAV_GROUPS.map((g) => g.label)).toEqual(["Start", "Rechnungen", "Angebote & Aufträge", "Belege", "Bank", "Kunden", "Projekte", "Produkte", "Steuern", "Auswertungen", "Einstellungen"]);
    for (const g of NAV_GROUPS) expect(g.items[0]?.href, g.key).toBe(g.href);
  });
  it("Zähler an Fehlende Belege und Buchungen klären", () => {
    expect(ITEMS.filter((i) => i.badge).map((i) => [i.href, i.badge])).toEqual([
      ["/benachrichtigungen", "notifications"],
      ["/buchhaltung/belege-fehlen", "receipts"],
      ["/buchhaltung/klaeren", "clarify"],
    ]);
  });
  it("Unterseiten markieren genau einen Eintrag und ihre Gruppe", () => {
    const expected: Array<[string, string, string]> = [
      ["/buchhaltung/uebersicht", "auswertungen", "/buchhaltung/uebersicht"],
      ["/buchhaltung/umsatzsteuer", "steuern", "/buchhaltung/umsatzsteuer"],
      ["/buchhaltung/kasse/abc123", "bank", "/buchhaltung/kasse"],
      ["/buchhaltung/regelmaessig/neu", "belege", "/buchhaltung/regelmaessig"],
      ["/buchhaltung/fahrten", "belege", "/buchhaltung/fahrten"],
      ["/zeiten", "projekte", "/zeiten"],
      ["/projekte/abc", "projekte", "/projekte"],
      ["/buchhaltung/belege-fehlen", "belege", "/buchhaltung/belege-fehlen"],
      ["/bankabgleich", "bank", "/bankabgleich"],
      ["/buchhaltung/journal", "auswertungen", "/buchhaltung/journal"],
      ["/buchhaltung/klaeren", "auswertungen", "/buchhaltung/klaeren"],
      ["/buchhaltung/perioden", "auswertungen", "/buchhaltung/perioden"],
      ["/buchhaltung/handbuchung", "auswertungen", "/buchhaltung/handbuchung"],
      ["/buchhaltung/anlagen/afa", "steuern", "/buchhaltung/anlagen"],
      ["/buchhaltung/wertabgabe", "steuern", "/buchhaltung/wertabgabe"],
      ["/buchhaltung/auswertungen/euer", "steuern", "/buchhaltung/auswertungen/euer"],
      ["/buchhaltung/auswertungen/umsatzsteuer", "auswertungen", "/buchhaltung/auswertungen/umsatzsteuer"],
      ["/buchhaltung/auswertungen", "auswertungen", "/buchhaltung/auswertungen"],
      ["/buchhaltung/auswertungen/bwa", "auswertungen", "/buchhaltung/auswertungen/bwa"],
      ["/buchhaltung/auswertungen/kontenblatt", "auswertungen", "/buchhaltung/auswertungen/kontenblatt"],
      ["/lieferscheine/abc", "auftraege", "/lieferscheine"],
    ];
    for (const [path, group, href] of expected) {
      expect(activeGroupKey(path, ""), path).toBe(group);
      expect(ITEMS.filter((i) => itemMatches(i, path, "")).map((i) => i.href), path).toEqual([href]);
    }
  });
  it("untere Leiste: vier Ziele aus dem Menü mit demselben Namen", () => {
    expect(MOBILE_NAV.map((i) => i.label)).toEqual(["Start", "Belege", "Bank", "Rechnungen"]);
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
      ["EÜR", "/buchhaltung/auswertungen/euer"],
      ["euer", "/buchhaltung/auswertungen/euer"],
      ["Umsätze", "/bankabgleich"],
      ["Journal", "/buchhaltung/journal"],
      ["BWA", "/buchhaltung/auswertungen/bwa"],
      ["GuV", "/buchhaltung/auswertungen/guv"],
      ["OP-Liste", "/buchhaltung/offene-posten"],
      ["Kontenblatt", "/buchhaltung/auswertungen/kontenblatt"],
      ["Buchungsübersicht", "/buchhaltung/auswertungen"],
      ["Berichte", "/buchhaltung/auswertungen"],
      ["Briefpapier", "/einstellungen/briefpapier"],
      ["Gutschriften", "/rechnungen?type=CREDIT_NOTE"],
    ] as const) {
      expect(first(q), q).toBe(href);
    }
    expect(findPages("Mahnwesen").map((p) => p.href)).toContain("/einstellungen/mahnwesen");
  });
  it("jeder Menüeintrag und jeder Einstellungsreiter ist über seinen Namen auffindbar", () => {
    for (const i of [...ITEMS.filter((x) => !x.onlyRole), ...SETTINGS_ITEMS]) expect(findPages(i.label, 20).map((p) => p.href), i.label).toContain(i.href);
  });
  it("leer, ohne Treffer, begrenzt", () => {
    expect(findPages("  ")).toEqual([]);
    expect(findPages("xyzqq")).toEqual([]);
    expect(findPages("e", 3)).toHaveLength(3);
  });
});
