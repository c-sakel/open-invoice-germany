/**
 * Sätze in Alltagssprache über der BWA („Im Dezember 2026 blieben dir …“). Rein, ohne Datenbank: nur aus den Zahlen der BWA,
 * nie eine Bewertung oder Empfehlung. Ohne Vergleich im Vorjahr entfällt der Vergleichssatz.
 */
import { formatCents } from "@/lib/money";
import type { BwaReport } from "./bwa";
import { inPeriod, periodMonths, resultPeriodLabel } from "./period";

type Input = Pick<BwaReport, "year" | "period" | "rows" | "totals" | "comparable">;

export function bwaSentences(r: Input): string[] {
  const out: string[] = [];
  const row = (key: string) => r.rows.find((x) => x.key === key);
  const result = r.totals.resultCents;
  const revenue = r.totals.revenueCents;
  const empty = r.rows.every((x) => x.period.cents === 0);
  const when = inPeriod(r.period, r.year);
  if (empty) return [`${when} ist noch nichts gebucht.`];

  out.push(
    result > 0
      ? `${when} blieben dir nach allen gebuchten Kosten ${formatCents(result)}.`
      : result < 0
        ? `${when} waren die Kosten um ${formatCents(-result)} höher als die Einnahmen.`
        : `${when} haben sich Einnahmen und Kosten genau ausgeglichen.`,
  );

  const deviation = row("ergebnis")?.period.deviationCents ?? null;
  if (deviation !== null) {
    const then = resultPeriodLabel(r.period, r.year - 1);
    if (deviation === 0) out.push(`Das ist genauso viel wie im ${then}.`);
    // Bei einem Verlust wäre „Das sind … weniger“ doppeldeutig (weniger Verlust oder weniger Ergebnis).
    else if (result <= 0) out.push(`Das Ergebnis ist um ${formatCents(Math.abs(deviation))} ${deviation > 0 ? "besser" : "schlechter"} als im ${then}.`);
    else out.push(`Das sind ${formatCents(Math.abs(deviation))} ${deviation > 0 ? "mehr" : "weniger"} als im ${then}.`);
  }

  if (revenue > 0 && result > 0 && result <= revenue) out.push(`Von 100 € Leistung bleiben dir ${formatCents(Math.round((result * 10_000) / revenue))}.`);

  const costs = r.rows.filter((x) => x.type === "LINE" && x.cost && x.key !== "steuern" && x.period.cents > 0).sort((a, b) => b.period.cents - a.period.cents);
  if (costs[0]) out.push(`Am meisten hast du für „${costs[0].label}“ ausgegeben: ${formatCents(costs[0].period.cents)}.`);

  const { from } = periodMonths(r.period);
  if (from > 1) {
    const cum = r.totals.cumulativeResultCents;
    out.push(cum >= 0 ? `Seit Jahresbeginn sind es ${formatCents(cum)} Gewinn.` : `Seit Jahresbeginn sind es ${formatCents(-cum)} Verlust.`);
  }
  return out;
}
