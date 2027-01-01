/**
 * Steuerschlüssel als feste Codeliste (nicht in der Datenbank). Jeder Schlüssel liefert Steuerkonto (Systemschlüssel),
 * Kennzahlen der Umsatzsteuer-Voranmeldung und ZM-Relevanz.
 *
 * Kennzahlen gelten ab Vordruck 2026 (USt 1 A); für 2027 siehe report/vat/ustva-2027.ts. Vor der Übernahme in COMPLIANCE am amtlichen Vordruck prüfen.
 * Ein neues Formularjahr ist eine neue Version dieser Liste; der Snapshot an der Journalzeile bleibt unverändert.
 *
 * Kennzahl-Felder: vatKzBase = Bemessungsgrundlage (Netto), vatKzTax = Steuerbetrag, vatKzInput = abziehbare Vorsteuer.
 * counterAccountKey = Konto der geschuldeten Umsatzsteuer, wenn Steuer UND Vorsteuer gleichzeitig gebucht werden
 * (§ 13b und ig. Erwerb; taxAccountKey = Vorsteuer, counterAccountKey = Umsatzsteuer). Dafür gibt es eigene Konten
 * (VAT_OUT_13B_19, INPUT_VAT_13B_19, ..._IGE_..., INPUT_VAT_EUST), nie die allgemeinen 19-%-/7-%-Konten.
 * reverseCharge = Steuerschuld des Leistungsempfängers (§ 13b UStG bzw. § 18b-Leistung). Der ig. Erwerb (§ 1a, § 13a)
 * ist kein Reverse Charge, bucht aber ebenfalls Steuer und Vorsteuer: maßgeblich dafür ist counterAccountKey.
 * directAmount = Steuer wird nicht aus dem Netto berechnet, der Betrag kommt aus dem Beleg (EUSt: Zollbescheid;
 * Erfassung als Betrag, rateBasisPoints 0; One-Stop-Shop: Satz des Kundenlands steht auf der Rechnung).
 *
 * OSS_LIEFERUNG / OSS_LEISTUNG (§ 18j UStG): Umsatz an EU-Privatkunden mit dem Steuersatz des Kundenlands. In Deutschland nicht
 * steuerbar: das Netto steht in Kennzahl 45 (DATEV-Dokument 0904313, Schlüssel 240/10 und 44/280), die Steuer trägt nie eine
 * Kennzahl und steht auf eigenen Konten, die bewusst nicht `VAT_OUT_` heißen.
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
  "OSS_LIEFERUNG",
  "OSS_LEISTUNG",
  "VST19",
  "VST7",
  "VST0",
  "NO_VST",
  "VST_NICHT_ABZ",
  "VST_NICHT_ABZ7",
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
  directAmount: boolean;
  zm: boolean;
}

function code(
  c: TaxCodeValue,
  side: "OUT" | "IN",
  rateBasisPoints: number,
  taxAccountKey: SystemKey | null,
  kz: { base?: number; tax?: number; input?: number } = {},
  opts: { counter?: SystemKey; reverseCharge?: boolean; zm?: boolean; directAmount?: boolean } = {},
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
    directAmount: opts.directAmount ?? false,
    zm: opts.zm ?? false,
  };
}

export const TAX_CODE_LIST: readonly TaxCode[] = [
  // Ausgang
  code("UST19", "OUT", 1900, "VAT_OUT_19", { base: 81 }),
  code("UST7", "OUT", 700, "VAT_OUT_7", { base: 86 }),
  code("UST0_AUSFUHR", "OUT", 0, null, { base: 43 }),
  code("UST0_IGL", "OUT", 0, null, { base: 41 }, { zm: true }),
  code("UST0_IG_LEISTUNG", "OUT", 0, null, { base: 21 }, { zm: true, reverseCharge: true }),
  code("UST0_13B", "OUT", 0, null, { base: 60 }, { reverseCharge: true }),
  code("UST0_NICHT_STEUERBAR", "OUT", 0, null, { base: 45 }),
  code("UST0_KU", "OUT", 0, null),
  code("OSS_LIEFERUNG", "OUT", 0, "OSS_TAX_GOODS", { base: 45 }, { directAmount: true }),
  code("OSS_LEISTUNG", "OUT", 0, "OSS_TAX_SERVICE", { base: 45 }, { directAmount: true }),
  // Eingang
  code("VST19", "IN", 1900, "INPUT_VAT_19", { input: 66 }),
  code("VST7", "IN", 700, "INPUT_VAT_7", { input: 66 }),
  code("VST0", "IN", 0, null),
  code("NO_VST", "IN", 0, null),
  // Vorsteuer nicht abziehbar (z. B. Geschenke über der Freigrenze): Steuer gehört zum Aufwand, kein Vorsteuerkonto, keine Kennzahl.
  code("VST_NICHT_ABZ", "IN", 1900, null),
  code("VST_NICHT_ABZ7", "IN", 700, null),
  code("RC13B_EU", "IN", 1900, "INPUT_VAT_13B_19", { base: 46, tax: 47, input: 67 }, { counter: "VAT_OUT_13B_19", reverseCharge: true }),
  code("RC13B_OTHER", "IN", 1900, "INPUT_VAT_13B_19", { base: 84, tax: 85, input: 67 }, { counter: "VAT_OUT_13B_19", reverseCharge: true }),
  code("IGE19", "IN", 1900, "INPUT_VAT_IGE_19", { base: 89, input: 61 }, { counter: "VAT_OUT_IGE_19" }),
  code("IGE7", "IN", 700, "INPUT_VAT_IGE_7", { base: 93, input: 61 }, { counter: "VAT_OUT_IGE_7" }),
  code("EUST", "IN", 0, "INPUT_VAT_EUST", { input: 62 }, { directAmount: true }),
];

const BY_CODE = new Map<TaxCodeValue, TaxCode>(TAX_CODE_LIST.map((t) => [t.code, t]));

export function taxCodeByValue(value: string): TaxCode | null {
  return BY_CODE.get(value as TaxCodeValue) ?? null;
}

/** One-Stop-Shop: Ausgangsschlüssel mit ausländischer Steuer, deren Betrag aus der Rechnung kommt. */
export function isOssTaxCode(code: TaxCode): boolean {
  return code.side === "OUT" && code.directAmount;
}

/**
 * Bucht der Schlüssel abziehbare Vorsteuer (Kennzahl der Vorsteuer gesetzt: 19/7 %, § 13b, ig. Erwerb, EUSt)?
 * Unbekannter Schlüssel oder null: nein. Ein Eigenbeleg ist keine Rechnung und trägt nie Vorsteuer (§ 15 Abs. 1 Nr. 1 UStG).
 */
export function deductsInputTax(value: string | null | undefined): boolean {
  if (value === null || value === undefined) return false;
  const code = taxCodeByValue(value);
  return code !== null && code.side === "IN" && code.vatKzInput !== null;
}
