import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { FEATURES, NOT_INCLUDED, findFeatures, findNotIncluded } from "@/lib/features";
import { findPages } from "@/lib/nav";

const APP = path.resolve(__dirname, "../../src/app");

/** Die Funktionsliste von Lexware Office (Stand 01.01.2027): jedes Wort muss zu einer Funktion, einer Seite oder einem ehrlichen Nein fuehren. */
const LEXWARE = [
  "Abschlagsrechnung", "Abschreibung", "Amazon-Verkäufe", "Anlagenverwaltung", "Angebot", "Public API", "Mobile App", "Auftragsbestätigung", "Drittländer", "Automatisierte Buchhaltung", "Belege erfassen", "Berechtigungen",
  "Buchungsübersicht", "BWA", "Dashboard", "Daten exportieren", "importieren", "DATEV", "Personalakte", "Digitaler Rechnungseingang", "eBay", "Englische Belege", "EÜR", "E-Rechnung", "Steuerberater", "GuV", "Geschäftskonto",
  "Innergemeinschaftliche Lieferungen", "Jahresabschluss", "Kassenbuch", "Kontakte", "Kredit", "Kundencenter", "Kundenmanager", "Layout Designer", "Lieferschein", "Liquidität", "Lohnabrechnung", "Mahnung", "MCP", "Minijobber",
  "Multibanking", "Offene-Posten-Liste", "Online-Shop", "PayPal-Integration", "Produktverwaltung", "Rechnungen", "Reisekosten", "Serienrechnungen", "Shopify", "Shopware", "Stornorechnung", "Umsatzsteuer-Voranmeldung", "WooCommerce",
  "XRechnung", "Zahlungslink", "Zeiterfassung", "Zusammenfassende Meldung",
];

describe("Alle Funktionen", () => {
  it("jedes Ziel ist eine vorhandene Seite, jeder Name kommt einmal vor", () => {
    for (const f of FEATURES) expect(fs.existsSync(path.join(APP, f.href.split("?")[0], "page.tsx")), f.href).toBe(true);
    expect(new Set(FEATURES.map((f) => f.label)).size).toBe(FEATURES.length);
  });
  it.each(LEXWARE)("%s ist auffindbar", (word) => {
    expect(findFeatures(word).length + findPages(word).length + findNotIncluded(word).length).toBeGreaterThan(0);
  });
  it("findet über Alltagswörter und ordnet Wortanfänge nach vorn", () => {
    expect(findFeatures("storno")[0]?.label).toBe("Stornorechnung");
    expect(findFeatures("op-liste").map((f) => f.label)).toContain("Offene-Posten-Liste");
    expect(findFeatures("")).toHaveLength(FEATURES.length);
    expect(findFeatures("quatschwort")).toEqual([]);
  });
  it("sagt ehrlich, was fehlt", () => {
    expect(findNotIncluded("Gehalt").map((n) => n.label)).toEqual(["Lohnabrechnung"]);
    expect(NOT_INCLUDED.length).toBeGreaterThan(0);
  });
});
