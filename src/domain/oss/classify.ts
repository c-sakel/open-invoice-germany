/**
 * One-Stop-Shop (§ 18j UStG, rein): Gehört ein Umsatz in die OSS-Meldung, ist es ein deutscher Umsatz oder muss ein Mensch entscheiden?
 *
 * - Käufer: Privatkunde (ohne USt-IdNr.) in einem anderen EU-Land (`isOssBuyer`), Regelbesteuerung, Kategorie S, Satz über 0.
 * - Ab dem eingestellten Leistungstag (gleiche Tagesregel wie Schwelle und Kurs: `fxStichtag`) ist das ein OSS-Umsatz, auch bei
 *   19 %, wenn 19 % der Regelsatz des Landes ist (Zypern).
 * - 19 % bzw. 7 %, obwohl das nicht der Regelsatz des Landes ist: Entweder ist die deutsche Steuer richtig (Leistung mit Ort in Deutschland,
 *   z. B. Beratung oder Abholung) oder der Shop hat den falschen Satz berechnet. Das steht nicht auf der Rechnung und wird nie geraten.
 * - Ohne Einstellung oder vor dem Beginn: 19 % und 7 % bleiben deutsche Steuer; jeder andere Satz ist ohne OSS nicht buchbar.
 * - Gutschrift und Storno folgen ihrer Rechnung (deren Käufer, Leistungstag, Positionen und Entscheidung).
 */
import { berlinDateKey } from "@/lib/berlin-time";
import { fxStichtag } from "@/domain/fx/pick-rate";
import { isOssBuyer } from "@/domain/reporting/oss-calc";
import { rateToBasisPoints, standardRateBasisPoints } from "./standard-rates";

export const OSS_KINDS = ["SERVICE", "GOODS"] as const;
/** Sonstige Leistung oder Lieferung (getrennte Konten und Zeilen der Meldung). */
export type OssKind = (typeof OSS_KINDS)[number];
export const OSS_KIND_LABEL: Readonly<Record<OssKind, string>> = { SERVICE: "Dienstleistungen", GOODS: "Waren" };

export const OSS_DECISIONS = ["DOMESTIC", "OSS"] as const;
export type OssDecision = (typeof OSS_DECISIONS)[number];

export interface OssConfig {
  /** Erster Leistungstag im One-Stop-Shop; null = keine Teilnahme. */
  since: Date | null;
  defaultKind: OssKind;
}

/** Beleg, soweit die Einordnung ihn braucht; bei Gutschriften die Angaben der ursprünglichen Rechnung. */
export interface OssSource {
  taxScheme: string;
  buyer: { countryCode: string; vatId: string | null } | null;
  issueDate: Date;
  deliveryDate: Date | null;
  deliveryEnd: Date | null;
  lines: readonly { lineType: string; taxCategory: string; taxRate: number; lineNetCents: number; ossCategory: string | null }[];
  decision: OssDecision | null;
}

/** OSS = in die Meldung; DOMESTIC = wie bisher; NOT_SET = Satz nur mit OSS möglich; CHECK_RATE = Mensch entscheidet. */
export type OssVerdict = "OSS" | "DOMESTIC" | "NOT_SET" | "CHECK_RATE";

const GERMAN_RATES: ReadonlySet<number> = new Set([1900, 700]);

export function isOssActiveOn(config: Pick<OssConfig, "since">, supplyDay: Date): boolean {
  return config.since !== null && berlinDateKey(supplyDay) >= berlinDateKey(config.since);
}

export function ossVerdict(source: OssSource, taxCategory: string, taxRate: number, config: Pick<OssConfig, "since">): OssVerdict {
  if (source.taxScheme !== "REGULAR" || taxCategory !== "S" || taxRate <= 0 || !isOssBuyer(source.buyer)) return "DOMESTIC";
  const rate = rateToBasisPoints(taxRate);
  const german = GERMAN_RATES.has(rate);
  const day = fxStichtag(source);
  if (!isOssActiveOn(config, day)) return german ? "DOMESTIC" : "NOT_SET";
  if (!german || standardRateBasisPoints(source.buyer!.countryCode, day) === rate) return "OSS";
  return source.decision ?? "CHECK_RATE";
}

/** Gewichte Lieferung/Leistung eines Steuersatzes aus den Positionen; ohne Angabe gilt die Voreinstellung der Firma. */
export function ossKindWeights(source: Pick<OssSource, "lines">, taxCategory: string, taxRate: number, defaultKind: OssKind): Record<OssKind, number> {
  const sum: Record<OssKind, number> = { SERVICE: 0, GOODS: 0 };
  for (const l of source.lines) {
    if (l.lineType !== "ITEM" || l.taxCategory !== taxCategory || Number(l.taxRate) !== Number(taxRate)) continue;
    sum[l.ossCategory === "GOODS_DISTANCE" ? "GOODS" : l.ossCategory === "ELECTRONIC_SERVICE" ? "SERVICE" : defaultKind] += l.lineNetCents;
  }
  if (sum.SERVICE === 0 && sum.GOODS === 0) return { SERVICE: defaultKind === "SERVICE" ? 1 : 0, GOODS: defaultKind === "GOODS" ? 1 : 0 };
  if (sum.SERVICE >= 0 && sum.GOODS >= 0) return sum;
  // Abzugspositionen kehren das Vorzeichen einer Art um: nicht sinnvoll teilbar, ganz zur größeren Art.
  return Math.abs(sum.GOODS) > Math.abs(sum.SERVICE) ? { SERVICE: 0, GOODS: 1 } : { SERVICE: 1, GOODS: 0 };
}

export interface OssPart {
  kind: OssKind;
  netCents: number;
  taxCents: number;
}

/** Teilt Netto und Steuer einer Steuergruppe centgenau auf Lieferungen und sonstige Leistungen auf (Vorzeichen bleibt erhalten). */
export function splitOssAmounts(weights: Readonly<Record<OssKind, number>>, netCents: number, taxCents: number): OssPart[] {
  const total = weights.SERVICE + weights.GOODS;
  const serviceOf = (cents: number): number => {
    if (weights.GOODS === 0) return cents;
    if (weights.SERVICE === 0) return 0;
    const abs = BigInt(Math.abs(cents));
    const part = Number((abs * BigInt(weights.SERVICE) * BigInt(2) + BigInt(total)) / (BigInt(2) * BigInt(total)));
    return cents < 0 ? -part : part;
  };
  const net = serviceOf(netCents);
  const tax = serviceOf(taxCents);
  const parts: OssPart[] = [
    { kind: "SERVICE", netCents: net, taxCents: tax },
    { kind: "GOODS", netCents: netCents - net, taxCents: taxCents - tax },
  ];
  return parts.filter((p) => p.netCents !== 0 || p.taxCents !== 0);
}
