/**
 * Luecken und Doppelte in Nummernkreisen (GoBD Rz. 36-44; § 14 Abs. 4 Nr. 4 UStG: einmalig und fortlaufend). Rein, ohne
 * Datenbank.
 *
 * Ein Kreis ist ein Muster mit Praefix, bei jaehrlichem Neubeginn je Jahr. Ein Kreis darf mitten drin beginnen (z. B. aus einem
 * frueheren Programm fortgefuehrt): gezaehlt wird ab der kleinsten vorhandenen Nummer. Nummern, die zu keinem bekannten Muster
 * passen, gelten als uebernommen und werden nur auf Doppelte geprueft. Wer den Zaehler in den Einstellungen vorstellt, hat die
 * uebersprungenen Nummern dort protokolliert; sie gelten als erklaert.
 */
import { formatDocumentNumber } from "@/domain/numbering";

export interface NumberPatternSpec {
  pattern: string;
  prefix: string;
  /** Jaehrlicher Neubeginn. */
  yearly: boolean;
}

export interface NumberCounter extends NumberPatternSpec {
  /** 0 = fortlaufend ueber die Jahre. */
  year: number;
  currentValue: number;
  seqPadding: number;
  /** Vergibt gerade Nummern (nicht durch eine Umstellung abgeloest). */
  active: boolean;
}

export interface Interval {
  from: number;
  to: number;
}

export interface GapExplanation extends Interval {
  seriesKey: string;
}

export interface SeriesInput {
  numbers: readonly string[];
  patterns: readonly NumberPatternSpec[];
  /** Zaehlerstaende der Nummernkreise (auch ruhende). */
  counters: readonly NumberCounter[];
  /** Vorgestellte Zaehler: uebersprungene Nummern samt Jahr (0 = fortlaufend). */
  jumps: readonly (Interval & { year: number })[];
  explanations: readonly GapExplanation[];
}

export interface NumberGap extends Interval {
  seriesKey: string;
  fromNumber: string;
  toNumber: string;
  count: number;
}

export interface SeriesResult {
  /** Offene Luecken. */
  gaps: NumberGap[];
  /** Vom Inhaber oder durch einen vorgestellten Zaehler erklaerte Luecken (Zahl der Nummern). */
  explained: number;
  duplicates: { number: string; times: number }[];
  /** Nummern ohne bekanntes Muster. */
  foreign: number;
}

const esc = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

interface Matcher extends NumberPatternSpec {
  key: string;
  re: RegExp;
  hasYear: boolean;
}

/** Muster als Regel zum Zuruecklesen; null, wenn das Muster keine laufende Nummer hat. */
function matcherOf(p: NumberPatternSpec): Matcher | null {
  let yearSeen = false;
  let seqSeen = false;
  const body = p.pattern
    .split(/(\{[A-Z]+(?::\d+)?\})/)
    .map((part) => {
      if (part === "{PREFIX}") return esc(p.prefix);
      if (part === "{YYYY}") {
        if (yearSeen) return "\\d{4}";
        yearSeen = true;
        return "(?<y>\\d{4})";
      }
      if (part === "{YY}") {
        if (yearSeen) return "\\d{2}";
        yearSeen = true;
        return "(?<y>\\d{2})";
      }
      if (part === "{MM}" || part === "{DD}") return "\\d{2}";
      if (/^\{SEQ(:\d+)?\}$/.test(part)) {
        if (seqSeen) return "\\d+";
        seqSeen = true;
        return "(?<s>\\d+)";
      }
      return esc(part);
    })
    .join("");
  return seqSeen ? { pattern: p.pattern, prefix: p.prefix, yearly: p.yearly, key: `${p.prefix}|${p.pattern}`, re: new RegExp(`^${body}$`), hasYear: yearSeen } : null;
}

/** `interval` ohne die Teile, die `covers` abdecken. */
export function subtract(interval: Interval, covers: readonly Interval[]): Interval[] {
  let rest: Interval[] = [interval];
  for (const c of covers) {
    rest = rest.flatMap((r) => {
      if (c.to < r.from || c.from > r.to) return [r];
      const out: Interval[] = [];
      if (c.from > r.from) out.push({ from: r.from, to: c.from - 1 });
      if (c.to < r.to) out.push({ from: c.to + 1, to: r.to });
      return out;
    });
  }
  return rest;
}

interface Series {
  key: string;
  year: number;
  matcher: Matcher;
  /** Laufende Nummer -> Belegnummer. */
  seqs: Map<number, string>;
}

/** Nachbarnummer: letzte Ziffernfolge von `near` durch `seq` ersetzt (so steht die fehlende Nummer wie auf dem Beleg da). */
function numberLike(near: string, nearSeq: number, seq: number): string {
  const old = String(nearSeq);
  const at = near.lastIndexOf(old);
  if (at < 0) return String(seq);
  let start = at;
  while (start > 0 && near[start - 1] === "0") start--;
  return near.slice(0, start) + String(seq).padStart(at + old.length - start, "0") + near.slice(at + old.length);
}

export function analyzeSeries(input: SeriesInput): SeriesResult {
  const times = new Map<string, number>();
  for (const n of input.numbers) times.set(n, (times.get(n) ?? 0) + 1);
  const duplicates = [...times].filter(([, n]) => n > 1).map(([number, n]) => ({ number, times: n }));

  const keyOf = (p: NumberPatternSpec): string => `${p.prefix}|${p.pattern}`;
  const matchers = new Map<string, Matcher>();
  for (const p of [...input.counters, ...input.patterns]) {
    const m = matchers.has(keyOf(p)) ? null : matcherOf(p);
    if (m !== null) matchers.set(m.key, m);
  }
  // Der vergebende Kreis entscheidet; fuer abgeloeste Muster das Protokoll der Einstellungen.
  const isContinuous = (key: string): boolean => {
    const own = input.counters.filter((c) => keyOf(c) === key);
    const active = own.filter((c) => c.active);
    if (active.length > 0) return active.every((c) => c.year === 0);
    return [...own, ...input.patterns.filter((p) => keyOf(p) === key)].some((p) => !p.yearly);
  };

  const byPattern = new Map<string, { matcher: Matcher; years: Map<number, Map<number, string>> }>();
  let foreign = 0;
  for (const number of times.keys()) {
    let hit = false;
    for (const m of matchers.values()) {
      const groups = m.re.exec(number)?.groups;
      const seq = Number(groups?.s);
      if (!groups || !Number.isSafeInteger(seq)) continue;
      const y = groups.y === undefined ? 0 : groups.y.length === 2 ? 2000 + Number(groups.y) : Number(groups.y);
      // Vier Ziffern, die kein Jahr sein koennen: gehoert zu einem anderen Muster.
      if (groups.y !== undefined && (y < 1990 || y > 2200)) continue;
      const p = byPattern.get(m.key) ?? { matcher: m, years: new Map<number, Map<number, string>>() };
      const seqs = p.years.get(y) ?? new Map<number, string>();
      seqs.set(seq, number);
      p.years.set(y, seqs);
      byPattern.set(m.key, p);
      hit = true;
      break;
    }
    if (!hit) foreign++;
  }

  const series: Series[] = [];
  for (const [key, p] of byPattern) {
    const years = [...p.years].sort(([a], [b]) => a - b);
    // Fortlaufend ueber die Jahre nur, wenn die Nummern das auch hergeben (sonst wurde der Kreis umgestellt).
    const rising = years.every(([, seqs], i) => i === 0 || Math.min(...seqs.keys()) > Math.max(...years[i - 1][1].keys()));
    if (p.matcher.hasYear && !(isContinuous(key) && rising)) {
      for (const [year, seqs] of years) series.push({ key: `${key}|${year}`, year, matcher: p.matcher, seqs });
    } else {
      series.push({ key: `${key}|0`, year: 0, matcher: p.matcher, seqs: new Map(years.flatMap(([, seqs]) => [...seqs])) });
    }
  }

  const gaps: NumberGap[] = [];
  let explained = 0;
  const report = (seriesKey: string, year: number, found: readonly Interval[], numberOf: (seq: number) => string): void => {
    const covers = [...input.jumps.filter((j) => year === 0 || j.year === 0 || j.year === year), ...input.explanations.filter((e) => e.seriesKey === seriesKey)];
    for (const f of found) {
      const open = subtract(f, covers);
      explained += f.to - f.from + 1 - open.reduce((sum, o) => sum + o.to - o.from + 1, 0);
      for (const o of open) gaps.push({ seriesKey, ...o, fromNumber: numberOf(o.from), toNumber: numberOf(o.to), count: o.to - o.from + 1 });
    }
  };
  for (const s of series) {
    const sorted = [...s.seqs.keys()].sort((a, b) => a - b);
    const last = sorted[sorted.length - 1];
    const counter = input.counters.find((c) => keyOf(c) === s.matcher.key && c.year === s.year);
    const found: Interval[] = [];
    // Hat das Programm den Kreis schon im Vorjahr gefuehrt, beginnt er im neuen Jahr bei 1.
    if (counter && s.year !== 0 && sorted[0] > 1 && series.some((o) => o.matcher === s.matcher && o.year === s.year - 1)) found.push({ from: 1, to: sorted[0] - 1 });
    for (let i = 1; i < sorted.length; i++) if (sorted[i] > sorted[i - 1] + 1) found.push({ from: sorted[i - 1] + 1, to: sorted[i] - 1 });
    // Der Zaehler steht weiter als die hoechste vorhandene Nummer.
    if (counter && counter.currentValue > last) found.push({ from: last + 1, to: counter.currentValue });
    report(s.key, s.year, found, (seq) => {
      const nearSeq = sorted.filter((n) => n < seq).at(-1) ?? sorted[0];
      return numberLike(s.seqs.get(nearSeq) ?? "", nearSeq, seq);
    });
  }
  // Ein Zaehler hat Nummern vergeben, aber kein einziger Beleg ist da.
  for (const c of input.counters) {
    if (c.currentValue === 0 || series.some((s) => s.matcher.key === keyOf(c) && (c.year === 0 || s.year === c.year || s.year === 0))) continue;
    const ctx = { prefix: c.prefix, padding: c.seqPadding, year: c.year, month: 1, day: 1 };
    report(`${keyOf(c)}|${c.year}`, c.year, [{ from: 1, to: c.currentValue }], (seq) => formatDocumentNumber(c.pattern, { ...ctx, seq }));
  }
  return { gaps, explained, duplicates, foreign };
}
