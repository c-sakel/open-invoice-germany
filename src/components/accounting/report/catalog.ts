/**
 * Alle Auswertungen an einem Ort: drei Gruppen, ein Satz je Karte und die Namen, unter denen andere Programme und
 * Steuerbüros sie kennen. Rein; die Startseite der Auswertungen und ihre Suche lesen nur diese Tabelle.
 */
export interface CatalogCard {
  key: string;
  href: string;
  title: string;
  text: string;
  /** Andere Namen und Alltagswörter. */
  keywords: string;
  /** Nur mit eingeschalteter Buchhaltung. */
  needsAccounting: boolean;
}
export interface CatalogGroup {
  key: "geschaeft" | "finanzamt" | "steuerberatung";
  title: string;
  cards: readonly CatalogCard[];
}

const A = "/buchhaltung/auswertungen";

export const REPORT_CATALOG: readonly CatalogGroup[] = [
  {
    key: "geschaeft",
    title: "Wie läuft das Geschäft?",
    cards: [
      { key: "bwa", href: `${A}/bwa`, title: "BWA", text: "Was blieb im Monat übrig, und wofür ging das Geld weg?", keywords: "betriebswirtschaftliche auswertung kurzfristige erfolgsrechnung gewinn verlust ergebnis monat kosten rohertrag", needsAccounting: true },
      { key: "uebersicht", href: "/buchhaltung/uebersicht", title: "Finanzübersicht", text: "Einnahmen, Ausgaben und Umsatzsteuer je Monat.", keywords: "übersicht einnahmen ausgaben gewinn dashboard cockpit", needsAccounting: false },
      { key: "offene-posten", href: "/buchhaltung/offene-posten", title: "Offene Posten", text: "Wer schuldet dir noch Geld, und wem schuldest du etwas?", keywords: "op-liste op liste forderungen verbindlichkeiten außenstände debitoren kreditoren überfällig schulden", needsAccounting: false },
      { key: "umsaetze", href: "/buchhaltung/umsaetze", title: "Umsätze und Ausgaben", text: "Umsatz je Kunde und Artikel, Ausgaben je Lieferant und Kategorie.", keywords: "umsatzliste umsatz je kunde artikel produkt lieferant kategorie statistik rangliste buchungsübersicht", needsAccounting: false },
      { key: "kostenstellen", href: "/buchhaltung/kostenstellen", title: "Kostenstellen", text: "Ergebnis je Bereich oder Projekt.", keywords: "kost projekt bereich abteilung kostenstellenauswertung", needsAccounting: false },
      { key: "planung", href: "/buchhaltung/planung", title: "Planung", text: "Dein Jahresplan im Vergleich mit den echten Zahlen.", keywords: "plan ist budget soll vergleich jahresplan", needsAccounting: false },
      { key: "geldvorschau", href: "/buchhaltung/geldvorschau", title: "Geldvorschau", text: "Wie viel Geld ist in den nächsten Wochen auf dem Konto?", keywords: "liquidität cashflow kontostand vorschau", needsAccounting: false },
    ],
  },
  {
    key: "finanzamt",
    title: "Für das Finanzamt",
    cards: [
      { key: "umsatzsteuer", href: `${A}/umsatzsteuer`, title: "Umsatzsteuer-Voranmeldung", text: "Die Werte je Zeile und Kennzahl.", keywords: "ustva mehrwertsteuer voranmeldung elster zahllast vorsteuer kennzahlen", needsAccounting: true },
      { key: "euer", href: `${A}/euer`, title: "Gewinn (EÜR)", text: "Einnahmen minus Ausgaben, Zeile für Zeile wie im Formular.", keywords: "eür euer einnahmenüberschussrechnung einnahmen-überschuss-rechnung gewinnermittlung anlage", needsAccounting: true },
      { key: "zm", href: `${A}/zm`, title: "Zusammenfassende Meldung", text: "Lieferungen und Leistungen an Firmen in anderen EU-Ländern.", keywords: "zm eu innergemeinschaftlich ust-idnr bzst", needsAccounting: true },
      { key: "oss", href: "/buchhaltung/oss", title: "OSS-Meldung", text: "Umsatzsteuer für Privatkunden in anderen EU-Ländern.", keywords: "one-stop-shop eu privatkunden ausland bzst", needsAccounting: false },
      { key: "zehn-tage", href: `${A}/zehn-tage`, title: "10-Tage-Regel", text: "Zahlungen um Silvester dem richtigen Jahr zuordnen.", keywords: "zehn-tage-regel jahreswechsel abfluss zufluss regelmäßig wiederkehrend", needsAccounting: true },
    ],
  },
  {
    key: "steuerberatung",
    title: "Für die Steuerberatung",
    cards: [
      { key: "senden", href: `${A}/senden`, title: "An Steuerberatung senden", text: "Mehrere Auswertungen auf einmal per E-Mail schicken.", keywords: "steuerberater kanzlei e-mail schicken versand automatisch monatlich", needsAccounting: false },
      { key: "salden", href: `${A}/salden`, title: "Summen und Salden", text: "Alle Konten mit Anfangsstand, Soll, Haben und Saldo.", keywords: "susa saldenliste kontensalden bilanz", needsAccounting: true },
      { key: "kontenblatt", href: `${A}/kontenblatt`, title: "Kontenblatt", text: "Alle Buchungen eines Kontos mit laufendem Saldo.", keywords: "kontoauszug konto einzelkonto buchungen sachkonto kontennachweis", needsAccounting: true },
      { key: "guv", href: `${A}/guv`, title: "Gewinn- und Verlustrechnung", text: "Aufbau wie im Jahresabschluss, als Entwurf.", keywords: "guv g+v gewinn verlust jahresabschluss bilanz gmbh gesamtkostenverfahren", needsAccounting: true },
      { key: "journal", href: "/buchhaltung/journal", title: "Journal", text: "Alle Buchungen der Reihe nach.", keywords: "buchungsjournal buchungsübersicht buchungsliste grundbuch", needsAccounting: true },
      { key: "kurzauswertung", href: `${A}/kurzauswertung`, title: "Kurzauswertung", text: "Einnahmen und Ausgaben je Kategorie und Monat, nach Zahlung.", keywords: "kategorien monate jahresübersicht einnahmen ausgaben", needsAccounting: true },
      { key: "handbuchung", href: "/buchhaltung/handbuchung", title: "Handbuchung", text: "Etwas selbst buchen, zum Beispiel eine private Einlage.", keywords: "manuell buchen buchungssatz soll haben privat", needsAccounting: true },
      { key: "perioden", href: "/buchhaltung/perioden", title: "Perioden", text: "Fertige Monate abschließen, damit sich nichts mehr ändert.", keywords: "monatsabschluss festschreiben abschließen", needsAccounting: true },
      { key: "datev", href: "/buchhaltung/datev", title: "DATEV-Stapel", text: "Buchungen als Datei für das Programm der Kanzlei.", keywords: "export schnittstelle buchungsstapel", needsAccounting: true },
    ],
  },
];

const fold = (s: string): string => s.toLowerCase().replace(/ß/g, "ss").normalize("NFD").replace(/[\u0300-\u036f]/g, "");
const spell = (s: string): string => s.toLowerCase().replace(/ä/g, "ae").replace(/ö/g, "oe").replace(/ü/g, "ue").replace(/ß/g, "ss");

/** Karten zur Eingabe: jedes Wort muss in Titel, Satz oder anderen Namen vorkommen (Umlaute auch als ae, oe, ue). */
export function searchCatalog(query: string): CatalogGroup[] {
  const words = fold(query).split(/\s+/).filter(Boolean);
  return REPORT_CATALOG.map((g) => ({
    ...g,
    cards: g.cards.filter((c) => {
      const raw = `${c.title} ${c.text} ${c.keywords}`;
      const hay = `${fold(raw)} ${spell(raw)}`;
      return words.every((w) => hay.includes(w));
    }),
  })).filter((g) => g.cards.length > 0);
}
