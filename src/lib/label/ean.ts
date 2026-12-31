/**
 * EAN-13 und EAN-8 (GS1 General Specifications). Eine UPC-A mit 12 Ziffern ist eine EAN-13 mit fuehrender Null;
 * 14-stellige GTIN haben keinen EAN-Strichcode (Aufrufer nimmt Code 128).
 */
import { gtinProblem } from "@/lib/gtin";
import { widthsOf, type Bars } from "./bars";

const L = ["0001101", "0011001", "0010011", "0111101", "0100011", "0110001", "0101111", "0111011", "0110111", "0001011"];
const R = L.map((p) => [...p].map((b) => (b === "1" ? "0" : "1")).join(""));
const G = R.map((p) => [...p].reverse().join(""));
/** Muster der linken Haelfte: traegt bei EAN-13 die erste Ziffer. */
const PARITY = ["LLLLLL", "LLGLGG", "LLGGLG", "LLGGGL", "LGLLGG", "LGGLLG", "LGGGLL", "LGLGLG", "LGLGGL", "LGGLGL"];

export interface EanCode {
  bars: Bars;
  /** Ziffern, wie sie unter dem Code stehen. */
  digits: string;
}

/** Strichcode zu einer gueltigen GTIN mit 8, 12 oder 13 Ziffern, sonst `null`. */
export function ean(gtin: string): EanCode | null {
  if (gtinProblem(gtin) !== null || gtin.length === 14) return null;
  const digits = gtin.length === 12 ? `0${gtin}` : gtin;
  const body = digits.length === 13 ? digits.slice(1) : digits;
  const parity = digits.length === 13 ? PARITY[Number(digits[0])] : "LLLL";
  const half = body.length / 2;
  const left = [...body.slice(0, half)].map((d, i) => (parity[i] === "G" ? G : L)[Number(d)]).join("");
  const right = [...body.slice(half)].map((d) => R[Number(d)]).join("");
  return { bars: { widths: widthsOf(`101${left}01010${right}101`), quiet: digits.length === 13 ? 11 : 7 }, digits };
}
