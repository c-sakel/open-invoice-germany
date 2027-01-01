/**
 * Automatikkonten der DATEV-Kontenrahmen SKR03 und SKR04 (Hauptfunktion AM bzw. AV, auch S/AM und S/AV): DATEV rechnet die
 * Steuer aus dem Betrag heraus, ein Steuerschlüssel ist dort unzulässig. Der Schlüssel in Spalte 3 ist unser Steuerschlüssel mit
 * derselben Wirkung; `null` = Automatik ohne eindeutige Entsprechung (dann wird sie im Stapel immer aufgehoben).
 *
 * Quellen (abgerufen 2026-12-30): SKR04 aus dem veröffentlichten Standardkontenrahmen (steuertipps.de), SKR03 aus dem
 * DATEV-Kontenrahmen 2020 (dornbach.de); wo dort nur Blöcke stehen (3110 bis 3146, 3420 bis 3440, 3730 bis 3798), folgt die
 * Aufteilung den gleich nummerierten SKR04-Konten. In beiden stehen u. a. 8801, 8820, 8910, 8915, 8921, 8922, 8925, 8932 bzw. 4620,
 * 4645, 4646, 4650, 4660, 4845, 6885 als AM; 8195 bzw. 4185 (Kleinunternehmer) sowie 8924/8929 bzw. 4639/4659 (ohne USt) tragen
 * keine Automatik. 8320 bis 8329, 8331 bzw. 4320 bis 4329, 4331 (One-Stop-Shop) ebenfalls nicht (DATEV-Kontenrahmen 2026). Individuelle Kontofunktionen der Kanzlei kennt das Programm nicht.
 */
import type { AccountingChart } from "@/schemas/accounting";
import type { TaxCodeValue } from "../tax-code/codes";

type Range = readonly [from: number, to: number, code: TaxCodeValue | null];

const SKR03: readonly Range[] = [
  [1511, 1511, "VST7"], [1518, 1518, "VST19"],
  [1711, 1711, "UST7"], [1718, 1718, "UST19"],
  [2401, 2401, "UST7"], [2402, 2403, null], [2406, 2406, "UST19"], [2408, 2408, null], [2431, 2431, "UST7"], [2436, 2436, "UST19"],
  [2751, 2751, null], [2752, 2752, "UST19"],
  [3010, 3019, "VST7"], [3030, 3039, "VST19"], [3060, 3067, null], [3070, 3071, null], [3075, 3076, null], [3089, 3089, null],
  [3091, 3091, "VST7"], [3092, 3092, "VST19"], [3106, 3106, "VST19"], [3108, 3108, "VST7"],
  [3110, 3122, null], [3123, 3123, "RC13B_EU"], [3124, 3124, null], [3125, 3126, "RC13B_OTHER"], [3127, 3146, null], [3150, 3154, null],
  [3300, 3309, "VST7"], [3400, 3409, "VST19"], [3420, 3424, "IGE7"], [3425, 3429, "IGE19"], [3430, 3440, null],
  [3505, 3509, null], [3540, 3550, null], [3553, 3553, null], [3560, 3560, null], [3565, 3565, null],
  [3710, 3711, "VST7"], [3720, 3721, "VST19"], [3722, 3727, null], [3731, 3731, "VST7"], [3736, 3736, "VST19"], [3737, 3748, null],
  [3750, 3751, "VST7"], [3760, 3761, "VST19"], [3780, 3781, "VST7"], [3790, 3791, "VST19"], [3792, 3798, null],
  [8100, 8110, null], [8120, 8120, "UST0_AUSFUHR"], [8125, 8125, "UST0_IGL"], [8130, 8165, null], [8191, 8191, null], [8194, 8194, null],
  [8196, 8198, "UST19"], [8300, 8309, "UST7"], [8310, 8319, null], [8335, 8335, null], [8336, 8336, "UST0_IG_LEISTUNG"], [8337, 8337, "UST0_13B"],
  [8338, 8338, "UST0_NICHT_STEUERBAR"], [8339, 8349, null], [8400, 8410, "UST19"], [8449, 8449, null],
  [8514, 8515, null], [8516, 8516, "UST7"], [8519, 8519, "UST19"], [8574, 8575, null], [8576, 8576, "UST7"], [8579, 8579, "UST19"],
  [8591, 8591, "UST7"], [8595, 8595, "UST19"], [8609, 8609, null], [8611, 8611, "UST19"], [8613, 8613, "UST19"], [8625, 8629, null],
  [8630, 8634, "UST7"], [8640, 8644, "UST19"], [8649, 8649, null],
  [8701, 8704, null], [8705, 8705, "UST0_AUSFUHR"], [8706, 8706, null], [8710, 8711, "UST7"], [8720, 8721, "UST19"], [8724, 8724, "UST0_IGL"],
  [8725, 8726, null], [8731, 8731, "UST7"], [8736, 8736, "UST19"], [8738, 8738, null], [8741, 8741, "UST0_13B"], [8742, 8742, "UST0_IG_LEISTUNG"],
  [8743, 8743, "UST0_IGL"], [8746, 8748, null], [8750, 8751, "UST7"], [8760, 8761, "UST19"], [8780, 8781, "UST7"], [8790, 8791, "UST19"],
  [8801, 8806, "UST19"], [8807, 8807, "UST0_AUSFUHR"], [8808, 8808, "UST0_IGL"], [8820, 8826, "UST19"], [8827, 8827, "UST0_AUSFUHR"],
  [8828, 8828, "UST0_IGL"], [8850, 8850, "UST19"], [8851, 8852, null],
  [8910, 8913, "UST19"], [8915, 8917, "UST7"], [8920, 8922, "UST19"], [8925, 8927, "UST19"], [8930, 8931, "UST7"], [8932, 8933, "UST7"],
  [8935, 8937, "UST19"], [8940, 8943, "UST19"], [8945, 8947, "UST7"],
];

const SKR04: readonly Range[] = [
  [1181, 1181, "VST7"], [1184, 1185, null], [1186, 1186, "VST19"],
  [3260, 3260, "UST7"], [3270, 3271, null], [3272, 3272, "UST19"],
  [4100, 4110, null], [4120, 4120, "UST0_AUSFUHR"], [4125, 4125, "UST0_IGL"], [4130, 4160, null], [4186, 4186, "UST19"],
  [4300, 4309, "UST7"], [4310, 4319, null], [4330, 4330, null], [4336, 4336, "UST0_IG_LEISTUNG"], [4337, 4337, "UST0_13B"], [4338, 4338, "UST0_NICHT_STEUERBAR"],
  [4339, 4349, null], [4400, 4410, "UST19"],
  [4564, 4565, null], [4566, 4566, "UST7"], [4569, 4569, "UST19"], [4574, 4575, null], [4576, 4576, "UST7"], [4579, 4579, "UST19"],
  [4610, 4616, "UST7"], [4620, 4626, "UST19"], [4630, 4636, "UST7"], [4640, 4646, "UST19"], [4650, 4656, "UST7"], [4660, 4666, "UST19"],
  [4670, 4676, "UST7"], [4680, 4684, "UST19"], [4686, 4687, "UST19"],
  [4705, 4705, "UST0_AUSFUHR"], [4710, 4711, "UST7"], [4720, 4721, "UST19"], [4723, 4723, null], [4724, 4724, "UST0_IGL"], [4725, 4729, null],
  [4731, 4731, "UST7"], [4736, 4736, "UST19"], [4741, 4741, "UST0_13B"], [4742, 4742, "UST0_IG_LEISTUNG"], [4743, 4743, "UST0_IGL"], [4746, 4748, null],
  [4750, 4751, "UST7"], [4760, 4761, "UST19"], [4780, 4781, "UST7"], [4790, 4791, "UST19"],
  [4834, 4834, null], [4836, 4836, "UST19"], [4844, 4844, "UST0_AUSFUHR"], [4845, 4845, "UST19"], [4848, 4848, "UST0_IGL"],
  [4865, 4865, "UST19"], [4866, 4867, null], [4941, 4941, "UST7"], [4945, 4945, "UST19"], [4947, 4947, "UST19"],
  [5300, 5309, "VST7"], [5400, 5409, "VST19"], [5420, 5424, "IGE7"], [5425, 5429, "IGE19"], [5430, 5440, null],
  [5505, 5509, null], [5540, 5550, null], [5560, 5560, null], [5565, 5565, null],
  [5710, 5711, "VST7"], [5720, 5721, "VST19"], [5722, 5727, null], [5731, 5731, "VST7"], [5736, 5736, "VST19"], [5746, 5748, null],
  [5750, 5751, "VST7"], [5760, 5761, "VST19"], [5780, 5781, "VST7"], [5790, 5791, "VST19"],
  [5910, 5921, null], [5923, 5923, "RC13B_EU"], [5925, 5926, "RC13B_OTHER"], [5930, 5951, null],
  [6281, 6281, "UST7"], [6285, 6285, null], [6286, 6286, "UST19"], [6287, 6287, null],
  [6884, 6884, "UST0_AUSFUHR"], [6885, 6885, "UST19"], [6888, 6888, "UST0_IGL"],
  [6931, 6931, "UST7"], [6932, 6935, null], [6936, 6936, "UST19"], [6937, 6939, null],
];

/** `undefined` = keine Automatik; sonst der gleichwertige Steuerschlüssel (`null` = Automatik ohne Entsprechung). */
export function datevAutomaticCode(chart: AccountingChart, account: number): TaxCodeValue | null | undefined {
  return (chart === "SKR03" ? SKR03 : SKR04).find(([from, to]) => account >= from && account <= to)?.[2];
}
