/**
 * Jahresplan: Einnahmen und Ausgaben (netto) je Gruppe und Monat, Vorbefüllen aus dem Vorjahr und Plan gegen Ist.
 *
 * Der Plan ist eine reine Notiz der Firma und berührt weder Rechnungen noch Buchungen. Ist-Werte kommen aus `actuals.ts`:
 * aus der Buchhaltung, soweit gebucht ist, sonst aus Rechnungen und Belegen; beide nach Belegdatum und in Euro. Vorgänge in
 * Fremdwährung ohne Kurs fehlen und werden gezählt.
 */
import { z } from "zod";
import { dbInternal } from "@/lib/db";
import { berlinDateKey, berlinYear } from "@/lib/berlin-time";
import { withChangeLogRetry } from "@/lib/chain-retry";
import { lockOrganization } from "@/lib/db-lock";
import { mulDivRoundHalfUp } from "@/lib/money";
import { appendChangeLog } from "@/domain/audit";
import { ValidationError } from "@/domain/errors";
import { col, csvTable } from "@/domain/export/csv-writer";
import { loadExpenses, loadIncome, splitByWeight, type ActualLine } from "@/domain/reporting/actuals";
import { PLAN_GROUPS, PLAN_GROUP_KEYS, expenseGroup, incomeGroup, type PlanDirection, type PlanGroupKey } from "./groups";

export const PLAN_MODES = ["YEARLY", "MONTHLY"] as const;
export type PlanMode = (typeof PLAN_MODES)[number];

export const planYearSchema = z.coerce.number().int().min(2000).max(2099);
/** 10 Mio. € je Monat: ein Tippfehler soll auffallen, die Jahressumme bleibt im Bereich ganzer Zahlen. */
const monthCents = z.number().int().min(0).max(1_000_000_000);
const months12 = z.array(monthCents).length(12);

export const planLineSchema = z.discriminatedUnion("mode", [
  z.object({ groupKey: z.enum(PLAN_GROUP_KEYS), mode: z.literal("YEARLY"), yearCents: z.number().int().min(0).max(12_000_000_000) }),
  z.object({ groupKey: z.enum(PLAN_GROUP_KEYS), mode: z.literal("MONTHLY"), months: months12 }),
]);
export type PlanLineInput = z.infer<typeof planLineSchema>;

export interface PlanLine {
  groupKey: PlanGroupKey;
  mode: PlanMode;
  /** Zwölf Beträge in Cent, Januar zuerst. */
  months: number[];
}

const EMPTY = (): number[] => new Array<number>(12).fill(0);
const sum = (values: readonly number[]): number => values.reduce((a, b) => a + b, 0);

/** Jahresbetrag gleichmäßig auf zwölf Monate; die Summe stimmt auf den Cent. */
export const spreadYear = (yearCents: number): number[] => splitByWeight(yearCents, new Array<number>(12).fill(1));

function readMonths(json: string): number[] {
  try {
    const r = months12.safeParse(JSON.parse(json));
    return r.success ? r.data : EMPTY();
  } catch {
    return EMPTY();
  }
}

export async function loadPlan(orgId: string, year: number): Promise<PlanLine[]> {
  const rows = await dbInternal.financePlanLine.findMany({ where: { orgId, year }, select: { groupKey: true, mode: true, monthsJson: true } });
  const byKey = new Map(rows.map((r) => [r.groupKey, r]));
  return PLAN_GROUPS.flatMap((g) => {
    const r = byKey.get(g.key);
    return r === undefined ? [] : [{ groupKey: g.key, mode: r.mode === "MONTHLY" ? ("MONTHLY" as const) : ("YEARLY" as const), months: readMonths(r.monthsJson) }];
  });
}

/** Ersetzt den Plan des Jahres; Gruppen ohne Betrag bekommen keine Zeile. */
export async function savePlan(orgId: string, rawYear: number, rawLines: readonly PlanLineInput[], actor: string, now: Date = new Date()): Promise<void> {
  const year = planYearSchema.parse(rawYear);
  const lines = z.array(planLineSchema).max(PLAN_GROUPS.length).parse(rawLines).map((l): PlanLine => ({ groupKey: l.groupKey, mode: l.mode, months: l.mode === "YEARLY" ? spreadYear(l.yearCents) : l.months }));
  if (new Set(lines.map((l) => l.groupKey)).size !== lines.length) throw new ValidationError("Jede Gruppe darf nur einmal vorkommen.");
  const kept = lines.filter((l) => l.months.some((c) => c !== 0));
  await withChangeLogRetry(() =>
    dbInternal.$transaction(async (tx) => {
      await lockOrganization(tx, orgId);
      await tx.financePlanLine.deleteMany({ where: { orgId, year } });
      if (kept.length > 0) {
        await tx.financePlanLine.createMany({ data: kept.map((l) => ({ orgId, year, groupKey: l.groupKey, mode: l.mode, monthsJson: JSON.stringify(l.months), updatedBy: actor })) });
      }
      await appendChangeLog(tx, { orgId, entity: "FINANCE_PLAN", entityId: `${orgId}:${year}`, action: "SAVE", actor, at: now, diff: { year, totals: Object.fromEntries(kept.map((l) => [l.groupKey, sum(l.months)])) } });
    }),
  );
}

export interface YearActuals {
  byGroup: Map<PlanGroupKey, number[]>;
  /** Woher die Werte stammen. */
  fromLedger: boolean;
  fromDocuments: boolean;
  /** Vorgänge in Fremdwährung ohne Kurs: fehlen in den Werten. */
  withoutRate: number;
  /** Belege ohne Datum oder Betrag: fehlen in den Werten. */
  withoutData: number;
}

export async function yearActuals(orgId: string, year: number): Promise<YearActuals> {
  const range = { fromDay: `${year}-01-01`, toDay: `${year}-12-31` };
  const [income, expenses] = await Promise.all([loadIncome(orgId, range), loadExpenses(orgId, range)]);
  const out: YearActuals = { byGroup: new Map(), fromLedger: false, fromDocuments: false, withoutRate: 0, withoutData: expenses.withoutData };
  const add = (line: ActualLine, group: PlanGroupKey): void => {
    if (line.currency !== "EUR") {
      out.withoutRate++;
      return;
    }
    if (line.account === null) out.fromDocuments = true;
    else out.fromLedger = true;
    const months = out.byGroup.get(group) ?? EMPTY();
    months[Number(line.dayKey.slice(5, 7)) - 1] += line.cents;
    out.byGroup.set(group, months);
  };
  for (const l of income.lines) add(l, incomeGroup(l));
  for (const l of expenses.lines) add(l, expenseGroup(l));
  return out;
}

/** Abgelaufene Monate des Jahres (0 bis 12). */
export function endedMonths(year: number, now: Date): number {
  const [y, m] = berlinDateKey(now).split("-").map(Number);
  return year < y ? 12 : year > y ? 0 : m - 1;
}

const clampMonth = (cents: number): number => Math.min(Math.max(cents, 0), 1_000_000_000);

/**
 * Plan aus dem Ist des Vorjahres mit prozentualem Auf- oder Abschlag (Zehntelprozent). Monate, die im Vorjahr noch nicht
 * abgelaufen sind, bekommen den Durchschnitt der abgelaufenen. Negative Monate (mehr Gutschriften als Umsatz) werden 0.
 */
export async function planFromPriorYear(orgId: string, year: number, percent: Record<PlanDirection, number>, now: Date = new Date()): Promise<PlanLineInput[]> {
  const ended = endedMonths(year - 1, now);
  const { byGroup } = await yearActuals(orgId, year - 1);
  if (ended === 0 || byGroup.size === 0) throw new ValidationError(`Für ${year - 1} gibt es noch keine Werte, aus denen ein Plan entstehen kann.`);
  return PLAN_GROUPS.flatMap((g): PlanLineInput[] => {
    const actual = byGroup.get(g.key);
    if (actual === undefined) return [];
    const total = sum(actual.slice(0, ended));
    const average = total <= 0 ? 0 : mulDivRoundHalfUp(total, 1, ended);
    const factor = 1000 + percent[g.direction];
    return [{ groupKey: g.key, mode: "MONTHLY", months: actual.map((c, i) => clampMonth(mulDivRoundHalfUp(Math.max(i < ended ? c : average, 0), factor, 1000))) }];
  });
}

export interface PlanCompareRow {
  groupKey: PlanGroupKey;
  direction: PlanDirection;
  label: string;
  mode: PlanMode;
  plan: number[];
  actual: number[];
  /** Summen der verglichenen Monate (`through`). */
  planCents: number;
  actualCents: number;
  /** Plan des ganzen Jahres. */
  planYearCents: number;
}

export interface PlanCompare {
  year: number;
  hasPlan: boolean;
  /** Verglichen wird Januar bis zu diesem Monat (0 = das Jahr hat noch nicht begonnen). */
  through: number;
  /** Der letzte verglichene Monat läuft noch (nur im Januar). */
  throughRunning: boolean;
  rows: PlanCompareRow[];
  totals: Record<PlanDirection, { planCents: number; actualCents: number; planYearCents: number }>;
  source: Omit<YearActuals, "byGroup">;
}

/** Gruppen mit Plan oder Ist, dazu die Summen bis zum letzten abgelaufenen Monat. */
export async function planCompare(orgId: string, year: number, now: Date = new Date()): Promise<PlanCompare> {
  const [plan, { byGroup, ...source }] = await Promise.all([loadPlan(orgId, year), yearActuals(orgId, year)]);
  const ended = endedMonths(year, now);
  const throughRunning = ended === 0 && year === berlinYear(now);
  const through = throughRunning ? 1 : ended;
  const planOf = new Map(plan.map((l) => [l.groupKey, l]));
  const totals: PlanCompare["totals"] = { INCOME: { planCents: 0, actualCents: 0, planYearCents: 0 }, EXPENSE: { planCents: 0, actualCents: 0, planYearCents: 0 } };
  const rows = PLAN_GROUPS.flatMap((g): PlanCompareRow[] => {
    const line = planOf.get(g.key);
    const actual = byGroup.get(g.key);
    if (line === undefined && actual === undefined) return [];
    const row: PlanCompareRow = {
      groupKey: g.key, direction: g.direction, label: g.label, mode: line?.mode ?? "YEARLY",
      plan: line?.months ?? EMPTY(), actual: actual ?? EMPTY(),
      planCents: sum((line?.months ?? []).slice(0, through)), actualCents: sum((actual ?? []).slice(0, through)), planYearCents: sum(line?.months ?? []),
    };
    const t = totals[g.direction];
    t.planCents += row.planCents;
    t.actualCents += row.actualCents;
    t.planYearCents += row.planYearCents;
    return [row];
  });
  return { year, hasPlan: plan.length > 0, through, throughRunning, rows, totals, source };
}

/** Jahre mit Plan, dazu Vorjahr, laufendes und nächstes Jahr. */
export async function planYears(orgId: string, now: Date = new Date()): Promise<number[]> {
  const current = berlinYear(now);
  const rows = await dbInternal.financePlanLine.findMany({ where: { orgId }, distinct: ["year"], select: { year: true } });
  return [...new Set([current - 1, current, current + 1, ...rows.map((r) => r.year)])].sort((a, b) => a - b);
}

/** Je Gruppe und Monat eine Zeile mit Plan, Ist und Abweichung. */
export function planCsv(c: PlanCompare): string {
  type Row = { direction: string; label: string; month: number; plan: number; actual: number };
  const rows = c.rows.flatMap((r) => r.plan.map((plan, i): Row => ({ direction: r.direction === "INCOME" ? "Einnahmen" : "Ausgaben", label: r.label, month: i + 1, plan, actual: r.actual[i] })));
  return csvTable<Row>(
    [
      col("Art", "text", (r) => r.direction),
      col("Gruppe", "text", (r) => r.label),
      col("Monat", "text", (r) => `${String(r.month).padStart(2, "0")}.${c.year}`),
      col("Plan netto", "cents", (r) => r.plan),
      col("Ist netto", "cents", (r) => r.actual),
      col("Abweichung", "cents", (r) => r.actual - r.plan),
    ],
    rows,
  );
}
