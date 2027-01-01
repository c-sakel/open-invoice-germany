/** Was ins zweite Archiv geht. */
export const ARCHIVE_SOURCE_NAMES = ["INVOICE", "DUNNING", "INCOMING", "INCOME", "BANK", "DATEV", "PROCEDURE_DOC", "ANCHOR", "ATTACHMENT", "CONTROL_REPORT", "CHANGE_LOG", "JOURNAL", "INDEX"] as const;

export const SOURCE_LABEL: Readonly<Record<(typeof ARCHIVE_SOURCE_NAMES)[number], string>> = {
  INVOICE: "Deine Rechnungen",
  DUNNING: "Mahnungen",
  INCOMING: "Belege aus dem Eingang",
  INCOME: "Belege zu Einnahmen",
  BANK: "Kontoauszüge",
  DATEV: "Übergaben an DATEV",
  PROCEDURE_DOC: "Verfahrensdokumentation",
  ANCHOR: "Prüfstände des Protokolls",
  ATTACHMENT: "Anhänge",
  CONTROL_REPORT: "Kontrollberichte",
  CHANGE_LOG: "Änderungsprotokoll",
  JOURNAL: "Buchungsjournal",
  INDEX: "Verzeichnis der Dateien",
};
