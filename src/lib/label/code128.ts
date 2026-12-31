/**
 * Code 128 (ISO/IEC 15417), Zeichensaetze B und C. B deckt die druckbaren ASCII-Zeichen ab, C packt je zwei Ziffern in
 * ein Zeichen. Umlaute und Steuerzeichen gibt es hier nicht; `canEncodeCode128` sagt das vorher.
 */
import type { Bars } from "./bars";

/** Breitenmuster der Zeichenwerte 0 bis 105 (je drei Striche und drei Luecken, zusammen 11 Module). */
const PATTERNS = (
  "212222 222122 222221 121223 121322 131222 122213 122312 132212 221213 221312 231212 112232 122132 122231 113222 123122 123221 223211 221132 " +
  "221231 213212 223112 312131 311222 321122 321221 312212 322112 322211 212123 212321 232121 111323 131123 131321 112313 132113 132311 211313 " +
  "231113 231311 112133 112331 132131 113123 113321 133121 313121 211331 231131 213113 213311 213131 311123 311321 331121 312113 312311 332111 " +
  "314111 221411 431111 111224 111422 121124 121421 141122 141221 112214 112412 122114 122411 142112 142211 241211 221114 413111 241112 134111 " +
  "111242 121142 121241 114212 124112 124211 411212 421112 421211 212141 214121 412121 111143 111341 131141 114113 114311 411113 411311 113141 " +
  "114131 311141 411131 211412 211214 211232"
).split(" ");
const STOP = "2331112";
const TO_C = 99;
const TO_B = 100;
const START_B = 104;
const START_C = 105;

export const canEncodeCode128 = (text: string): boolean => /^[\x20-\x7e]{1,60}$/.test(text);

/** Zeichenwerte samt Startzeichen und Pruefzeichen, ohne Stopp. */
export function code128Values(text: string): number[] {
  if (!canEncodeCode128(text)) throw new Error("Code 128: nur 1 bis 60 druckbare ASCII-Zeichen.");
  const values: number[] = [];
  let set: "B" | "C" | null = null;
  let i = 0;
  while (i < text.length) {
    const run = /^\d*/.exec(text.slice(i))![0].length;
    // C lohnt sich ab vier Ziffern am Rand und ab sechs in der Mitte; zwei Ziffern allein sind ebenfalls kuerzer.
    const atEdge = i === 0 || i + run === text.length;
    const useC = run >= 2 && (set === "C" || run >= (atEdge ? 4 : 6) || run === text.length);
    // Ungerade Ziffernzahl: die erste Ziffer noch in B, damit C mit Paaren endet.
    if (useC && (set === "C" || run % 2 === 0 || i === 0)) {
      if (set !== "C") values.push(set === null ? START_C : TO_C);
      set = "C";
      values.push(Number(text.slice(i, i + 2)));
      i += 2;
    } else {
      if (set !== "B") values.push(set === null ? START_B : TO_B);
      set = "B";
      values.push(text.charCodeAt(i) - 32);
      i += 1;
    }
  }
  const check = values.reduce((sum, v, pos) => sum + v * Math.max(1, pos), 0) % 103;
  return [...values, check];
}

export function code128(text: string): Bars {
  return { widths: [...(code128Values(text).map((v) => PATTERNS[v]).join("") + STOP)].map(Number), quiet: 10 };
}
