/**
 * Kurzauswertung (Lesen, Vorerfassung): Betriebseinnahmen und abziehbare Betriebsausgaben eines Jahres je Kategorie und
 * Monat samt Vorjahr und vorläufigem Ergebnis. Grundlage ist der EÜR-Kern (`euer/compute.ts`: Zufluss/Abfluss nach § 11 EStG,
 * bestätigte 10-Tage-Zuordnung), nicht eine eigene Rechnung: die Summe der Kurzauswertung ist je Cent der Überschuss der EÜR
 * (Zeilen der Spalte „abziehbar“ ohne Entnahmen/Einlagen, Klärposten und Neutrales zählen in keiner Summe).
 *
 * - Zeile = Richtung (INCOME/EXPENSE) + Kategorie. Wirkungen ohne Kategorie stehen je Formularzeile (`line`) bzw. je
 *   EÜR-Schlüssel, nie in einer Sammelzeile „Sonstiges“.
 * - Beträge der Zeilen sind positiv (Einnahmen und Ausgaben); eine Gegenbuchung mindert die Zeile.
 * - Formularjahr: Parameter (Standard Berichtsjahr bzw. letzte bekannte Fassung, `defaultEuerFormYear`); ohne Tabelle FORM_YEAR_MISSING (die Einteilung in Einnahmen/Ausgaben
 *   kommt aus dem Formular).
 * - Vorjahr: nur, wenn das Geschäftsjahr des Vorjahres existiert; sonst `previous` null. Das Vorjahr wird mit demselben
 *   Formularjahr aus seinem eigenen Lesefenster berechnet.
 * - Fester Text: keine BWA. Summen nur in JavaScript (Integer-Cent).
 */
import { readTransaction } from "@/lib/db-read";
import { z } from "zod";
import type { Prisma } from "@/generated/prisma/client";
import { AccountingError } from "../errors";
import { reportHeaderTexts, REPORT_TX_OPTIONS } from "./common";
import { defaultEuerFormYear, euerFormPendingText, euerForms } from "./forms";
import { computeEuer, summarizeEuerYear, type EuerEffect } from "./euer/compute";
import { sumCents } from "./euer/distribute";
import { euerReadWindow, loadEuerData } from "./euer/load";
import { yearDecisionMap } from "./euer/ten-day";

/** Fester Hinweistext der Kurzauswertung. */
export const SUMMARY_NOTE = "Kurzauswertung der Betriebseinnahmen und Betriebsausgaben nach der Einnahmenüberschussrechnung (Zufluss/Abfluss), keine BWA";

export type SummaryDirection = "INCOME" | "EXPENSE";

export interface SummaryRow {
  /** `INCOME:<kategorie>` bzw. `EXPENSE:Z<zeile>` / `…:S<schlüssel>` ohne Kategorie. */
  rowKey: string;
  direction: SummaryDirection;
  categoryKey: string | null;
  /** Name der Kategorie bzw. Text der Formularzeile (Zeilen ohne Kategorie), sonst null. */
  label: string | null;
  /** Formularzeile der Zuordnung (nur Zeilen ohne Kategorie, sonst null). */
  line: number | null;
  /** EÜR-Schlüssel (nur Zeilen ohne Kategorie in der Schlüsselansicht, sonst null). */
  euerKey: string | null;
  /** Zwölf Monate (Index 0 = Januar), positiv. */
  monthsCents: number[];
  totalCents: number;
  /** Summe des Vorjahres; null ohne Vorjahr. */
  previousTotalCents: number | null;
}

export interface SummaryPrevious {
  year: number;
  incomeCents: number;
  expensesCents: number;
  resultCents: number;
  /** false: Klärposten im Vorjahr oder Hülle unvollständig. */
  complete: boolean;
}

export interface SummaryReport {
  year: number;
  formYear: number;
  header: {
    disclaimer: string;
    partialWarning: string | null;
    partial: boolean;
    /** Kein Klärposten ≠ 0 und Hülle vollständig geladen. */
    complete: boolean;
    note: string;
    /** Hinweis, wenn der Vordruck des Berichtsjahres noch nicht veröffentlicht ist, sonst null. */
    formNote: string | null;
  };
  rows: SummaryRow[];
  /** Je Monat (Index 0 = Januar). */
  monthly: { incomeCents: number[]; expensesCents: number[]; resultCents: number[] };
  totals: { incomeCents: number; expensesCents: number; resultCents: number };
  previous: SummaryPrevious | null;
}

export interface SummaryOptions {
  year: number;
  formYear?: number;
  now: Date;
}

const optionsSchema = z.object({
  year: z.number().int().min(2000).max(2999),
  formYear: z.number().int().min(2000).max(2999).optional(),
});

type Tx = Prisma.TransactionClient;

interface YearFigures {
  /** Wirkungen des Jahres mit Richtung, nur Zeilen der Spalte „abziehbar“ ohne Entnahmen/Einlagen. */
  effects: { direction: SummaryDirection; effect: EuerEffect }[];
  complete: boolean;
}

async function figuresOfYear(tx: Tx, orgId: string, year: number, formYear: number, smallBusiness: boolean): Promise<YearFigures> {
  const data = await loadEuerData(tx, orgId, euerReadWindow(year));
  const comp = computeEuer({ entries: data.entries, yearDecisions: yearDecisionMap(data), formYear, smallBusiness });
  const summary = summarizeEuerYear(comp, year);
  const effects: YearFigures["effects"] = [];
  for (const f of comp.effects) {
    if (f.year !== year || f.target.kind !== "LINE" || f.target.column !== "ABZ") continue;
    if (f.target.section === "ENTNAHME_EINLAGE") continue;
    effects.push({ direction: f.target.section === "BE" ? "INCOME" : "EXPENSE", effect: f });
  }
  return { effects, complete: summary.complete && data.closureComplete };
}

function rowKeyOf(direction: SummaryDirection, f: EuerEffect): string {
  if (f.categoryKey !== null) return `${direction}:${f.categoryKey}`;
  return `${direction}:${f.target.kind === "LINE" ? `Z${f.target.line}` : `S${f.euerKey ?? ""}`}`;
}

/** Vorzeichen: Einnahmen Haben-positiv bleiben, Ausgaben (Haben-negativ) werden positiv. */
const signed = (direction: SummaryDirection, cents: number): number => (direction === "INCOME" ? cents : -cents);

export async function getSummary(orgId: string, raw: SummaryOptions): Promise<SummaryReport> {
  return readTransaction((tx) => summaryWithinTx(tx, orgId, raw), REPORT_TX_OPTIONS);
}

export async function summaryWithinTx(tx: Tx, orgId: string, raw: SummaryOptions): Promise<SummaryReport> {
  const parsed = optionsSchema.safeParse({ year: raw.year, formYear: raw.formYear });
  if (!parsed.success) throw new AccountingError("VALIDATION");
  if (!(raw.now instanceof Date) || Number.isNaN(raw.now.getTime())) throw new AccountingError("VALIDATION");
  const { year } = parsed.data;
  const formYear = parsed.data.formYear ?? defaultEuerFormYear(year);
  const forms = euerForms(formYear);
  if (forms === null) throw new AccountingError("FORM_YEAR_MISSING");

  const settings = await tx.accountingSettings.findUnique({ where: { orgId }, select: { enabled: true, setupCompletedAt: true } });
  if (!settings || settings.setupCompletedAt === null) throw new AccountingError("NOT_SET_UP");
  if (!settings.enabled) throw new AccountingError("NOT_ENABLED");
  const fy = await tx.fiscalYear.findUnique({ where: { orgId_year: { orgId, year } }, select: { completeness: true } });
  if (!fy) throw new AccountingError("FISCAL_YEAR_MISSING");
  const prevFy = await tx.fiscalYear.findUnique({ where: { orgId_year: { orgId, year: year - 1 } }, select: { id: true } });
  const org = await tx.organization.findUnique({ where: { id: orgId }, select: { smallBusiness: true } });
  const smallBusiness = org?.smallBusiness ?? false;

  const current = await figuresOfYear(tx, orgId, year, formYear, smallBusiness);
  const prior = prevFy ? await figuresOfYear(tx, orgId, year - 1, formYear, smallBusiness) : null;

  const lineText = (line: number): string | null => forms.euer.line(line)?.text ?? null;
  const categoryKeys = [...new Set([...current.effects, ...(prior?.effects ?? [])].flatMap((x) => (x.effect.categoryKey === null ? [] : [x.effect.categoryKey])))];
  const names = new Map<string, string>();
  if (categoryKeys.length > 0) {
    for (const c of await tx.bookingCategory.findMany({ where: { orgId, key: { in: categoryKeys } }, select: { key: true, name: true } })) names.set(c.key, c.name);
  }

  interface Acc {
    row: Omit<SummaryRow, "monthsCents" | "totalCents" | "previousTotalCents">;
    months: number[][];
    prior: number[];
  }
  const acc = new Map<string, Acc>();
  const ensure = (direction: SummaryDirection, f: EuerEffect): Acc => {
    const rowKey = rowKeyOf(direction, f);
    let a = acc.get(rowKey);
    if (a === undefined) {
      const line = f.categoryKey === null && f.target.kind === "LINE" ? f.target.line : null;
      a = {
        row: {
          rowKey,
          direction,
          categoryKey: f.categoryKey,
          label: f.categoryKey !== null ? (names.get(f.categoryKey) ?? null) : line !== null ? lineText(line) : null,
          line,
          euerKey: f.categoryKey === null && line === null ? f.euerKey : null,
        },
        months: Array.from({ length: 12 }, () => []),
        prior: [],
      };
      acc.set(rowKey, a);
    }
    return a;
  };
  for (const { direction, effect } of current.effects) ensure(direction, effect).months[effect.month - 1].push(signed(direction, effect.amountCents));
  for (const { direction, effect } of prior?.effects ?? []) ensure(direction, effect).prior.push(signed(direction, effect.amountCents));

  const rows: SummaryRow[] = [...acc.values()]
    .map((a) => {
      const monthsCents = a.months.map((parts) => sumCents(parts));
      return { ...a.row, monthsCents, totalCents: sumCents(monthsCents), previousTotalCents: prior === null ? null : sumCents(a.prior) };
    })
    .filter((r) => r.totalCents !== 0 || (r.previousTotalCents ?? 0) !== 0)
    .sort((a, b) => (a.direction === b.direction ? (a.rowKey < b.rowKey ? -1 : a.rowKey > b.rowKey ? 1 : 0) : a.direction === "INCOME" ? -1 : 1));

  const monthTotals = (direction: SummaryDirection): number[] =>
    Array.from({ length: 12 }, (_, m) => sumCents(rows.filter((r) => r.direction === direction).map((r) => r.monthsCents[m])));
  const incomeMonths = monthTotals("INCOME");
  const expenseMonths = monthTotals("EXPENSE");
  const resultMonths = incomeMonths.map((v, m) => v - expenseMonths[m]);
  const income = sumCents(incomeMonths);
  const expenses = sumCents(expenseMonths);

  let previous: SummaryPrevious | null = null;
  if (prior !== null) {
    const pi = sumCents(prior.effects.filter((x) => x.direction === "INCOME").map((x) => x.effect.amountCents));
    const pe = sumCents(prior.effects.filter((x) => x.direction === "EXPENSE").map((x) => -x.effect.amountCents));
    previous = { year: year - 1, incomeCents: pi, expensesCents: pe, resultCents: pi - pe, complete: prior.complete };
  }

  const partial = fy.completeness === "PARTIAL";
  return {
    year,
    formYear,
    header: { ...reportHeaderTexts(partial), partial, complete: current.complete, note: SUMMARY_NOTE, formNote: euerFormPendingText(year, formYear) },
    rows,
    monthly: { incomeCents: incomeMonths, expensesCents: expenseMonths, resultCents: resultMonths },
    totals: { incomeCents: income, expensesCents: expenses, resultCents: income - expenses },
    previous,
  };
}
