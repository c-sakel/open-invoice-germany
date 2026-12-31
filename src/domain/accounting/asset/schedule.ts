/**
 * AfA-Rechenkern (rein): lineare Abschreibung monatsgenau, Altbestand, Abgang, Buchwert und AVEÜR-Gruppensummen.
 * Geld Integer-Cent. Die kumulierte AfA bis Monat m ist `mulDivRoundHalfUp(Basis, Monate, Nutzungsmonate)`;
 * je Jahr gilt die Differenz der kumulierten Werte, daher ist die Summe über die Nutzungsdauer exakt die Basis
 * (Erinnerungswert 0, Rest im letzten Monat).
 */
import { berlinYear } from "@/lib/berlin-time";
import { mulDivRoundHalfUp } from "@/lib/money";
import { MAX_JOURNAL_CENTS } from "@/domain/accounting/constants";
import { AccountingError } from "@/domain/accounting/errors";
import { ASSET_GROUPS, type AssetGroup } from "@/schemas/accounting-report";

export interface YearMonth {
  year: number;
  /** 1 bis 12 */
  month: number;
}

export interface YearAmount {
  year: number;
  amountCents: number;
}

export interface DepreciationSchedule {
  /** Anschaffungskosten (linear) bzw. Restbuchwert bei Übernahme (Altbestand). */
  basisCents: number;
  start: YearMonth;
  months: number;
  years: YearAmount[];
}

function monthIndex(ym: YearMonth): number {
  if (!Number.isInteger(ym.year) || !Number.isInteger(ym.month) || ym.month < 1 || ym.month > 12) {
    throw new RangeError(`Ungültiger Monat: ${ym.year}-${ym.month}`);
  }
  return ym.year * 12 + (ym.month - 1);
}

function assertPositiveInt(value: number, label: string): void {
  if (!Number.isSafeInteger(value) || value < 1) throw new RangeError(`${label} muss eine positive ganze Zahl sein: ${value}`);
}

/** Kumulierte AfA einschließlich des Monats mit Index `throughIdx`. */
function cumulative(basis: number, startIdx: number, months: number, throughIdx: number): number {
  const elapsed = Math.min(months, Math.max(0, throughIdx - startIdx + 1));
  return mulDivRoundHalfUp(basis, elapsed, months);
}

function build(basisCents: number, start: YearMonth, months: number): DepreciationSchedule {
  assertPositiveInt(basisCents, "Betrag");
  if (basisCents > MAX_JOURNAL_CENTS) throw new RangeError(`Betrag über der Grenze von ${MAX_JOURNAL_CENTS} Cent: ${basisCents}`);
  assertPositiveInt(months, "Monate");
  const startIdx = monthIndex(start);
  const lastIdx = startIdx + months - 1;
  const years: YearAmount[] = [];
  let before = 0;
  for (let year = start.year; year <= Math.floor(lastIdx / 12); year++) {
    const upTo = cumulative(basisCents, startIdx, months, year * 12 + 11);
    years.push({ year, amountCents: upTo - before });
    before = upTo;
  }
  return { basisCents, start, months, years };
}

/** Lineare AfA ab Anschaffungsmonat (zählt voll) über die Nutzungsdauer. */
export function linearSchedule(input: { costCents: number; startMonth: YearMonth; usefulLifeMonths: number }): DepreciationSchedule {
  return build(input.costCents, input.startMonth, input.usefulLifeMonths);
}

/** Altbestand: Restbuchwert zu Beginn des Übernahmemonats, gleichmäßig über die Restmonate ab diesem Monat. */
export function openingSchedule(input: { bookValueCents: number; startMonth: YearMonth; remainingMonths: number }): DepreciationSchedule {
  return build(input.bookValueCents, input.startMonth, input.remainingMonths);
}

export interface DisposalAfa {
  /** AfA je Jahr bis einschließlich Abgangsjahr (Abgangsjahr zeitanteilig bis einschließlich Abgangsmonat). */
  years: YearAmount[];
  afaTotalCents: number;
  /** Restbuchwert zum Abgang (geht als Abgang aus dem Anlagekonto). */
  bookValueCents: number;
}

/** Zeitanteilige AfA bis einschließlich Abgangsmonat und Restbuchwert. Abgang vor dem Startmonat ist ein Zustandsfehler. */
export function disposalAfa(schedule: DepreciationSchedule, disposalMonth: YearMonth): DisposalAfa {
  const startIdx = monthIndex(schedule.start);
  const disposalIdx = monthIndex(disposalMonth);
  if (disposalIdx < startIdx) throw new AccountingError("ASSET_STATE");
  const years: YearAmount[] = [];
  let before = 0;
  for (let year = schedule.start.year; year <= disposalMonth.year; year++) {
    const through = Math.min(disposalIdx, year * 12 + 11);
    const upTo = cumulative(schedule.basisCents, startIdx, schedule.months, through);
    if (upTo - before > 0 || year === disposalMonth.year) years.push({ year, amountCents: upTo - before });
    before = upTo;
  }
  return { years, afaTotalCents: before, bookValueCents: schedule.basisCents - before };
}

// ---------------------------------------------------------------------------------------------------------------------
// Buchwert und AVEÜR
// ---------------------------------------------------------------------------------------------------------------------

/** Anlageereignis in der Form, die der Rechenkern braucht (reine Daten, ohne Prisma-Typ). */
export interface AssetEventFact {
  id: string;
  kind: "DEPRECIATION" | "DISPOSAL" | "CANCEL" | "REVERSAL";
  eventDate: Date;
  year: number | null;
  amountCents: number;
  /** Nur bei REVERSAL: das gegengebuchte Ereignis. */
  reversesEventId: string | null;
}

export interface AssetBasisFacts {
  /** Anschaffungskosten bzw. Restbuchwert bei Übernahme. */
  basisCents: number;
  acquisitionDate: Date;
}

function activeEvents(events: readonly AssetEventFact[]): AssetEventFact[] {
  const reversed = new Set(events.filter((e) => e.kind === "REVERSAL" && e.reversesEventId).map((e) => e.reversesEventId));
  return events.filter((e) => e.kind !== "REVERSAL" && !reversed.has(e.id));
}

/**
 * Buchwert zum Stichtag aus den gebuchten Ereignissen: vor der Anschaffung, nach Abgang oder Storno 0, sonst Basis
 * abzüglich der bis zum Stichtag gebuchten (nicht gegengebuchten) AfA. Gegengebuchte AfA und ihre Gegenbuchung entfallen.
 */
export function bookValueAt(asset: AssetBasisFacts, events: readonly AssetEventFact[], date: Date): number {
  const t = date.getTime();
  if (t < asset.acquisitionDate.getTime()) return 0;
  const active = activeEvents(events);
  if (active.some((e) => (e.kind === "DISPOSAL" || e.kind === "CANCEL") && e.eventDate.getTime() <= t)) return 0;
  const afa = active.filter((e) => e.kind === "DEPRECIATION" && e.eventDate.getTime() <= t).reduce((s, e) => s + e.amountCents, 0);
  return Math.max(0, asset.basisCents - afa);
}

export interface AveurAsset extends AssetBasisFacts {
  group: AssetGroup;
  events: readonly AssetEventFact[];
  /**
   * Altbestand: `acquisitionDate` ist der Übernahmetag, `basisCents` der Restbuchwert. Im Übernahmejahr zählt er als Buchwert zu
   * Beginn, nicht als Zugang (das Gut war vor der Übernahme schon im Betriebsvermögen).
   */
  takeover?: boolean;
  /** Nachträgliche Minderung der Anschaffungskosten (Skonto) je Jahr der Buchung. */
  costChanges?: readonly { year: number; cents: number }[];
}

export interface AveurRow {
  beginCents: number;
  additionsCents: number;
  afaCents: number;
  disposalsCents: number;
  endCents: number;
}

export type AveurTotals = Record<AssetGroup, AveurRow> & { total: AveurRow };

const emptyRow = (): AveurRow => ({ beginCents: 0, additionsCents: 0, afaCents: 0, disposalsCents: 0, endCents: 0 });

function eventYear(e: AssetEventFact): number {
  return e.year ?? berlinYear(e.eventDate);
}

/**
 * Gruppensummen für den Anlagenspiegel des Jahres: Beginn (Buchwert 31.12. Vorjahr; Altbestand im Übernahmejahr: Restbuchwert),
 * Zugänge (Basis im Anschaffungsjahr, nie bei Altbestand; später gebuchtes Skonto negativ),
 * AfA des Jahres, Abgänge (Restbuchwert zum Abgang) und Ende. Ein storniertes Anlagegut zählt in keinem Jahr: Storno ist eine
 * Korrektur (das Gut hat so nie bestanden, Storno nur ohne aktive AfA); ein Abgang zählt dagegen bis zum Abgangsjahr.
 */
export function aveurGroupTotals(assets: readonly AveurAsset[], year: number): AveurTotals {
  const result = { total: emptyRow() } as AveurTotals;
  for (const g of ASSET_GROUPS) result[g] = emptyRow();
  for (const asset of assets) {
    const active = activeEvents(asset.events);
    // Storno = Korrektur: das Gut fällt in allen Jahren heraus, auch vor dem Jahr der Stornierung.
    if (active.some((e) => e.kind === "CANCEL")) continue;
    const acqYear = berlinYear(asset.acquisitionDate);
    if (acqYear > year) continue;
    const disposal = active.find((e) => e.kind === "DISPOSAL");
    const disposalYear = disposal ? eventYear(disposal) : null;
    if (disposalYear !== null && disposalYear < year) continue;
    const depreciation = active.filter((e) => e.kind === "DEPRECIATION");
    const afaBefore = depreciation.filter((e) => eventYear(e) < year).reduce((s, e) => s + e.amountCents, 0);
    const afaYear = depreciation.filter((e) => eventYear(e) === year).reduce((s, e) => s + e.amountCents, 0);
    const row = emptyRow();
    const takeover = asset.takeover === true;
    const changes = asset.costChanges ?? [];
    const reducedBefore = changes.reduce((s, c) => (c.year < year ? s + c.cents : s), 0);
    const reduced = changes.reduce((s, c) => (c.year <= year ? s + c.cents : s), 0);
    row.beginCents = acqYear < year || (takeover && acqYear === year) ? asset.basisCents - reducedBefore - afaBefore : 0;
    row.additionsCents = acqYear === year && !takeover ? asset.basisCents - reduced : reducedBefore - reduced;
    row.afaCents = afaYear;
    row.disposalsCents = disposalYear === year ? asset.basisCents - reduced - afaBefore - afaYear : 0;
    row.endCents = row.beginCents + row.additionsCents - row.afaCents - row.disposalsCents;
    for (const target of [result[asset.group], result.total]) {
      target.beginCents += row.beginCents;
      target.additionsCents += row.additionsCents;
      target.afaCents += row.afaCents;
      target.disposalsCents += row.disposalsCents;
      target.endCents += row.endCents;
    }
  }
  return result;
}
