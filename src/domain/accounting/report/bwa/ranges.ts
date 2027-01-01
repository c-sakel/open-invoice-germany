/**
 * Zuordnung der Erfolgskonten zu den Zeilen der BWA (kurzfristige Erfolgsrechnung) und der Gewinn- und Verlustrechnung
 * (§ 275 Abs. 2 HGB, Gesamtkostenverfahren) als Datentabelle je Kontenrahmen. Rein, ohne Datenbank.
 *
 * Quellen
 * - BWA SKR03: Kontenbereiche der verbreiteten BWA-Form 01 laut Kontenrahmenbeschreibung SKR 03 (DATEV, Art.-Nr. 11244,
 *   Stand 02/2011, Abschnitt 4.1). BWA SKR04: Kontenrahmenbeschreibung SKR 04 (DATEV, Ausgabe 2008), gleicher Aufbau.
 * - GuV: Posten je Konto laut Open-Source-Datensatz l10n_de (Release 17.0, SKR03 und SKR04, Merkmal „pl“), zu Bereichen
 *   zusammengefasst; die Unterposten a) und b) nach den Kontenbezeichnungen. Aufbau der Posten: § 275 Abs. 2 HGB.
 *
 * Regeln
 * - Ein Konto steht in höchstens einer Zeile; die Bereiche einer Tabelle überschneiden sich nicht (Test).
 * - Nicht belegte Bereiche fehlen absichtlich (nie raten). Ein Erfolgskonto ohne Zeile erscheint im Bericht sichtbar unter
 *   „Noch nicht zugeordnet“ und zählt im Ergebnis mit, sonst würde das Ergebnis nicht zu Summen und Salden passen.
 * - Längere Sachkonten (mehr als vier Stellen) hängen Stellen hinten an (84001 gehört zu 8400); es zählen die ersten vier.
 */
import type { AccountingChart } from "@/schemas/accounting";

export type BwaLineKey =
  | "umsatz"
  | "bestand"
  | "eigenleistung"
  | "material"
  | "sonst_erloese"
  | "personal"
  | "raum"
  | "betr_steuern"
  | "versicherung"
  | "besondere"
  | "kfz"
  | "werbung_reise"
  | "warenabgabe"
  | "abschreibung"
  | "reparatur"
  | "sonst_kosten"
  | "zinsaufwand"
  | "neutral_aufwand"
  | "zinsertrag"
  | "neutral_ertrag"
  | "kalk"
  | "steuern";

export type GuvLineKey =
  | "1"
  | "2"
  | "3"
  | "4"
  | "5a"
  | "5b"
  | "6a"
  | "6b"
  | "7a"
  | "7b"
  | "8"
  | "9"
  | "10"
  | "11"
  | "12"
  | "13"
  | "14"
  | "16";

/** Kontenbereich von bis (einschließlich) und seine Zeile. */
export type AccountRange<K extends string> = readonly [from: number, to: number, line: K];

const BWA_SKR03: readonly AccountRange<BwaLineKey>[] = [
  [2000, 2099, "neutral_aufwand"],
  [2100, 2149, "zinsaufwand"],
  [2150, 2169, "sonst_kosten"],
  [2170, 2199, "neutral_aufwand"],
  [2200, 2284, "steuern"],
  [2285, 2299, "betr_steuern"],
  [2300, 2314, "neutral_aufwand"],
  [2315, 2319, "neutral_ertrag"],
  [2320, 2374, "neutral_aufwand"],
  [2375, 2379, "betr_steuern"],
  [2380, 2399, "neutral_aufwand"],
  [2400, 2449, "abschreibung"],
  [2450, 2479, "neutral_aufwand"],
  [2490, 2494, "neutral_aufwand"],
  [2500, 2599, "neutral_ertrag"],
  [2600, 2659, "zinsertrag"],
  [2660, 2669, "sonst_erloese"],
  [2670, 2699, "zinsertrag"],
  [2700, 2744, "neutral_ertrag"],
  [2746, 2794, "neutral_ertrag"],
  [2890, 2899, "kalk"],
  [2900, 2999, "neutral_aufwand"],
  [3000, 3969, "material"],
  [4000, 4099, "material"],
  [4100, 4138, "personal"],
  [4139, 4139, "sonst_kosten"],
  [4140, 4199, "personal"],
  [4200, 4299, "raum"],
  [4300, 4319, "sonst_kosten"],
  [4320, 4339, "steuern"],
  [4340, 4359, "betr_steuern"],
  [4360, 4399, "versicherung"],
  [4400, 4499, "besondere"],
  [4500, 4509, "kfz"],
  [4510, 4519, "betr_steuern"],
  [4520, 4599, "kfz"],
  [4600, 4699, "werbung_reise"],
  [4700, 4799, "warenabgabe"],
  [4800, 4809, "reparatur"],
  [4810, 4814, "sonst_kosten"],
  [4815, 4899, "abschreibung"],
  [4900, 4989, "sonst_kosten"],
  [4990, 4990, "personal"],
  [4991, 4991, "raum"],
  [4992, 4992, "sonst_kosten"],
  [4993, 4993, "abschreibung"],
  [4994, 4994, "sonst_kosten"],
  [4995, 4995, "personal"],
  [4996, 4999, "sonst_kosten"],
  [8000, 8195, "umsatz"],
  [8196, 8199, "sonst_erloese"],
  [8200, 8519, "umsatz"],
  [8520, 8590, "sonst_erloese"],
  [8591, 8599, "material"],
  [8600, 8649, "sonst_erloese"],
  [8650, 8699, "zinsertrag"],
  [8700, 8799, "umsatz"],
  [8800, 8819, "neutral_aufwand"],
  [8820, 8899, "neutral_ertrag"],
  [8900, 8905, "material"],
  [8906, 8909, "sonst_erloese"],
  [8910, 8917, "material"],
  [8918, 8918, "sonst_erloese"],
  [8919, 8919, "material"],
  [8920, 8939, "sonst_erloese"],
  [8940, 8947, "material"],
  [8948, 8948, "sonst_erloese"],
  [8949, 8949, "material"],
  [8950, 8959, "umsatz"],
  [8960, 8989, "bestand"],
  [8990, 8999, "eigenleistung"],
];

const BWA_SKR04: readonly AccountRange<BwaLineKey>[] = [
  [4000, 4185, "umsatz"],
  [4186, 4199, "sonst_erloese"],
  [4200, 4509, "umsatz"],
  [4510, 4559, "sonst_erloese"],
  [4560, 4569, "umsatz"],
  [4570, 4599, "sonst_erloese"],
  [4600, 4629, "material"],
  [4630, 4669, "sonst_erloese"],
  [4670, 4685, "material"],
  [4686, 4689, "sonst_erloese"],
  [4690, 4799, "umsatz"],
  [4800, 4819, "bestand"],
  [4820, 4829, "eigenleistung"],
  [4830, 4836, "sonst_erloese"],
  [4837, 4839, "neutral_ertrag"],
  [4840, 4843, "sonst_erloese"],
  [4844, 4939, "neutral_ertrag"],
  [4940, 4940, "sonst_erloese"],
  [4941, 4945, "material"],
  [4946, 4959, "sonst_erloese"],
  [4960, 4999, "neutral_ertrag"],
  [5000, 5999, "material"],
  [6000, 6199, "personal"],
  [6200, 6299, "abschreibung"],
  [6300, 6304, "sonst_kosten"],
  [6305, 6351, "raum"],
  [6352, 6399, "neutral_aufwand"],
  [6400, 6439, "versicherung"],
  [6440, 6449, "sonst_kosten"],
  [6450, 6497, "reparatur"],
  [6498, 6499, "sonst_kosten"],
  [6500, 6599, "kfz"],
  [6600, 6699, "werbung_reise"],
  [6700, 6799, "warenabgabe"],
  [6800, 6874, "sonst_kosten"],
  [6875, 6879, "neutral_aufwand"],
  [6880, 6883, "sonst_kosten"],
  [6884, 6909, "neutral_aufwand"],
  [6910, 6915, "abschreibung"],
  [6916, 6929, "neutral_aufwand"],
  [6930, 6959, "abschreibung"],
  [6960, 6969, "neutral_aufwand"],
  [6970, 6971, "personal"],
  [6974, 6975, "sonst_kosten"],
  [6976, 6977, "abschreibung"],
  [6978, 6978, "sonst_kosten"],
  [6979, 6979, "personal"],
  [6980, 6989, "kalk"],
  [6990, 6999, "sonst_kosten"],
  [7000, 7189, "zinsertrag"],
  [7190, 7199, "neutral_ertrag"],
  [7200, 7299, "abschreibung"],
  [7300, 7389, "zinsaufwand"],
  [7390, 7399, "neutral_aufwand"],
  [7400, 7499, "neutral_ertrag"],
  [7500, 7599, "neutral_aufwand"],
  [7600, 7649, "steuern"],
  [7650, 7699, "betr_steuern"],
  [7800, 7899, "besondere"],
];

const GUV_SKR03: readonly AccountRange<GuvLineKey>[] = [
  [2000, 2099, "8"],
  [2100, 2149, "13"],
  [2150, 2199, "8"],
  [2200, 2259, "14"],
  [2280, 2284, "14"],
  [2285, 2299, "16"],
  [2300, 2314, "8"],
  [2315, 2319, "4"],
  [2320, 2374, "8"],
  [2375, 2379, "16"],
  [2380, 2501, "8"],
  [2504, 2599, "4"],
  [2600, 2619, "9"],
  [2620, 2649, "10"],
  [2650, 2659, "11"],
  [2660, 2669, "4"],
  [2670, 2699, "11"],
  [2700, 2799, "4"],
  [3000, 3099, "5a"],
  [3100, 3199, "5b"],
  [3200, 3969, "5a"],
  [4000, 4099, "5a"],
  [4100, 4129, "6a"],
  [4130, 4138, "6b"],
  [4139, 4139, "8"],
  [4140, 4144, "6b"],
  [4145, 4159, "6a"],
  [4160, 4169, "6b"],
  [4170, 4199, "6a"],
  [4200, 4319, "8"],
  [4320, 4339, "14"],
  [4340, 4359, "16"],
  [4360, 4509, "8"],
  [4510, 4519, "16"],
  [4520, 4631, "8"],
  [4632, 4633, "16"],
  [4634, 4814, "8"],
  [4815, 4865, "7a"],
  [4866, 4879, "12"],
  [4880, 4899, "7b"],
  [4900, 4999, "8"],
  [8000, 8589, "1"],
  [8590, 8649, "4"],
  [8650, 8699, "11"],
  [8700, 8799, "1"],
  [8800, 8819, "8"],
  [8820, 8899, "4"],
  [8900, 8919, "1"],
  [8920, 8939, "4"],
  [8940, 8959, "1"],
  [8960, 8989, "2"],
  [8990, 8999, "3"],
];

const GUV_SKR04: readonly AccountRange<GuvLineKey>[] = [
  [4000, 4569, "1"],
  [4570, 4599, "4"],
  [4600, 4629, "1"],
  [4630, 4669, "4"],
  [4670, 4685, "1"],
  [4686, 4689, "4"],
  [4690, 4799, "1"],
  [4800, 4819, "2"],
  [4820, 4829, "3"],
  [4830, 4999, "4"],
  [5000, 5899, "5a"],
  [5900, 5999, "5b"],
  [6000, 6099, "6a"],
  [6100, 6199, "6b"],
  [6200, 6269, "7a"],
  [6270, 6299, "7b"],
  [6300, 6999, "8"],
  [7000, 7009, "9"],
  [7010, 7019, "10"],
  [7020, 7029, "11"],
  [7030, 7039, "10"],
  [7100, 7189, "11"],
  [7190, 7199, "4"],
  [7200, 7299, "12"],
  [7300, 7322, "13"],
  [7323, 7324, "12"],
  [7325, 7389, "13"],
  [7390, 7399, "8"],
  [7400, 7499, "4"],
  [7500, 7599, "8"],
  [7600, 7649, "14"],
  [7650, 7699, "16"],
];

export const BWA_RANGES: Readonly<Record<AccountingChart, readonly AccountRange<BwaLineKey>[]>> = { SKR03: BWA_SKR03, SKR04: BWA_SKR04 };
export const GUV_RANGES: Readonly<Record<AccountingChart, readonly AccountRange<GuvLineKey>[]>> = { SKR03: GUV_SKR03, SKR04: GUV_SKR04 };

/** Die ersten vier Stellen eines längeren Sachkontos. */
function fourDigits(account: number): number {
  let n = account;
  while (n > 9999) n = Math.floor(n / 10);
  return n;
}

function lineFor<K extends string>(ranges: readonly AccountRange<K>[], raw: number): K | null {
  const account = fourDigits(raw);
  for (const [from, to, line] of ranges) if (account >= from && account <= to) return line;
  return null;
}

/** Zeile der BWA; null = nicht zugeordnet (wird im Bericht ausgewiesen). */
export const bwaLineOf = (chart: AccountingChart, account: number): BwaLineKey | null => lineFor(BWA_RANGES[chart], account);
/** Posten der GuV; null = nicht zugeordnet (wird im Bericht ausgewiesen). */
export const guvLineOf = (chart: AccountingChart, account: number): GuvLineKey | null => lineFor(GUV_RANGES[chart], account);
