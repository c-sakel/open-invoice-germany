// test/unit/nav.test.ts
import { describe, it, expect } from "vitest";
import { NAV_GROUPS, SETTINGS_GROUPS, SETTINGS_ITEMS, activeGroupKey, itemMatches } from "@/lib/nav";

describe("nav — aktive Gruppe/Item aus Pfad", () => {
  it("Übersicht nur bei exakt '/'", () => {
    expect(activeGroupKey("/", "")).toBe("home");
    expect(activeGroupKey("/rechnungen", "")).not.toBe("home");
  });
  it("Rechnungen-Detail gehört zu Verkauf", () => {
    expect(activeGroupKey("/rechnungen/abc123", "")).toBe("verkauf");
  });
  it("Gutschriften-Item matcht nur mit type=CREDIT_NOTE, Rechnungen-Item nur ohne", () => {
    const verkauf = NAV_GROUPS.find((g) => g.key === "verkauf")!;
    const rechnungen = verkauf.items.find((i) => i.label === "Rechnungen")!;
    const gutschriften = verkauf.items.find((i) => i.label === "Gutschriften")!;
    expect(itemMatches(gutschriften, "/rechnungen", "?type=CREDIT_NOTE")).toBe(true);
    expect(itemMatches(rechnungen, "/rechnungen", "?type=CREDIT_NOTE")).toBe(false);
    expect(itemMatches(rechnungen, "/rechnungen", "")).toBe(true);
    expect(itemMatches(rechnungen, "/rechnungen/neu", "")).toBe(true);
  });
  it("Dokumente-Items unterscheiden nach kind", () => {
    const verkauf = NAV_GROUPS.find((g) => g.key === "verkauf")!;
    const angebote = verkauf.items.find((i) => i.label === "Angebote")!;
    const ab = verkauf.items.find((i) => i.label === "Auftragsbestätigungen")!;
    expect(itemMatches(angebote, "/dokumente", "?kind=ANGEBOT")).toBe(true);
    expect(itemMatches(ab, "/dokumente", "?kind=ANGEBOT")).toBe(false);
    expect(itemMatches(angebote, "/dokumente", "")).toBe(true); // ohne kind: Angebote als Default aktiv
  });
  it("Einstellungen-Unterseiten gehören zu verwaltung", () => {
    expect(activeGroupKey("/einstellungen/briefpapier", "")).toBe("verwaltung");
    expect(activeGroupKey("/kunden/xyz", "")).toBe("verwaltung");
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
    const verkauf = NAV_GROUPS.find((g) => g.key === "verkauf")!;
    const ab = verkauf.items.find((i) => i.label === "Auftragsbestätigungen")!;
    const angebote = verkauf.items.find((i) => i.label === "Angebote")!;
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
    expect(activeGroupKey("/eingang/abc", "")).toBe("verkauf");
  });
  it("Einstellungsreiter auslesen steht in SETTINGS_ITEMS und in genau einer Gruppe (System)", () => {
    const item = SETTINGS_ITEMS.find((i) => i.key === "auslesen");
    expect(item?.href).toBe("/einstellungen/auslesen");
    const groups = SETTINGS_GROUPS.filter((g) => g.keys.includes("auslesen"));
    expect(groups.map((g) => g.label)).toEqual(["System"]);
  });
});


describe("nav — Buchhaltung (Phase 24b1)", () => {
  it("Bereich Buchhaltung beginnt mit der Finanzübersicht (ohne Einschalten nutzbar) und dem Journal", () => {
    const g = NAV_GROUPS.find((x) => x.label === "Buchhaltung");
    expect(g?.items.slice(0, 2).map((i) => i.href)).toEqual(["/buchhaltung/uebersicht", "/buchhaltung/journal"]);
    expect(activeGroupKey("/buchhaltung/uebersicht", "?year=2026")).toBe(g?.key);
    expect(activeGroupKey("/buchhaltung/journal", "?year=2026")).toBe(g?.key);
  });
  it("Einstellungsreiter buchhaltung vorhanden und genau einer Gruppe zugeordnet", () => {
    const item = SETTINGS_ITEMS.find((i) => i.key === "buchhaltung");
    expect(item?.href).toBe("/einstellungen/buchhaltung");
    expect(SETTINGS_GROUPS.filter((g) => g.keys.includes("buchhaltung"))).toHaveLength(1);
  });
});

describe("nav — Buchhaltung (Phase 24b2)", () => {
  it("Finanzübersicht, Journal, Buchungen klären (mit Zähler), Belege fehlen (mit Zähler), Kasse, Perioden, Handbuchung in dieser Reihenfolge", () => {
    const g = NAV_GROUPS.find((x) => x.label === "Buchhaltung");
    expect(g?.items.map((i) => [i.href, i.label])).toEqual([
      ["/buchhaltung/uebersicht", "Finanzübersicht"],
      ["/buchhaltung/journal", "Journal"],
      ["/buchhaltung/klaeren", "Buchungen klären"],
      ["/buchhaltung/belege-fehlen", "Belege fehlen"],
      ["/buchhaltung/kasse", "Kasse"],
      ["/buchhaltung/perioden", "Perioden"],
      ["/buchhaltung/datev", "DATEV-Stapel"],
      ["/buchhaltung/handbuchung", "Handbuchung"],
      ["/buchhaltung/anlagen", "Anlagen"],
      ["/buchhaltung/wertabgabe", "Wertabgabe"],
      ["/buchhaltung/auswertungen", "Auswertungen"],
    ]);
    expect(g?.items.find((i) => i.href === "/buchhaltung/klaeren")?.badge).toBe("clarify");
    for (const path of ["/buchhaltung/klaeren", "/buchhaltung/perioden", "/buchhaltung/handbuchung"]) {
      expect(activeGroupKey(path, "")).toBe(g?.key);
      const item = g?.items.find((i) => i.href === path);
      expect(item && itemMatches(item, path, "")).toBe(true);
    }
  });
});

describe("nav — Kasse, Geldkonten, Bankregeln (Phase 24c)", () => {
  it("Belege fehlen trägt den Zähler, Kasse und Unterseiten sind im Bereich Buchhaltung aktiv", () => {
    const g = NAV_GROUPS.find((x) => x.label === "Buchhaltung");
    expect(g?.items.find((i) => i.href === "/buchhaltung/belege-fehlen")?.badge).toBe("receipts");
    expect(g?.items.find((i) => i.href === "/buchhaltung/kasse")?.badge).toBeUndefined();
    for (const path of ["/buchhaltung/kasse", "/buchhaltung/kasse/abc123", "/buchhaltung/belege-fehlen"]) {
      expect(activeGroupKey(path, "")).toBe(g?.key);
    }
    const kasse = g?.items.find((i) => i.href === "/buchhaltung/kasse");
    expect(kasse && itemMatches(kasse, "/buchhaltung/kasse/abc123", "")).toBe(true);
  });
  it("Einstellungsreiter geldkonten und bankregeln: genau eine Gruppe, Pfad unter den Buchhaltungseinstellungen", () => {
    for (const [key, href] of [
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

describe("nav — Anlagen, Wertabgabe, Auswertungen (Phase 24d)", () => {
  it("Unterseiten sind im Bereich Buchhaltung aktiv und markieren den passenden Eintrag", () => {
    const g = NAV_GROUPS.find((x) => x.label === "Buchhaltung");
    const expected: Array<[string, string]> = [
      ["/buchhaltung/anlagen", "/buchhaltung/anlagen"],
      ["/buchhaltung/anlagen/abc123", "/buchhaltung/anlagen"],
      ["/buchhaltung/anlagen/afa", "/buchhaltung/anlagen"],
      ["/buchhaltung/wertabgabe", "/buchhaltung/wertabgabe"],
      ["/buchhaltung/auswertungen", "/buchhaltung/auswertungen"],
      ["/buchhaltung/auswertungen/euer", "/buchhaltung/auswertungen"],
    ];
    for (const [path, href] of expected) {
      expect(activeGroupKey(path, "")).toBe(g?.key);
      const matching = g?.items.filter((i) => itemMatches(i, path, "")).map((i) => i.href);
      expect(matching).toEqual([href]);
    }
  });
});
