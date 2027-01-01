/** Bezeichnung je Steuerschluessel in Alltagsdeutsch, fuer die Oberflaeche und die Tabelle im Pruefpaket. Reine Daten. */
import type { TaxCodeValue } from "./codes";

export const TAX_CODE_LABEL: Readonly<Record<TaxCodeValue, string>> = {
  UST19: "Umsatzsteuer 19 %",
  UST7: "Umsatzsteuer 7 %",
  UST0_AUSFUHR: "Steuerfreie Ausfuhr",
  UST0_IGL: "Innergemeinschaftliche Lieferung",
  UST0_IG_LEISTUNG: "Innergemeinschaftliche Leistung",
  UST0_13B: "Steuerschuld beim Empfänger (§ 13b)",
  UST0_NICHT_STEUERBAR: "Nicht steuerbar",
  UST0_KU: "Kleinunternehmer, ohne Umsatzsteuer",
  OSS_LIEFERUNG: "One-Stop-Shop, Waren (Steuer des Kundenlands)",
  OSS_LEISTUNG: "One-Stop-Shop, Dienstleistungen (Steuer des Kundenlands)",
  VST19: "Vorsteuer 19 %",
  VST7: "Vorsteuer 7 %",
  VST0: "Vorsteuer 0 %",
  NO_VST: "Ohne Vorsteuer",
  VST_NICHT_ABZ: "Vorsteuer nicht abziehbar 19 %",
  VST_NICHT_ABZ7: "Vorsteuer nicht abziehbar 7 %",
  RC13B_EU: "§ 13b, Leistung aus der EU",
  RC13B_OTHER: "Steuerschuldnerschaft des Leistungsempfängers (§ 13b)",
  IGE19: "Innergemeinschaftlicher Erwerb 19 %",
  IGE7: "Innergemeinschaftlicher Erwerb 7 %",
  EUST: "Einfuhrumsatzsteuer (Betrag laut Bescheid)",
};
