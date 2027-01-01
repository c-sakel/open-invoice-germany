/**
 * Auswertungen als Datei: welche es gibt, welchen Zeitraum sie brauchen und wie sie heißen. Rein, ohne Datenbank (die
 * Oberfläche nutzt dieselbe Tabelle).
 */
export const REPORT_FILE_KINDS = ["bwa", "guv", "euer", "umsatzsteuer", "zm", "salden", "offene-posten", "kontenblatt"] as const;
export type ReportFileKind = (typeof REPORT_FILE_KINDS)[number];
export const REPORT_FILE_FORMATS = ["pdf", "csv"] as const;
export type ReportFileFormat = (typeof REPORT_FILE_FORMATS)[number];

export const REPORT_FILE_LABEL: Readonly<Record<ReportFileKind, string>> = {
  bwa: "BWA",
  guv: "Gewinn- und Verlustrechnung",
  euer: "Einnahmenüberschussrechnung (EÜR)",
  umsatzsteuer: "Umsatzsteuer-Voranmeldung, Werte",
  zm: "Zusammenfassende Meldung",
  salden: "Summen und Salden",
  "offene-posten": "Offene Posten",
  kontenblatt: "Kontenblatt",
};

/** Berichte, die man der Steuerberatung schicken kann (das Kontenblatt gilt nur einem Konto und wird einzeln geladen). */
export const SENDABLE_KINDS = ["bwa", "guv", "euer", "umsatzsteuer", "zm", "salden", "offene-posten"] as const satisfies readonly ReportFileKind[];
export type SendableKind = (typeof SENDABLE_KINDS)[number];

export function isReportFileKind(v: unknown): v is ReportFileKind {
  return typeof v === "string" && (REPORT_FILE_KINDS as readonly string[]).includes(v);
}
