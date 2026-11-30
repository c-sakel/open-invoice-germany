/**
 * Semantische EÜR-Schlüssel (Einnahmenüberschussrechnung). Bewusst KEINE Formularzeilen: die Zuordnung zu den Zeilen
 * der Anlage EÜR liegt je Formularjahr in einer eigenen versionierten Tabelle (report/euer/lines-<jahr>.ts).
 * Schlüssel werden nur ergänzt, nie umbenannt oder entfernt (Snapshot an der Journalzeile).
 * Hinweis: BE_UST_VEREINNAHMT an Konten „USt nicht fällig“ wird erst bei Zahlung (Zufluss) wirksam; die Auswertung
 * folgt dem Zahlungsfluss, nicht dem Kontosaldo.
 */
export const EUER_KEYS = {
  BE_UMSATZ_STPFL: "Betriebseinnahmen aus steuerpflichtigen Umsätzen",
  BE_UMSATZ_STFREI: "Betriebseinnahmen aus steuerfreien und nicht steuerbaren Umsätzen",
  BE_UST_VEREINNAHMT: "Vereinnahmte Umsatzsteuer",
  BE_SONSTIGE: "Sonstige Betriebseinnahmen",
  BE_ZINSEN: "Zinserträge",
  BE_ENTNAHME_KFZ: "Private Kfz-Nutzung (unentgeltliche Wertabgabe)",
  BE_ENTNAHME_SONST: "Sonstige Sach-, Nutzungs- und Leistungsentnahmen",
  BE_ANLAGE_ABGANG: "Erlöse aus der Veräußerung von Anlagevermögen",
  BA_WARE: "Waren, Rohstoffe und Hilfsstoffe",
  BA_FREMDLEISTUNG: "Bezogene Fremdleistungen",
  BA_RAUM: "Raumkosten und Nebenkosten",
  BA_TELEKOM: "Telekommunikation und Internet",
  BA_BUERO: "Bürobedarf, Porto, Fachliteratur",
  BA_FORTBILDUNG: "Fortbildungskosten",
  BA_BERATUNG: "Rechts-, Steuer- und Buchführungskosten",
  BA_VERSICHERUNG: "Versicherungen",
  BA_BEITRAEGE: "Beiträge",
  BA_KFZ: "Kfz-Kosten",
  BA_WERBUNG: "Werbekosten",
  BA_GESCHENKE_ABZ: "Geschenke, abzugsfähig",
  BA_GESCHENKE_NICHT_ABZ: "Geschenke, nicht abzugsfähig",
  BA_BEWIRTUNG_ABZ: "Bewirtung, abzugsfähiger Anteil",
  BA_BEWIRTUNG_NICHT_ABZ: "Bewirtung, nicht abzugsfähiger Anteil",
  BA_REISE: "Reisekosten",
  BA_SOFTWARE: "Software, Lizenzen und Wartung",
  BA_LEASING: "Leasing und Mietleasing",
  BA_PROVISION: "Provisionen",
  BA_GWG: "Geringwertige Wirtschaftsgüter (Sofortabschreibung)",
  BA_AFA_IMMATERIELL: "AfA auf immaterielle Wirtschaftsgüter",
  BA_AFA_BEWEGLICH: "AfA auf bewegliche Wirtschaftsgüter",
  BA_SAMMELPOSTEN: "Auflösung Sammelposten",
  BA_RESTBUCHWERT: "Restbuchwerte ausgeschiedener Anlagegüter",
  BA_BANK: "Nebenkosten des Geldverkehrs",
  BA_ZINSEN: "Schuldzinsen",
  BA_STEUERN: "Betriebliche Steuern",
  BA_GEWERBESTEUER: "Gewerbesteuer (nicht abzugsfähig, eigene Zeile)",
  BA_SONSTIGE: "Sonstige Betriebsausgaben",
  BA_VORSTEUER: "Gezahlte Vorsteuer",
  BA_UST_ZAHLUNG: "An das Finanzamt gezahlte Umsatzsteuer",
  NEUTRAL_PRIVAT: "Privatentnahmen und Privateinlagen (neutral)",
  NEUTRAL_GELD: "Geldkonten und Geldtransit (neutral)",
  NEUTRAL_ANLAGE: "Anlagevermögen (Abschreibung gesondert)",
} as const;

export type EuerKey = keyof typeof EUER_KEYS;

export const EUER_KEY_LIST = Object.keys(EUER_KEYS) as EuerKey[];
