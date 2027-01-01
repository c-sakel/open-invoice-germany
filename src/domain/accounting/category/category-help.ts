/**
 * Klartext zu den Systemkategorien fuer die Auswahl: Gruppe, kurze Erklaerung und Suchwoerter aus dem Alltag („Tanken“
 * findet Kfz-Betriebskosten). Nur Anzeige und Suche; Konto und Steuer stehen in `system-categories.ts`. Eigene
 * Kategorien haben keinen Eintrag und werden ueber ihren Namen gefunden.
 */
export interface CategoryHelp {
  group: CategoryGroup;
  help: string;
  keywords: string;
}

/** Reihenfolge der Gruppen in der Auswahl. */
export const CATEGORY_GROUPS = [
  "Büro und IT",
  "Waren und Leistungen",
  "Räume",
  "Fahrzeug",
  "Reisen und Bewirtung",
  "Werbung und Vertrieb",
  "Beratung, Versicherung, Beiträge",
  "Bank und Zinsen",
  "Einnahmen",
  "Privat",
  "Steuern",
  "Anschaffungen (Anlagevermögen)",
  "Eigene Konten",
  "Sonstiges",
] as const;
export type CategoryGroup = (typeof CATEGORY_GROUPS)[number];

const h = (group: CategoryGroup, help: string, keywords = ""): CategoryHelp => ({ group, help, keywords });

export const CATEGORY_HELP: Readonly<Record<string, CategoryHelp>> = {
  BUEROBEDARF: h("Büro und IT", "Papier, Stifte, Druckerpatronen, Kleinmaterial", "Toner Tinte Ordner Schreibwaren Drucker Büromaterial Kabel Notizbuch"),
  SOFTWARE: h("Büro und IT", "Programme, Abos und Lizenzen", "App Abo Cloud Microsoft Office Adobe KI Lizenz SaaS Programm"),
  SOFTWARE_WARTUNG: h("Büro und IT", "Wartung und Reparatur von Computern und Programmen", "Reparatur Support Wartungsvertrag Computer Server"),
  INTERNET: h("Büro und IT", "Internetanschluss, Domains, Webhosting", "DSL Glasfaser Router WLAN Domain Hosting Webseite Server"),
  TELEFON: h("Büro und IT", "Festnetz und Handy", "Handyvertrag Mobilfunk SIM Smartphone Telefonrechnung"),
  PORTO: h("Büro und IT", "Briefe, Pakete, Versand", "Post DHL Briefmarken Paket Versandkosten Hermes DPD UPS"),
  FACHLITERATUR: h("Büro und IT", "Fachbücher und Fachzeitschriften", "Buch Bücher Zeitschrift Zeitung E-Book Magazin"),
  FORTBILDUNG: h("Büro und IT", "Kurse, Seminare, Konferenzen", "Schulung Kurs Seminar Messe Workshop Lehrgang Weiterbildung"),
  GWG: h("Büro und IT", "Einzelnes Gerät bis 800 € netto, sofort abziehbar", "Laptop Monitor Handy Werkzeug Kamera Möbel Stuhl Tisch Gerät GWG Hardware"),
  WARENEINKAUF: h("Waren und Leistungen", "Ware zum Weiterverkauf, 19 %", "Einkauf Material Handelsware Großhandel Rohstoffe"),
  WARENEINKAUF_7: h("Waren und Leistungen", "Ware zum Weiterverkauf, 7 %", "Einkauf Lebensmittel Bücher Handelsware ermäßigt"),
  FREMDLEISTUNGEN: h("Waren und Leistungen", "Arbeiten, die andere für deine Aufträge erledigen", "Subunternehmer Freelancer Handwerker Dienstleister Agentur Freiberufler"),
  FREMDLEISTUNG_13B_EU: h("Waren und Leistungen", "Leistung einer Firma aus dem EU-Ausland ohne ausgewiesene Steuer", "EU Ausland Reverse Charge Irland Niederlande Luxemburg 13b"),
  FREMDLEISTUNG_13B: h("Waren und Leistungen", "Leistung aus einem Land außerhalb der EU oder Bauleistung, ohne ausgewiesene Steuer", "USA Schweiz Drittland Reverse Charge 13b Bauleistung"),
  MIETE: h("Räume", "Büro, Laden, Lager", "Büromiete Pacht Coworking Halle Lagerraum Nebenkosten"),
  STROM_GAS_WASSER: h("Räume", "Energie und Wasser für die Räume", "Stadtwerke Heizung Energie Nebenkosten Abschlag"),
  REINIGUNG: h("Räume", "Reinigung und Putzmittel", "Putzen Putzfrau Gebäudereinigung Reinigungsmittel"),
  KFZ_BETRIEB: h("Fahrzeug", "Tanken, Laden, Waschen, Parken", "Benzin Diesel Tankstelle Ladestrom Supercharger Ladesäule Autowäsche Parkgebühr Maut Öl"),
  KFZ_REPARATUR: h("Fahrzeug", "Werkstatt, Reifen, TÜV", "Inspektion Reifenwechsel Ersatzteile Hauptuntersuchung Autowerkstatt"),
  KFZ_VERSICHERUNG: h("Fahrzeug", "Haftpflicht und Kasko", "Autoversicherung Vollkasko Schutzbrief"),
  KFZ_STEUER: h("Fahrzeug", "Kraftfahrzeugsteuer vom Zoll", "Autosteuer Zoll Hauptzollamt"),
  KFZ_LEASING: h("Fahrzeug", "Leasingrate für ein Fahrzeug", "Autoleasing Leasingrate Auto Abo Mietwagen dauerhaft"),
  KFZ_PRIVATFAHRZEUG: h("Fahrzeug", "Mit dem Privatauto geschäftlich gefahren", "Kilometergeld Kilometerpauschale Privatwagen Dienstfahrt 30 Cent"),
  LEASING: h("Büro und IT", "Leasingrate für Geräte und Einrichtung", "Kopierer Maschine Leasingrate Gerät"),
  FAHRTKOSTEN: h("Reisen und Bewirtung", "Bahn, Flug, Taxi, Mietwagen auf Dienstreise", "Zug Bahnticket Flugticket Bus ÖPNV Mietwagen Uber"),
  UEBERNACHTUNG: h("Reisen und Bewirtung", "Hotel auf Dienstreise", "Hotel Pension Airbnb Unterkunft"),
  REISEKOSTEN: h("Reisen und Bewirtung", "Sonstige Kosten einer Dienstreise", "Dienstreise Reise Gepäck Visum"),
  VERPFLEGUNGSMEHRAUFWAND: h("Reisen und Bewirtung", "Tagespauschale auf Dienstreise", "Spesen Tagegeld Verpflegungspauschale Essen unterwegs"),
  BEWIRTUNG_ABZ: h("Reisen und Bewirtung", "Essen mit Geschäftspartnern, abziehbare 70 %", "Restaurant Geschäftsessen Essen Trinken Gaststätte Kaffee Kunde"),
  BEWIRTUNG_NICHT_ABZ: h("Reisen und Bewirtung", "Essen mit Geschäftspartnern, die übrigen 30 %", "Restaurant Geschäftsessen 30 Prozent"),
  WERBUNG: h("Werbung und Vertrieb", "Anzeigen, Flyer, Werbemittel", "Marketing Google Ads Facebook Instagram Anzeige Visitenkarten Flyer Sponsoring"),
  PROVISIONEN: h("Werbung und Vertrieb", "Provision an Vermittler oder Plattformen", "Vermittlung Marktplatz Verkaufsgebühr Affiliate"),
  GESCHENKE_ABZ: h("Werbung und Vertrieb", "Geschenke bis 50 € netto je Person und Jahr", "Präsent Kundengeschenk Blumen Wein"),
  GESCHENKE_NICHT_ABZ: h("Werbung und Vertrieb", "Geschenke über 50 € netto je Person und Jahr", "Präsent Kundengeschenk teuer"),
  BUCHFUEHRUNG: h("Beratung, Versicherung, Beiträge", "Steuerberater und Buchhaltung", "Steuerkanzlei Jahresabschluss Lohnabrechnung Steuererklärung"),
  RECHT_BERATUNG: h("Beratung, Versicherung, Beiträge", "Anwalt, Notar, Unternehmensberatung", "Rechtsanwalt Notar Gericht Inkasso Beratung Datenschutz"),
  VERSICHERUNGEN: h("Beratung, Versicherung, Beiträge", "Betriebliche Versicherungen", "Betriebshaftpflicht Cyber Rechtsschutz Inhaltsversicherung Police"),
  BEITRAEGE: h("Beratung, Versicherung, Beiträge", "Kammern, Verbände, Berufsgenossenschaft", "IHK HWK Handwerkskammer Verband Mitgliedsbeitrag Rundfunkbeitrag GEZ"),
  BANKGEBUEHREN: h("Bank und Zinsen", "Kontoführung, Kartengebühren, Zahlungsanbieter", "Kontogebühr PayPal Stripe Mollie Klarna Kreditkarte Gebühr Entgelt"),
  ZINSAUFWAND: h("Bank und Zinsen", "Zinsen für Kredite", "Darlehen Kredit Sollzinsen Dispo"),
  ZINSERTRAG: h("Bank und Zinsen", "Zinsen, die du bekommst", "Habenzinsen Guthaben Tagesgeld"),
  EINNAHME_19: h("Einnahmen", "Verkauf mit 19 % Umsatzsteuer", "Umsatz Erlös Verkauf Kunde Rechnung Honorar"),
  EINNAHME_7: h("Einnahmen", "Verkauf mit 7 % Umsatzsteuer", "Umsatz Erlös Verkauf ermäßigt"),
  EINNAHME_KU: h("Einnahmen", "Verkauf ohne Umsatzsteuer als Kleinunternehmer", "Umsatz Erlös Verkauf § 19 Honorar"),
  EINNAHME_AUSFUHR: h("Einnahmen", "Warenverkauf in ein Land außerhalb der EU", "Export Schweiz USA Drittland steuerfrei"),
  EINNAHME_IGL: h("Einnahmen", "Warenverkauf an Firmen in der EU", "EU Export innergemeinschaftlich steuerfrei"),
  SONSTIGE_ERTRAEGE: h("Einnahmen", "Einnahmen, die sonst nirgends passen", "Erstattung Bonus Cashback Versicherungsentschädigung Zuschuss"),
  ANLAGENVERKAUF_19: h("Einnahmen", "Verkauf eines eigenen Geräts oder Fahrzeugs", "Auto verkauft Gerät verkauft gebraucht"),
  PRIVATENTNAHME: h("Privat", "Geld, das du für private Zwecke nimmst", "privat Lebensmittel Krankenkasse Überweisung an mich Einkauf Miete Wohnung"),
  PRIVATEINLAGE: h("Privat", "Privates Geld, das du ins Geschäft gibst", "privat eingezahlt Einzahlung eigenes Geld"),
  PRIVATSTEUERN: h("Privat", "Einkommensteuer, Soli, Kirchensteuer", "Finanzamt Einkommensteuer Vorauszahlung Kirchensteuer"),
  WERTABGABE_WAREN_19: h("Privat", "Ware aus dem Betrieb privat behalten, 19 %", "Eigenverbrauch Sachentnahme Ware privat"),
  WERTABGABE_WAREN_7: h("Privat", "Ware aus dem Betrieb privat behalten, 7 %", "Eigenverbrauch Sachentnahme Lebensmittel privat"),
  WERTABGABE_KFZ_19: h("Privat", "Firmenwagen privat gefahren, Teil mit Umsatzsteuer", "Eigenverbrauch Privatfahrten Dienstwagen 1-Prozent-Regel Fahrtenbuch"),
  WERTABGABE_KFZ_OHNE: h("Privat", "Firmenwagen privat gefahren, Teil ohne Umsatzsteuer", "Eigenverbrauch Privatfahrten Dienstwagen 1-Prozent-Regel Fahrtenbuch"),
  WERTABGABE_TELEFON_19: h("Privat", "Geschäftliches Telefon oder Internet privat genutzt", "Eigenverbrauch Handy privat Telefonanteil"),
  WERTABGABE_LEISTUNG_19: h("Privat", "Leistung des Betriebs privat genutzt, 19 %", "Eigenverbrauch private Nutzung"),
  WERTABGABE_LEISTUNG_7: h("Privat", "Leistung des Betriebs privat genutzt, 7 %", "Eigenverbrauch private Nutzung ermäßigt"),
  WERTABGABE_LEISTUNG_OHNE: h("Privat", "Leistung des Betriebs privat genutzt, ohne Umsatzsteuer", "Eigenverbrauch private Nutzung steuerfrei"),
  UST_ZAHLUNG: h("Steuern", "Zahlung aus der Umsatzsteuer-Voranmeldung", "Finanzamt Umsatzsteuer Mehrwertsteuer Voranmeldung Erstattung"),
  OSS_ZAHLUNG: h("Steuern", "Zahlung aus der OSS-Meldung (Steuer anderer EU-Länder)", "Bundeszentralamt BZSt Bundeskasse Trier One-Stop-Shop OSS EU Umsatzsteuer"),
  GEWERBESTEUER: h("Steuern", "Zahlung an die Stadt oder Gemeinde", "Stadtkasse Gemeinde Vorauszahlung"),
  ANLAGE_BUEROEINRICHTUNG: h("Anschaffungen (Anlagevermögen)", "Möbel über 800 € netto, über Jahre abgeschrieben", "Schreibtisch Regal Möbel Einrichtung"),
  ANLAGE_BGA: h("Anschaffungen (Anlagevermögen)", "Geräte und Ausstattung über 800 € netto", "Laptop Computer Server Maschine Werkzeug Kamera Hardware"),
  ANLAGE_SOFTWARE: h("Anschaffungen (Anlagevermögen)", "Gekaufte Software, über Jahre abgeschrieben", "Programm Lizenz gekauft"),
  ANLAGE_PKW: h("Anschaffungen (Anlagevermögen)", "Kauf eines Fahrzeugs", "Auto Fahrzeugkauf Transporter"),
  ANLAGE_GWG: h("Anschaffungen (Anlagevermögen)", "Gerät bis 800 € netto mit Eintrag im Anlagenverzeichnis", "GWG Laptop Monitor"),
  ANLAGE_SAMMELPOSTEN: h("Anschaffungen (Anlagevermögen)", "Geräte von 250 bis 1.000 € netto, gemeinsam über fünf Jahre", "Sammelposten Poolabschreibung"),
  UMBUCHUNG: h("Eigene Konten", "Geld zwischen eigenen Konten verschieben", "Umbuchung Tagesgeld PayPal Übertrag Kreditkarte Ausgleich"),
  SONSTIGER_AUFWAND: h("Sonstiges", "Ausgaben, die sonst nirgends passen", "Sonstiges Kleinigkeit unklar"),
};

export function categoryHelp(key: string): CategoryHelp | null {
  return CATEGORY_HELP[key] ?? null;
}
