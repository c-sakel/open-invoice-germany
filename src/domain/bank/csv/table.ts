/**
 * CSV-Kontoauszug als Tabelle lesen (rein): Zeichensatz (UTF-8, sonst Windows-1252), Trennzeichen und Anfuehrungszeichen.
 * Der Leser ist gutmuetiger als der des Kontakte-Imports (`@/domain/import/parse-csv`), weil Bankdateien einen Vorspann,
 * Fusszeilen und einzelne Anfuehrungszeichen im Text haben. Fehlermeldungen nennen nie Dateiinhalt.
 */
import { CamtFormatError, MAX_CAMT_ENTRIES } from "../errors";

export const CSV_DELIMITERS = [";", ",", "\t", "|"] as const;
export type CsvDelimiter = (typeof CSV_DELIMITERS)[number];

export const MAX_CSV_COLUMNS = 100;
export const MAX_CSV_CELL = 5_000;
/** Vorspann und Fusszeilen kommen zu den Umsaetzen dazu. */
const MAX_CSV_RECORDS = MAX_CAMT_ENTRIES + 200;

export interface CsvRecord {
  /** Zeilennummer in der Datei (ab 1), fuer Fehlermeldungen. */
  line: number;
  cells: string[];
}

/** Text der Datei: UTF-16 mit Kennung, striktes UTF-8, sonst Windows-1252. */
export function decodeCsvText(bytes: Uint8Array): string {
  if (bytes.length >= 2 && ((bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0xfe && bytes[1] === 0xff))) {
    return new TextDecoder(bytes[0] === 0xff ? "utf-16le" : "utf-16be").decode(bytes);
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder("windows-1252").decode(bytes);
  }
}

const malformed = (message: string): CamtFormatError => new CamtFormatError(message, "MALFORMED");

/**
 * Zeilen der Tabelle, leere Zeilen fehlen. `limit` liest nur den Anfang (Erkennung); ein Fehler beendet dann das Lesen, statt
 * geworfen zu werden, weil dabei auch falsche Trennzeichen probiert werden.
 */
export function readCsvRecords(text: string, delimiter: CsvDelimiter, limit?: number): CsvRecord[] {
  const out: CsvRecord[] = [];
  const probing = limit !== undefined;
  const max = limit ?? MAX_CSV_RECORDS;
  const n = text.length;
  let i = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  let line = 1;
  const isBreak = (c: string | undefined): boolean => c === "\n" || c === "\r";

  while (i < n) {
    const cells: string[] = [];
    const startLine = line;
    for (;;) {
      let cell: string;
      let j = i;
      while (text[j] === " ") j++;
      if (text[j] === '"') {
        // Anfuehrungszeichen: endet am naechsten, dem Trennzeichen, Zeilenende oder Dateiende folgt; alle anderen gehoeren zum Text.
        const parts: string[] = [];
        let from = j + 1;
        let end = -1;
        let after = -1;
        for (let q = text.indexOf('"', from); q !== -1; q = text.indexOf('"', from)) {
          if (q - j > MAX_CSV_CELL) break;
          if (text[q + 1] === '"') {
            // "" steht fuer ein Anfuehrungszeichen; ein leeres Feld ("" gefolgt vom Trennzeichen) ist oben bereits beendet.
            parts.push(text.slice(from, q + 1));
            from = q + 2;
            continue;
          }
          let k = q + 1;
          while (text[k] === " ") k++;
          if (k >= n || text[k] === delimiter || isBreak(text[k])) {
            end = q;
            after = k;
            break;
          }
          parts.push(text.slice(from, q + 1));
          from = q + 1;
        }
        if (end === -1) {
          if (probing) return out;
          throw malformed(`Zeile ${startLine}: Ein Anführungszeichen wird nicht geschlossen. Bitte die Datei neu exportieren.`);
        }
        cell = parts.join("") + text.slice(from, end);
        for (let k = j; k < after; k++) if (text[k] === "\n") line++;
        i = after;
      } else {
        let k = i;
        while (k < n && text[k] !== delimiter && !isBreak(text[k])) k++;
        cell = text.slice(i, k);
        i = k;
      }
      if (cell.length > MAX_CSV_CELL || cells.length >= MAX_CSV_COLUMNS) {
        if (probing) return out;
        throw malformed(`Zeile ${startLine}: Zu viele Spalten oder ein zu langes Feld. Bitte die Datei neu exportieren.`);
      }
      cells.push(cell.trim());
      if (text[i] !== delimiter) break;
      i++;
    }
    if (text[i] === "\r" && text[i + 1] === "\n") i++;
    if (i < n) line++;
    i++;
    if (cells.every((c) => c === "")) continue;
    out.push({ line: startLine, cells });
    if (out.length >= max) {
      if (probing) return out;
      throw new CamtFormatError("Die Datei enthält zu viele Zeilen (höchstens 50.000 Umsätze).", "TOO_MANY_ENTRIES");
    }
  }
  return out;
}
