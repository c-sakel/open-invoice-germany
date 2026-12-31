/** Rueckfragen des CSV-Imports (Spalten von Hand zuordnen, Konto auswaehlen) und die Antwort darauf; auch fuer die Oberflaeche. */
import { z } from "zod";
import { CamtFormatError } from "../errors";
import { CSV_MANUAL_ROLES, type CsvManualRole } from "./columns";
import { CSV_DELIMITERS, MAX_CSV_COLUMNS, type CsvDelimiter } from "./table";

const column = z.number().int().min(0).max(MAX_CSV_COLUMNS - 1);

/** Zuordnung von Hand: Spaltennummern ab 0. Genau eine Angabe zum Betrag: eine Spalte oder Soll und Haben getrennt. */
export const csvMappingSchema = z
  .object({
    delimiter: z.enum(CSV_DELIMITERS),
    headerRow: z.number().int().min(-1).max(39),
    columns: z.partialRecord(z.enum(CSV_MANUAL_ROLES), column),
  })
  .strict()
  .superRefine(({ columns: c }, ctx) => {
    const both = c.debit !== undefined && c.credit !== undefined;
    const either = c.debit !== undefined || c.credit !== undefined;
    if (c.bookingDate === undefined) ctx.addIssue({ code: "custom", message: "Bitte die Spalte mit dem Buchungstag wählen." });
    if (c.amount === undefined ? !both : either) {
      ctx.addIssue({ code: "custom", message: "Bitte entweder die Spalte mit dem Betrag wählen oder die beiden Spalten Ausgang (Soll) und Eingang (Haben)." });
    }
  });
export type CsvMapping = z.infer<typeof csvMappingSchema>;

export interface CsvTableInfo {
  delimiter: CsvDelimiter;
  headerRow: number;
  /** Spaltennamen; ohne Kopfzeile leer. */
  columns: string[];
  /** Erste Zeilen unter der Kopfzeile, Felder gekuerzt. */
  rows: string[][];
  /** Vorbelegung: was erkannt wurde. */
  guess: Partial<Record<CsvManualRole, number>>;
  /** Kennzeichen der Kopfzeile, um eine Zuordnung wiederzuverwenden. */
  signature: string;
  /** Die Datei nennt das eigene Konto nicht. */
  accountMissing: boolean;
}

/** Die Datei ist lesbar, es fehlt aber eine Angabe des Nutzers (422 mit Code und Tabelle). */
export class CsvInputNeededError extends CamtFormatError {
  constructor(
    code: "CSV_COLUMNS_UNKNOWN" | "CSV_ACCOUNT_REQUIRED",
    readonly table: CsvTableInfo,
  ) {
    super(
      code === "CSV_COLUMNS_UNKNOWN"
        ? "Die Spalten dieser CSV-Datei sind nicht bekannt. Bitte ordne sie in der Oberfläche unter Bank von Hand zu."
        : "Die Datei nennt das eigene Konto nicht. Bitte das Konto angeben, zu dem die Umsätze gehören.",
      code,
    );
    this.name = "CsvInputNeededError";
  }
}
