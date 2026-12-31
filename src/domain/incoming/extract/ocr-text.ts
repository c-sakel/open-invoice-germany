/**
 * Text der Texterkennung fuer die Heuristik vorbereiten (rein, ohne Prozess): Woerter mit Lage und Sicherheit zu Zeilen
 * zusammensetzen, Bildraender aussortieren und OCR-typische Lesefehler korrigieren. Korrigiert wird nur, wo die Form
 * eindeutig ist (Betrag mit zwei Nachkommastellen, Datum) oder eine Pruefziffer es bestaetigt (IBAN, USt-IdNr.); alles
 * andere bleibt, wie es gelesen wurde.
 */
import { isValidIban, normalizeIban } from "@/lib/iban";

const MAX_LINES = 1_000;

interface Word {
  line: string;
  left: number;
  right: number;
  height: number;
  conf: number;
  text: string;
}

export interface OcrLines {
  lines: string[];
  /** Sicher erkannte Woerter (mindestens drei Zeichen): Mass, um eine gedrehte Seite zu erkennen. */
  sureWords: number;
}

function parseWords(tsv: string): Word[] {
  const out: Word[] = [];
  for (const row of tsv.split("\n")) {
    const c = row.split("\t");
    if (c.length < 12 || c[0] !== "5") continue;
    const text = c.slice(11).join(" ").trim();
    const height = Number(c[9]);
    const conf = Number(c[10]);
    if (text === "" || !Number.isFinite(height) || !Number.isFinite(conf)) continue;
    out.push({ line: `${c[2]}|${c[3]}|${c[4]}`, left: Number(c[6]), right: Number(c[6]) + Number(c[8]), height, conf, text });
  }
  return out;
}

/** Schatten und Papierkanten liest das Programm als einzelne Zeichen am Zeilenrand: viel hoeher, viel flacher oder sehr unsicher. */
function isEdgeNoise(w: Word, median: number): boolean {
  if (w.text.length > 3) return false;
  return w.height > median * 1.4 || w.height < median * 0.3 || (w.conf < 45 && !/[\d€$£]/.test(w.text)) || !/[\p{L}\p{N}€$£%]/u.test(w.text);
}

/** Lage der Papierkante: ab drei Zeilen mit aussortierten Zeichen an derselben Seite. */
function edgeAt(dropped: number[]): number | null {
  if (dropped.length < 3) return null;
  return [...dropped].sort((a, b) => a - b)[Math.floor(dropped.length / 2)]!;
}

export function linesFromTsv(tsv: string): OcrLines {
  const words = parseWords(tsv);
  const heights = words.filter((w) => w.text.length > 2 && w.conf > 60).map((w) => w.height).sort((a, b) => a - b);
  const median = heights[Math.floor(heights.length / 2)] ?? 0;
  const rows = new Map<string, Word[]>();
  for (const w of words) rows.set(w.line, [...(rows.get(w.line) ?? []), w]);
  const leftNoise: number[] = [];
  const rightNoise: number[] = [];
  for (const row of rows.values()) {
    while (row.length > 0 && isEdgeNoise(row[0]!, median)) leftNoise.push(row.shift()!.right);
    while (row.length > 0 && isEdgeNoise(row[row.length - 1]!, median)) rightNoise.push(row.pop()!.left);
  }
  const from = edgeAt(leftNoise);
  const to = edgeAt(rightNoise);
  const lines: string[] = [];
  for (const row of rows.values()) {
    while (from !== null && row.length > 0 && row[0]!.text.length <= 2 && row[0]!.right <= from + median / 2) row.shift();
    while (to !== null && row.length > 0 && row[row.length - 1]!.text.length <= 2 && row[row.length - 1]!.left >= to - median / 2) row.pop();
    if (row.length === 0) continue;
    // Eine durchweg unsichere Zeile ohne Ziffern ist Bildrauschen, kein Text.
    const conf = row.reduce((s, w) => s + w.conf, 0) / row.length;
    const text = row.map((w) => w.text).join(" ");
    if (conf < 50 && !/\d/.test(text)) continue;
    lines.push(fixOcrLine(text));
    if (lines.length >= MAX_LINES) break;
  }
  return { lines, sureWords: words.filter((w) => w.conf >= 75 && w.text.length >= 3).length };
}

const toDigits = (s: string): string => s.replace(/[OoQ]/g, "0").replace(/[lI|]/g, "1");

/** Pruefziffer der deutschen USt-IdNr. (ISO 7064, Modulo 11,10). */
export function isValidGermanVatNumber(digits: string): boolean {
  if (!/^\d{9}$/.test(digits)) return false;
  let product = 10;
  for (const d of digits.slice(0, 8)) {
    const sum = (Number(d) + product) % 10 || 10;
    product = (sum * 2) % 11;
  }
  return (11 - product) % 10 === Number(digits[8]);
}

/** Lesefehler einer Zeile korrigieren, siehe Kopfkommentar. */
export function fixOcrLine(line: string): string {
  let s = line;
  // IBAN: Buchstaben in Ziffern wandeln, wenn die Pruefziffer dann stimmt.
  s = s.replace(/(?<![A-Z0-9])DE[0-9OoQlI|]{2}(?: ?[0-9OoQlI|]{4}){4} ?[0-9OoQlI|]{2}(?![0-9A-Za-z])/g, (m) => {
    const fixed = `DE${toDigits(m.slice(2))}`;
    return isValidIban(normalizeIban(fixed)) ? fixed : m;
  });
  // USt-IdNr.: nur mit richtiger Pruefziffer uebernehmen, eine falsch gelesene Nummer entfaellt.
  s = s.replace(/(?<![A-Z0-9])DE ?[0-9OoQlI|]{9}(?![0-9A-Za-z]| ?\d)/g, (m) => {
    const digits = toDigits(m.slice(2).trim());
    return isValidGermanVatNumber(digits) ? `DE${digits}` : "";
  });
  // Betrag mit Luecke hinter dem Komma: „10, 00“, „7, 0%“.
  s = s.replace(/(?<![\d.,])(\d{1,6}), (\d{2})(?![\d.,])/g, "$1,$2").replace(/(?<![\d.,])(\d{1,2}), (\d{1,2} ?%)/g, "$1,$2");
  // O und l in einem Betrag oder Datum mit sonst eindeutiger Form.
  s = s.replace(/(?<![\p{L}\d.,])[\dOolI|]{1,6}[.,][\dOolI|]{2}(?![\p{L}\d.,|])/gu, (m) => (/\d.*\d/.test(m) ? toDigits(m) : m));
  s = s.replace(/(?<![\p{L}\d.,])[\dOolI|]{2}\.[\dOolI|]{2}\.(?:[\dOolI|]{4}|[\dOolI|]{2})(?![\p{L}\d|])/gu, (m) => ((m.match(/\d/g)?.length ?? 0) >= 4 ? toDigits(m) : m));
  // Punkt statt Komma: nur in Zeilen, in denen ein weiterer Betrag, ein Prozentsatz oder EUR steht; nie Uhrzeit oder Datum.
  if (/\d,\d{2}(?!\d)|\d ?%|€|\bEUR\b/.test(s)) s = s.replace(/(?<![\d.,:])(\d{1,6})\.(\d{2})(?![\d.,:]| ?(?:Uhr|\d{4}\b))/g, "$1,$2");
  return s.replace(/\s+/g, " ").trim();
}
