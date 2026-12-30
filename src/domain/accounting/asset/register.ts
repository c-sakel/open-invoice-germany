/**
 * Anlagenverzeichnis eines Jahres (§ 4 Abs. 3 S. 5 EStG) mit den Werten der Anlage AVEÜR und dem GWG-Verzeichnis (§ 6 Abs. 2
 * S. 4 EStG). Rein lesend, in einer Lese-Transaktion ohne Sperre; Werte nur aus gebuchten Anlageereignissen (wie das Journal).
 *
 * - Je Anlagegut: Anschaffung, Anschaffungskosten (Altbestand: echte Werte, dazu Übernahmetag und Restbuchwert; im Übernahmejahr
 *   Buchwert zu Beginn statt Zugang), Buchwert zu Beginn, Zugang, AfA des
 *   Jahres (gebucht, daneben die geplante), Abgang (Restbuchwert) und Buchwert am Ende. Stornierte Güter zählen in keinem Jahr
 *   (Storno = Korrektur, das Gut hat so nie bestanden), abgegangene nach dem Abgangsjahr nicht mehr. Sammelposten: der Abgang mindert den Pool nicht
 *   (§ 6 Abs. 2a S. 3 EStG), das Gut bleibt fünf Jahre im Verzeichnis.
 * - AVEÜR (Formularjahr, Standard = Berichtsjahr, vor Veröffentlichung des Vordrucks die letzte bekannte Fassung mit `formNote`; fehlt die Tabelle -> `formYearMissing`, keine Zeilen): Gruppenzeilen aus den
 *   linear abgeschriebenen Gütern einschließlich Altbestand (ohne GWG, ohne Sammelposten; Sonderabschreibung § 7g immer 0),
 *   Sammelpostenzeilen nach Alter des Postens (Bildung im Berichtsjahr = Zeilen „aus <Formularjahr>“, ein Jahr älter = Zeilen
 *   „aus <Formularjahr − 1>“ usw.), Summenzeilen.
 * - GWG-Verzeichnis: Anlagegüter der Methode GWG mit Anschaffung im Jahr und Anschaffungskosten über 250 EUR sowie aktive
 *   Journalzeilen (Soll) der Kategorie `GWG` im Jahr über 250 EUR.
 */
import { dbInternal } from "@/lib/db";
import { chunkIds } from "@/lib/id-filter";
import { berlinDateKey, berlinYear, berlinYearStart } from "@/lib/berlin-time";
import { GWG_REGISTER_MIN_CENTS, POOL_YEARS } from "@/domain/accounting/constants";
import { type AssetGroup, type AssetMethod, type AssetSource, type DisposalKind } from "@/schemas/accounting-report";
import type { AveuerLineKind } from "../report/forms/types";
import { defaultEuerFormYear, euerFormPendingText, euerForms } from "../report/forms";
import { AccountingError } from "../errors";
import { assetBasis, plannedYears } from "../posting/asset";
import { costChangesByLine, reducedCents, withCostChanges } from "./cost-changes";
import { aveurGroupTotals, type AssetEventFact, type AveurRow, type AveurTotals } from "./schedule";
import { ASSET_SELECT, EVENT_SELECT, activeEvents, asGroup, assertAccountingEnabledWithinTx, asMethod, asSource, eventFact, planFacts, type AssetRow, type EventRow } from "./read";

/** Kategorie der Sofortabschreibung geringwertiger Wirtschaftsgüter (Systemkategorie). */
export const GWG_CATEGORY_KEY = "GWG";

export interface RegisterRow {
  id: string;
  number: number;
  name: string;
  inventoryNo: string | null;
  group: AssetGroup;
  method: AssetMethod;
  source: AssetSource;
  acquisitionDate: string;
  /** Anschaffungskosten nach Skonto bis Jahresende (Altbestand: die echten, nicht der Restbuchwert). */
  costCents: number;
  /** Altbestand: Übernahmetag und Restbuchwert zum Übernahmetag; sonst null. */
  openingDate: string | null;
  openingBookValueCents: number | null;
  accountNumber: number;
  poolYear: number | null;
  bookValueStartCents: number;
  /** Zugang; nach dem Anschaffungsjahr gebuchtes Skonto steht hier negativ. */
  additionsCents: number;
  /** Gebuchte AfA des Jahres. */
  depreciationCents: number;
  /** Geplante AfA des Jahres ohne Abgang (Hinweis, ob der Jahreslauf noch fehlt). */
  plannedDepreciationCents: number;
  /** Restbuchwert des Abgangs im Jahr (Sammelposten: 0). */
  disposalCents: number;
  bookValueEndCents: number;
  disposal: { date: string; kind: DisposalKind | null } | null;
  /** Klärhinweis (fester Text); das Gut zählt dann in keiner Summe. */
  hint: { code: "OPENING_ENTRY_MISSING"; text: string } | null;
}

export interface AveuerValueLine {
  line: number;
  kz: number;
  text: string;
  kind: AveuerLineKind;
  group: AssetGroup | null;
  /** Jahr des Sammelpostens laut Vordruck (Zeilenbeschriftung). */
  formPoolYear: number | null;
  /** Jahr der Bildung des Sammelpostens im Berichtsjahr. */
  poolYear: number | null;
  valueCents: number;
  verified: boolean;
}

export interface PoolSummary {
  poolYear: number;
  costCents: number;
  bookValueStartCents: number;
  releaseCents: number;
  bookValueEndCents: number;
}

export interface GwgRegisterRow {
  source: "ASSET" | "JOURNAL";
  date: string;
  costCents: number;
  accountNumber: number;
  assetId: string | null;
  assetNumber: number | null;
  name: string | null;
  journalEntryId: string | null;
  lineId: string | null;
  text: string | null;
}

export interface AssetRegister {
  year: number;
  formYear: number;
  formYearMissing: boolean;
  /** Hinweis, wenn der Vordruck des Berichtsjahres noch nicht veröffentlicht ist (Zeilen der letzten Fassung), sonst null. */
  formNote: string | null;
  assets: RegisterRow[];
  groups: AveurTotals;
  pools: PoolSummary[];
  aveuer: AveuerValueLine[] | null;
  gwg: GwgRegisterRow[];
}

function eventYear(e: AssetEventFact): number {
  return e.year ?? berlinYear(e.eventDate);
}

function checkedYear(value: number, label: "year" | "formYear"): number {
  if (!Number.isInteger(value) || value < 2000 || value > 2999) throw new AccountingError("VALIDATION", [label === "year" ? "Jahr: ganze Zahl von 2000 bis 2999" : "Formularjahr: ganze Zahl von 2000 bis 2999"]);
  return value;
}

/** Zeile des Verzeichnisses oder null, wenn das Gut im Jahr nicht (mehr) geführt wird. */
export function registerRow(a: AssetRow, events: readonly EventRow[], year: number): RegisterRow | null {
  const facts = events.map(eventFact);
  const active = activeEvents(facts);
  const method = asMethod(a.method);
  // Storno = Korrektur: in keinem Jahr im Verzeichnis, auch nicht vor dem Jahr der Stornierung.
  if (active.some((e) => e.kind === "CANCEL")) return null;
  const acqYear = berlinYear(a.acquisitionDate);
  // Altbestand (Ruling P8): im Verzeichnis ab dem Übernahmejahr, Basis = Restbuchwert zum Übernahmetag, im Übernahmejahr
  // Buchwert zu Beginn statt Zugang; Anschaffungsdatum und Anschaffungskosten bleiben die echten.
  const opening = a.source === "OPENING";
  // Altbestand ohne Eröffnungsbuchung (Datenfehler): Klärhinweis am Gut, ohne Werte; das übrige Verzeichnis bleibt lesbar.
  if (opening && a.openingEntry === null) return missingOpeningRow(a, method);
  const basis = method === "POOL" ? { basisCents: a.costCents, startDate: a.acquisitionDate } : assetBasis(planFacts(a));
  const startYear = berlinYear(basis.startDate);
  if (startYear > year) return null;
  const disposal = active.find((e) => e.kind === "DISPOSAL");
  const disposalYear = disposal ? eventYear(disposal) : null;
  if (method === "POOL") {
    if (year >= (a.poolYear ?? acqYear) + POOL_YEARS) return null;
  } else if (disposalYear !== null && disposalYear < year) {
    return null;
  }
  const depreciation = active.filter((e) => e.kind === "DEPRECIATION");
  const afaBefore = depreciation.filter((e) => eventYear(e) < year).reduce((s, e) => s + e.amountCents, 0);
  const afaYear = depreciation.filter((e) => eventYear(e) === year).reduce((s, e) => s + e.amountCents, 0);
  // Skonto mindert die Anschaffungskosten im Jahr seiner Buchung: im Anschaffungsjahr der Zugang, später ein negativer Zugang.
  const reducedBefore = reducedCents(a.costChanges.filter((c) => c.year < year));
  const reduced = reducedCents(a.costChanges.filter((c) => c.year <= year));
  const begin = startYear < year || (opening && startYear === year) ? basis.basisCents - reducedBefore - afaBefore : 0;
  const additions = !opening && startYear === year ? basis.basisCents - reduced : reducedBefore - reduced;
  const disposalCents = method !== "POOL" && disposalYear === year ? basis.basisCents - reduced - afaBefore - afaYear : 0;
  const disposalEvent = disposal ? events.find((e) => e.id === disposal.id) : undefined;
  return {
    id: a.id,
    number: a.number,
    name: a.name,
    inventoryNo: a.inventoryNo,
    group: asGroup(a.group),
    method,
    source: asSource(a.source),
    acquisitionDate: berlinDateKey(a.acquisitionDate),
    costCents: a.costCents - reduced,
    openingDate: a.openingEntry === null ? null : berlinDateKey(a.openingEntry.bookingDate),
    openingBookValueCents: a.openingBookValueCents,
    accountNumber: a.ledgerAccount.number,
    poolYear: a.poolYear,
    bookValueStartCents: begin,
    additionsCents: additions,
    depreciationCents: afaYear,
    plannedDepreciationCents: plannedYears(planFacts(a, events)).find((y) => y.year === year)?.amountCents ?? 0,
    disposalCents,
    bookValueEndCents: begin + additions - afaYear - disposalCents,
    disposal: disposalEvent ? { date: berlinDateKey(disposalEvent.eventDate), kind: disposalEvent.disposalKind === "SALE" || disposalEvent.disposalKind === "SCRAP" ? disposalEvent.disposalKind : null } : null,
    hint: null,
  };
}

export const OPENING_ENTRY_MISSING_TEXT = "Eröffnungsbuchung des Altbestands fehlt, bitte klären";

function missingOpeningRow(a: AssetRow, method: AssetMethod): RegisterRow {
  return {
    id: a.id,
    number: a.number,
    name: a.name,
    inventoryNo: a.inventoryNo,
    group: asGroup(a.group),
    method,
    source: asSource(a.source),
    acquisitionDate: berlinDateKey(a.acquisitionDate),
    costCents: a.costCents,
    openingDate: null,
    openingBookValueCents: a.openingBookValueCents,
    accountNumber: a.ledgerAccount.number,
    poolYear: a.poolYear,
    bookValueStartCents: 0,
    additionsCents: 0,
    depreciationCents: 0,
    plannedDepreciationCents: 0,
    disposalCents: 0,
    bookValueEndCents: 0,
    disposal: null,
    hint: { code: "OPENING_ENTRY_MISSING", text: OPENING_ENTRY_MISSING_TEXT },
  };
}

function poolSummaries(rows: readonly RegisterRow[]): PoolSummary[] {
  const byYear = new Map<number, PoolSummary>();
  for (const r of rows) {
    if (r.method !== "POOL" || r.poolYear === null) continue;
    const s = byYear.get(r.poolYear) ?? { poolYear: r.poolYear, costCents: 0, bookValueStartCents: 0, releaseCents: 0, bookValueEndCents: 0 };
    s.costCents += r.costCents;
    s.bookValueStartCents += r.bookValueStartCents;
    s.releaseCents += r.depreciationCents;
    s.bookValueEndCents += r.bookValueEndCents;
    byYear.set(r.poolYear, s);
  }
  return [...byYear.values()].sort((a, b) => b.poolYear - a.poolYear);
}

function groupValue(kind: AveuerLineKind, row: AveurRow, costCents: number): number | null {
  switch (kind) {
    case "COST":
      return costCents;
    case "BOOK_VALUE_START":
      return row.beginCents;
    case "ADDITIONS":
      return row.additionsCents;
    case "SPECIAL_DEPRECIATION":
      return 0;
    case "DEPRECIATION":
      return row.afaCents;
    case "DISPOSALS":
      return row.disposalsCents;
    case "BOOK_VALUE_END":
      return row.endCents;
    default:
      return null;
  }
}

function poolValue(kind: AveuerLineKind, s: PoolSummary | undefined): number | null {
  switch (kind) {
    case "POOL_FORMATION":
    case "POOL_COST":
      return s?.costCents ?? 0;
    case "POOL_BOOK_VALUE_START":
      return s?.bookValueStartCents ?? 0;
    case "POOL_RELEASE":
      return s?.releaseCents ?? 0;
    case "POOL_BOOK_VALUE_END":
      return s?.bookValueEndCents ?? 0;
    default:
      return null;
  }
}

/** Werte der AVEÜR-Zeilen eines Formularjahres (rein). */
export function aveuerValues(formYear: number, year: number, rows: readonly RegisterRow[], groups: AveurTotals): AveuerValueLine[] | null {
  const form = euerForms(formYear);
  if (form === null) return null;
  const cost: Record<AssetGroup, number> = { INTANGIBLE: 0, VEHICLE: 0, OFFICE: 0, OTHER: 0 };
  for (const r of rows) if (r.method === "LINEAR" && r.hint === null) cost[r.group] += r.costCents;
  const pools = new Map(poolSummaries(rows).map((p) => [p.poolYear, p]));
  const out: AveuerValueLine[] = [];
  for (const l of form.aveuer.lines) {
    let value: number | null = null;
    let poolYear: number | null = null;
    if (l.group !== undefined) {
      value = groupValue(l.kind, groups[l.group], cost[l.group]);
    } else if (l.poolYear !== undefined) {
      poolYear = year - (formYear - l.poolYear);
      value = poolValue(l.kind, pools.get(poolYear));
    } else if (l.kind === "TOTAL_DEPRECIATION_MOVABLE") {
      value = groups.VEHICLE.afaCents + groups.OFFICE.afaCents + groups.OTHER.afaCents;
    } else if (l.kind === "TOTAL_POOL_RELEASE") {
      value = 0;
      for (const p of pools.values()) if (year - p.poolYear >= 0 && year - p.poolYear < POOL_YEARS) value += p.releaseCents;
    }
    if (value === null) continue;
    out.push({ line: l.line, kz: l.kz, text: l.text, kind: l.kind, group: l.group ?? null, formPoolYear: l.poolYear ?? null, poolYear, valueCents: value, verified: l.verified });
  }
  return out;
}

export interface RegisterOptions {
  /** Formularjahr der AVEÜR (Standard = Berichtsjahr). */
  formYear?: number;
}

export async function assetRegister(orgId: string, year: number, options: RegisterOptions = {}): Promise<AssetRegister> {
  const y = checkedYear(year, "year");
  const formYear = checkedYear(options.formYear ?? defaultEuerFormYear(y), "formYear");
  const from = berlinYearStart(y);
  const to = berlinYearStart(y + 1);

  return dbInternal.$transaction(async (tx) => {
    await assertAccountingEnabledWithinTx(tx, orgId);
    const assets = await withCostChanges(tx, orgId, await tx.fixedAsset.findMany({ where: { orgId, acquisitionDate: { lt: to } }, orderBy: { number: "asc" }, select: ASSET_SELECT }));
    // Ereignisse je Block (Bind-Grenze); die Reihenfolge je Gut bleibt, weil jedes Gut in genau einem Block liegt.
    const byAsset = new Map<string, EventRow[]>();
    for (const block of chunkIds(assets.map((a) => a.id))) {
      const events = await tx.assetEvent.findMany({
        where: { orgId, assetId: { in: block } },
        orderBy: [{ eventDate: "asc" }, { createdAt: "asc" }, { id: "asc" }],
        select: EVENT_SELECT,
      });
      for (const e of events) byAsset.set(e.assetId, [...(byAsset.get(e.assetId) ?? []), e]);
    }

    const rows: RegisterRow[] = [];
    for (const a of assets) {
      const row = registerRow(a, byAsset.get(a.id) ?? [], y);
      if (row !== null) rows.push(row);
    }
    const linear = assets
      .filter((a) => a.method === "LINEAR" && !(a.source === "OPENING" && a.openingEntry === null))
      .map((a) => {
        const { basisCents, startDate } = assetBasis(planFacts(a));
        return { basisCents, acquisitionDate: startDate, takeover: a.source === "OPENING", costChanges: a.costChanges, group: asGroup(a.group), events: (byAsset.get(a.id) ?? []).map(eventFact) };
      });
    const groups = aveurGroupTotals(linear, y);
    const aveuer = aveuerValues(formYear, y, rows, groups);

    const gwg: GwgRegisterRow[] = rows
      .filter((r) => r.method === "GWG" && r.additionsCents > GWG_REGISTER_MIN_CENTS)
      .map((r) => ({ source: "ASSET" as const, date: r.acquisitionDate, costCents: r.costCents, accountNumber: r.accountNumber, assetId: r.id, assetNumber: r.number, name: r.name, journalEntryId: null, lineId: null, text: null }));
    const lines = await tx.journalLine.findMany({
      where: {
        orgId,
        categoryKey: GWG_CATEGORY_KEY,
        side: "D",
        amountCents: { gt: GWG_REGISTER_MIN_CENTS },
        entry: { bookingDate: { gte: from, lt: to }, reversesEntryId: null, reversedBy: { is: null } },
      },
      orderBy: [{ entry: { bookingDate: "asc" } }, { entryId: "asc" }, { lineNo: "asc" }],
      select: { id: true, entryId: true, accountNumber: true, amountCents: true, text: true, entry: { select: { bookingDate: true, text: true } } },
    });
    const changes = await costChangesByLine(tx, orgId, lines.map((l) => l.id));
    for (const l of lines) {
      const costCents = l.amountCents - reducedCents(changes.get(l.id) ?? []);
      if (costCents <= GWG_REGISTER_MIN_CENTS) continue;
      gwg.push({ source: "JOURNAL", date: berlinDateKey(l.entry.bookingDate), costCents, accountNumber: l.accountNumber, assetId: null, assetNumber: null, name: null, journalEntryId: l.entryId, lineId: l.id, text: l.text ?? l.entry.text });
    }
    gwg.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : (a.assetNumber ?? 0) - (b.assetNumber ?? 0)));

    return { year: y, formYear, formYearMissing: aveuer === null, formNote: euerFormPendingText(y, formYear), assets: rows, groups, pools: poolSummaries(rows), aveuer, gwg };
  });
}
