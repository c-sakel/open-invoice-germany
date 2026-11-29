/**
 * Steuerschlüssel als feste Codeliste (nicht in der Datenbank). Jeder Schlüssel liefert Steuerkonto (Systemschlüssel),
 * Kennzahlen der Umsatzsteuer-Voranmeldung und ZM-Relevanz.
 *
 * Kennzahlen gelten ab Vordruck 2026 (USt 1 A). Vor der Übernahme in COMPLIANCE am amtlichen Vordruck prüfen.
 * Ein neues Formularjahr ist eine neue Version dieser Liste; der Snapshot an der Journalzeile bleibt unverändert.
 *
 * Kennzahl-Felder: vatKzBase = Bemessungsgrundlage (Netto), vatKzTax = Steuerbetrag, vatKzInput = abziehbare Vorsteuer.
 * counterAccountKey = Gegenkonto für die Steuer bei Steuerschuld des Empfängers (§ 13b, ig. Erwerb): Steuer und
 * Vorsteuer werden gleichzeitig gebucht (taxAccountKey = Vorsteuer, counterAccountKey = Umsatzsteuer).
 */
import type { SystemKey } from "../chart/system-keys";

export const TAX_CODES = [
  "UST19",
  "UST7",
  "UST0_AUSFUHR",
  "UST0_IGL",
  "UST0_IG_LEISTUNG",
  "UST0_13B",
  "UST0_NICHT_STEUERBAR",
  "UST0_KU",
  "VST19",
  "VST7",
  "VST0",
  "NO_VST",
  "VST_NICHT_ABZ",
  "RC13B_EU",
  "RC13B_OTHER",
  "IGE19",
  "IGE7",
  "EUST",
] as const;

export type TaxCodeValue = (typeof TAX_CODES)[number];

export interface TaxCode {
  code: TaxCodeValue;
  side: "OUT" | "IN";
  rateBasisPoints: number;
  taxAccountKey: SystemKey | null;
  counterAccountKey: SystemKey | null;
  vatKzBase: number | null;
  vatKzTax: number | null;
  vatKzInput: number | null;
  reverseCharge: boolean;
  zm: boolean;
}

function code(
  c: TaxCodeValue,
  side: "OUT" | "IN",
  rateBasisPoints: number,
  taxAccountKey: SystemKey | null,
  kz: { base?: number; tax?: number; input?: number } = {},
  opts: { counter?: SystemKey; reverseCharge?: boolean; zm?: boolean } = {},
): TaxCode {
  return {
    code: c,
    side,
    rateBasisPoints,
    taxAccountKey,
    counterAccountKey: opts.counter ?? null,
    vatKzBase: kz.base ?? null,
    vatKzTax: kz.tax ?? null,
    vatKzInput: kz.input ?? null,
    reverseCharge: opts.reverseCharge ?? false,
    zm: opts.zm ?? false,
  };
}

export const TAX_CODE_LIST: readonly TaxCode[] = [
  // Ausgang
  code("UST19", "OUT", 1900, "VAT_OUT_19", { base: 81 }),
  code("UST7", "OUT", 700, "VAT_OUT_7", { base: 86 }),
  code("UST0_AUSFUHR", "OUT", 0, null, { base: 43 }),
  code("UST0_IGL", "OUT", 0, null, { base: 41 }, { zm: true }),
  code("UST0_IG_LEISTUNG", "OUT", 0, null, { base: 21 }, { zm: true }),
  code("UST0_13B", "OUT", 0, null, { base: 60 }, { reverseCharge: true }),
  code("UST0_NICHT_STEUERBAR", "OUT", 0, null, { base: 45 }),
  code("UST0_KU", "OUT", 0, null),
  // Eingang
  code("VST19", "IN", 1900, "INPUT_VAT_19", { input: 66 }),
  code("VST7", "IN", 700, "INPUT_VAT_7", { input: 66 }),
  code("VST0", "IN", 0, null),
  code("NO_VST", "IN", 0, null),
  code("VST_NICHT_ABZ", "IN", 1900, null),
  code("RC13B_EU", "IN", 1900, "INPUT_VAT_19", { base: 46, tax: 47, input: 67 }, { counter: "VAT_OUT_19", reverseCharge: true }),
  code("RC13B_OTHER", "IN", 1900, "INPUT_VAT_19", { base: 84, tax: 85, input: 67 }, { counter: "VAT_OUT_19", reverseCharge: true }),
  code("IGE19", "IN", 1900, "INPUT_VAT_19", { base: 89, input: 61 }, { counter: "VAT_OUT_19", reverseCharge: true }),
  code("IGE7", "IN", 700, "INPUT_VAT_7", { base: 93, input: 61 }, { counter: "VAT_OUT_7", reverseCharge: true }),
  code("EUST", "IN", 1900, "INPUT_VAT_19", { input: 62 }),
];

const BY_CODE = new Map<TaxCodeValue, TaxCode>(TAX_CODE_LIST.map((t) => [t.code, t]));

export function taxCodeByValue(value: string): TaxCode | null {
  return BY_CODE.get(value as TaxCodeValue) ?? null;
}
