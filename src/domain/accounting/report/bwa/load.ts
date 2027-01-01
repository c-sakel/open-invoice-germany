/**
 * Erfolgskonten eines Geschäftsjahres je Monat (rein lesend), gemeinsame Grundlage von BWA, GuV und Abstimmung.
 *
 * - Ob ein Konto zum Ergebnis gehört, sagt seine Art (REVENUE/EXPENSE), nicht seine Nummer. So ist das Ergebnis je Cent die
 *   Summe der Erfolgskonten in Summen und Salden.
 * - Vorzeichen: Haben positiv, Soll negativ (Ertrag plus, Aufwand minus). Monat = Berliner Buchungstag.
 * - Die Datenbank zählt nur gleiche Beträge; summiert wird in JavaScript (wie `balances.ts`).
 */
import { z } from "zod";
import type { Prisma } from "@/generated/prisma/client";
import { berlinMidnight, berlinParts } from "@/lib/berlin-time";
import type { AccountingChart } from "@/schemas/accounting";
import { AccountingError } from "../../errors";
import { RESULT_PERIOD_PATTERN, type ResultPeriod } from "./period";

export type Tx = Prisma.TransactionClient;

export const RESULT_KINDS = ["REVENUE", "EXPENSE"] as const;

export interface ResultAccount {
  accountNumber: number;
  name: string;
  kind: string;
  /** Zwölf Monate (Index 0 = Januar), Haben positiv. */
  months: number[];
}

export interface ResultYear {
  year: number;
  partial: boolean;
  /** Erster gebuchter Monat (1 bis 12): 1, außer die Buchführung beginnt mitten in diesem Jahr. */
  firstMonth: number;
  accounts: ResultAccount[];
}

export interface ResultSetup {
  chart: AccountingChart;
  start: Date | null;
}

const inputSchema = z.object({ year: z.number().int().min(2000).max(2999), period: z.string().regex(RESULT_PERIOD_PATTERN) });

export function parseResultInput(raw: { year: number; period: ResultPeriod }): { year: number; period: ResultPeriod } {
  const p = inputSchema.safeParse(raw);
  if (!p.success) throw new AccountingError("VALIDATION");
  return p.data;
}

/** Eingerichtete und eingeschaltete Buchhaltung mit Kontenrahmen, sonst fester Fehler. */
export async function resultSetup(tx: Tx, orgId: string): Promise<ResultSetup> {
  const s = await tx.accountingSettings.findUnique({ where: { orgId }, select: { enabled: true, setupCompletedAt: true, chart: true, bookkeepingStart: true } });
  if (!s || s.setupCompletedAt === null) throw new AccountingError("NOT_SET_UP");
  if (!s.enabled) throw new AccountingError("NOT_ENABLED");
  return { chart: s.chart === "SKR04" ? "SKR04" : "SKR03", start: s.bookkeepingStart };
}

/** Erfolgskonten des Jahres; null, wenn es das Geschäftsjahr nicht gibt. */
export async function loadResultYear(tx: Tx, orgId: string, year: number, start: Date | null): Promise<ResultYear | null> {
  const fy = await tx.fiscalYear.findUnique({ where: { orgId_year: { orgId, year } }, select: { completeness: true } });
  if (!fy) return null;
  const accounts = await tx.ledgerAccount.findMany({ where: { orgId, kind: { in: [...RESULT_KINDS] } }, select: { id: true, number: true, name: true, kind: true } });
  const byId = new Map(accounts.map((a) => [a.id, a]));
  const rows = new Map<string, ResultAccount>();
  for (let m = 1; m <= 12; m += 1) {
    const groups = await tx.journalLine.groupBy({
      by: ["ledgerAccountId", "side", "amountCents"],
      where: { orgId, ledgerAccount: { kind: { in: [...RESULT_KINDS] } }, entry: { fiscalYear: year, bookingDate: { gte: berlinMidnight(year, m, 1), lt: berlinMidnight(year, m + 1, 1) } } },
      _count: { _all: true },
    });
    for (const g of groups) {
      const a = byId.get(g.ledgerAccountId);
      if (a === undefined) throw new Error("Erfolgskonto der Buchungszeile fehlt");
      let r = rows.get(a.id);
      if (r === undefined) {
        r = { accountNumber: a.number, name: a.name, kind: a.kind, months: Array.from({ length: 12 }, () => 0) };
        rows.set(a.id, r);
      }
      const cents = g.amountCents * g._count._all;
      r.months[m - 1] += g.side === "C" ? cents : -cents;
    }
  }
  const s = start === null ? null : berlinParts(start);
  return {
    year,
    partial: fy.completeness === "PARTIAL",
    firstMonth: s !== null && s.year === year ? s.month : 1,
    accounts: [...rows.values()].sort((a, b) => a.accountNumber - b.accountNumber),
  };
}

/** Summe der Monate `from` bis `to` (1 bis 12, einschließlich). */
export function monthSum(months: readonly number[], from: number, to: number): number {
  let s = 0;
  for (let m = from; m <= to; m += 1) s += months[m - 1] ?? 0;
  return s;
}

export interface ResultReportOptions {
  year: number;
  period: ResultPeriod;
  now: Date;
}

export interface ResultInput {
  chart: AccountingChart;
  year: number;
  period: ResultPeriod;
  current: ResultYear;
  /** null: kein Geschäftsjahr im Vorjahr. */
  prior: ResultYear | null;
}

/** Geprüfte Eingaben und beide Jahre; fehlt das Berichtsjahr, fester Fehler. */
export async function loadResultInput(tx: Tx, orgId: string, opts: ResultReportOptions): Promise<ResultInput> {
  const { year, period } = parseResultInput(opts);
  if (!(opts.now instanceof Date) || Number.isNaN(opts.now.getTime())) throw new AccountingError("VALIDATION");
  const setup = await resultSetup(tx, orgId);
  const current = await loadResultYear(tx, orgId, year, setup.start);
  if (current === null) throw new AccountingError("FISCAL_YEAR_MISSING");
  return { chart: setup.chart, year, period, current, prior: await loadResultYear(tx, orgId, year - 1, setup.start) };
}
