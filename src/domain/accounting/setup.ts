/**
 * Einrichtungsassistent der Buchhaltung (Backend): Vorschau (rein lesend) und Einrichtung in einer Transaktion.
 *
 * - Kontenrahmen = DATEV-Einstellung `chartOfAccounts` (leer: Vorlage wird in derselben Transaktion uebernommen;
 *   abweichend: CHART_MISMATCH). Nach der ersten Buchung sind Kontenrahmen und Beginn hier gesperrt (CHART_LOCKED/START_LOCKED).
 * - Konten und Kategorien: nur fehlende werden angelegt, vorhandene nie ueberschrieben. Konten ohne belegte Nummer
 *   (und DATEV-Konten ausserhalb des Rahmens) nennt der Bediener; es wird nie geraten.
 * - Geschaeftsjahre vom Beginnjahr bis zum laufenden Jahr, je Jahr mit gewaehlter Versteuerung. Das Beginnjahr mit
 *   Beginn nach dem 01.01. ist PARTIAL.
 * - Eroeffnungswerte: eine Journalbuchung Herkunft IMPORT, Herkunfts-Id `opening:<Beginn>`, Gegenkonto OPENING.
 *   Ein zweiter Lauf legt keine zweite an (Herkunftsschluessel).
 */
import { ZodError } from "zod";
import type { Prisma } from "@/generated/prisma/client";
import { dbInternal } from "@/lib/db";
import { lockOrganization } from "@/lib/db-lock";
import { withChangeLogRetry } from "@/lib/chain-retry";
import { berlinDateKey, berlinMidnight, berlinYear } from "@/lib/berlin-time";
import { appendChangeLog } from "@/domain/audit";
import { applyDatevTemplateWithinTx } from "@/domain/export/datev/mapping";
import { datevTemplateRows, TEMPLATE_BANK_ACCOUNT, TEMPLATE_CASH_ACCOUNT } from "@/domain/export/datev/templates";
import { accountingSetupSchema, bookkeepingStartSchema, type AccountingChart, type AccountingSetupInput, type LedgerKind } from "@/schemas/accounting";
import { chartRows, type ChartRow } from "./chart";
import { writeJournalEntryWithinTx } from "./journal/write";
import { AccountingError } from "./errors";
import { assertSettingsVatChangeAllowedWithinTx } from "./fiscal-year";
import { OPTIONAL_SYSTEM_KEYS, requiredUnnumberedRows, seedAccountsAndCategories, type MissingAccountInput } from "./seed";

type Db = Prisma.TransactionClient;

export const ACCOUNTING_SETTINGS_ENTITY = "ACCOUNTING_SETTINGS";
export const OPENING_ENTRY_TEXT = "Eröffnung";

export interface SystemAccountGap {
  systemKey: string;
  name: string;
  kind: LedgerKind;
}

export interface DatevAccountGap {
  number: number;
  kind: LedgerKind;
  sources: string[];
}

export interface AccountGaps {
  /** Systemkonten ohne belegte Nummer, die der Bediener nennen muss. */
  system: SystemAccountGap[];
  /** Systemkonten ohne Nummer, die nur bei Bedarf gebraucht werden (Buchung des Vorgangs wird sonst blockiert). */
  optional: SystemAccountGap[];
  /** Konten aus der DATEV-Konfiguration (Zuordnung, Bank, Kasse) ohne Sachkonto im Rahmen. */
  datev: DatevAccountGap[];
  /** Genannte Systemkonten, deren Nummer schon ein anderes Konto belegt (Hinweis: andere Nummer waehlen). */
  numberTaken: { systemKey: string; number: number }[];
}

export interface SetupOptions {
  /** Aktueller Zeitpunkt (Tests); bestimmt das laufende Geschaeftsjahr. */
  now?: Date;
  /** Nur fuer Tests: abweichende Kontenrahmenzeilen (z. B. ohne Nummer fuer Nicht-faellig-Konten). */
  chartRowsOverride?: readonly ChartRow[];
}

export interface AccountingSetupPreview {
  chart: AccountingChart;
  datevChart: AccountingChart | null;
  chartMismatch: boolean;
  gaps: AccountGaps;
  /** Jahre vom Beginnjahr bis zum laufenden Jahr, fuer die keine Versteuerung gewaehlt wurde. */
  yearsWithoutTaxation: number[];
  /** Einrichtung waere ohne weitere Eingabe moeglich. */
  canComplete: boolean;
}

export interface AccountingSetupResult {
  accountsCreated: number;
  categoriesCreated: number;
  yearsCreated: number[];
  openingEntryId: string | null;
  /** Es gab schon eine Eroeffnungsbuchung (zweiter Lauf); keine zweite angelegt. */
  openingExisted: boolean;
}

export function parseSetupInput(raw: unknown): AccountingSetupInput {
  try {
    return accountingSetupSchema.parse(raw);
  } catch (e) {
    if (e instanceof ZodError) throw new AccountingError("VALIDATION");
    throw e;
  }
}

/** Beginn (Berliner Mitternacht) und Beginnjahr aus dem Tag `JJJJ-MM-TT`. */
export function parseStart(day: string): { start: Date; year: number; isJanuaryFirst: boolean } {
  const [y, m, d] = day.split("-").map(Number);
  return { start: berlinMidnight(y, m, d), year: y, isJanuaryFirst: m === 1 && d === 1 };
}

function lastRequiredYear(startYear: number, now: Date): number {
  return Math.max(startYear, berlinYear(now));
}

const DATEV_KIND: Record<string, LedgerKind> = { REVENUE: "REVENUE", DOWNPAYMENT: "LIABILITY", MONEY: "MONEY", ROUNDING: "REVENUE" };

/**
 * Luecken im Kontenbestand nach Uebernahme der Vorlage und der genannten Konten.
 * `chart` liefert die Vorlage, falls die DATEV-Konfiguration noch leer ist (dann gilt die Vorlage des Rahmens).
 */
export async function findAccountGaps(
  db: Db,
  orgId: string,
  chart: AccountingChart,
  hasIstYear: boolean,
  provided: readonly MissingAccountInput[],
  rows: readonly ChartRow[] = chartRows(chart),
): Promise<AccountGaps> {
  const existing = await db.ledgerAccount.findMany({ where: { orgId }, select: { number: true, systemKey: true } });
  const numbers = new Set<number>(existing.map((a) => a.number));
  const keys = new Set<string>(existing.flatMap((a) => (a.systemKey ? [a.systemKey] : [])));
  for (const r of rows) {
    if (r.number === null) continue;
    numbers.add(r.number);
    if (r.systemKey) keys.add(r.systemKey);
  }
  const takenNumbers = new Set(numbers);
  const numberTaken: { systemKey: string; number: number }[] = [];
  for (const p of provided) {
    // Ein Systemkonto zaehlt nur, wenn es mit der genannten Nummer tatsaechlich angelegt werden kann.
    if (p.systemKey && !keys.has(p.systemKey) && takenNumbers.has(p.number)) {
      numberTaken.push({ systemKey: p.systemKey, number: p.number });
      continue;
    }
    numbers.add(p.number);
    if (p.systemKey) keys.add(p.systemKey);
  }

  const system = requiredUnnumberedRows(rows, hasIstYear)
    .filter((r) => r.systemKey !== undefined && !keys.has(r.systemKey))
    .map((r) => ({ systemKey: r.systemKey as string, name: r.name, kind: r.kind }));
  const optional = rows
    .filter((r) => r.number === null && r.systemKey !== undefined && OPTIONAL_SYSTEM_KEYS.includes(r.systemKey) && !keys.has(r.systemKey))
    .map((r) => ({ systemKey: r.systemKey as string, name: r.name, kind: r.kind }));

  const needed = new Map<number, { kind: LedgerKind; sources: string[] }>();
  const need = (number: number | null, kind: LedgerKind, source: string) => {
    if (number === null) return;
    const entry = needed.get(number);
    if (entry) entry.sources.push(source);
    else needed.set(number, { kind, sources: [source] });
  };
  const settings = await db.datevSettings.findUnique({ where: { orgId }, select: { chartOfAccounts: true, bankAccount: true, cashAccount: true } });
  if (settings && settings.chartOfAccounts !== null) {
    const mapping = await db.datevAccountMapping.findMany({ where: { orgId }, select: { kind: true, key: true, account: true } });
    for (const m of mapping) need(m.account, DATEV_KIND[m.kind] ?? "ASSET", `Zuordnung ${m.kind} ${m.key}`);
    need(settings.bankAccount, "MONEY", "Bankkonto");
    need(settings.cashAccount, "MONEY", "Kassenkonto");
  } else {
    for (const r of datevTemplateRows(chart)) need(r.account, DATEV_KIND[r.kind] ?? "ASSET", `Zuordnung ${r.kind} ${r.key}`);
    need(TEMPLATE_BANK_ACCOUNT[chart], "MONEY", "Bankkonto");
    need(TEMPLATE_CASH_ACCOUNT[chart], "MONEY", "Kassenkonto");
  }
  const datev: DatevAccountGap[] = [];
  for (const [number, v] of [...needed.entries()].sort((a, b) => a[0] - b[0])) {
    if (!numbers.has(number)) datev.push({ number, kind: v.kind, sources: v.sources });
  }
  return { system, optional, datev, numberTaken };
}

function gapsEmpty(g: AccountGaps): boolean {
  return g.system.length === 0 && g.datev.length === 0 && g.numberTaken.length === 0;
}

async function existingIstYear(db: Db, orgId: string): Promise<boolean> {
  return (await db.fiscalYear.count({ where: { orgId, taxation: "IST" } })) > 0;
}

/** Rein lesend: was fehlt noch, bevor `completeAccountingSetup` laufen kann. */
export async function previewAccountingSetup(orgId: string, rawInput: unknown, options: SetupOptions = {}): Promise<AccountingSetupPreview> {
  const input = parseSetupInput(rawInput);
  const now = options.now ?? new Date();
  const { year: startYear } = parseStart(input.bookkeepingStart);
  const rows = options.chartRowsOverride ?? chartRows(input.chart);
  return dbInternal.$transaction(async (tx) => {
    const datev = await tx.datevSettings.findUnique({ where: { orgId }, select: { chartOfAccounts: true } });
    const datevChart = datev?.chartOfAccounts === "SKR03" || datev?.chartOfAccounts === "SKR04" ? datev.chartOfAccounts : null;
    const hasIst = input.years.some((y) => y.taxation === "IST") || (await existingIstYear(tx, orgId));
    const gaps = await findAccountGaps(tx, orgId, input.chart, hasIst, input.missingAccounts, rows);
    const chosen = new Set(input.years.map((y) => y.year));
    const existingYears = new Set((await tx.fiscalYear.findMany({ where: { orgId }, select: { year: true } })).map((y) => y.year));
    const yearsWithoutTaxation: number[] = [];
    for (let y = startYear; y <= lastRequiredYear(startYear, now); y++) if (!chosen.has(y) && !existingYears.has(y)) yearsWithoutTaxation.push(y);
    const chartMismatch = datevChart !== null && datevChart !== input.chart;
    return {
      chart: input.chart,
      datevChart,
      chartMismatch,
      gaps,
      yearsWithoutTaxation,
      canComplete: !chartMismatch && gapsEmpty(gaps) && yearsWithoutTaxation.length === 0,
    };
  });
}

async function hasJournalEntries(tx: Db, orgId: string): Promise<boolean> {
  return (await tx.journalEntry.findFirst({ where: { orgId }, select: { id: true } })) !== null;
}

async function applyYears(
  tx: Db,
  orgId: string,
  input: AccountingSetupInput,
  startYear: number,
  startIsJanuaryFirst: boolean,
  now: Date,
): Promise<number[]> {
  const seen = new Set<number>();
  for (const y of input.years) {
    if (seen.has(y.year) || y.year < startYear) throw new AccountingError("VALIDATION");
    seen.add(y.year);
  }
  // Jedes Jahr vom Beginn bis heute braucht eine gewaehlte Versteuerung.
  for (let y = startYear; y <= lastRequiredYear(startYear, now); y++) if (!seen.has(y)) throw new AccountingError("VALIDATION");

  const existing = await tx.fiscalYear.findMany({ where: { orgId }, select: { year: true, taxation: true } });
  const byYear = new Map(existing.map((y) => [y.year, y.taxation]));
  const created: number[] = [];
  for (const y of [...input.years].sort((a, b) => a.year - b.year)) {
    const current = byYear.get(y.year);
    if (current === undefined) {
      const completeness = y.year === startYear && !startIsJanuaryFirst ? "PARTIAL" : y.completeness;
      await tx.fiscalYear.create({ data: { orgId, year: y.year, taxation: y.taxation, completeness }, select: { id: true } });
      created.push(y.year);
    } else if (current !== y.taxation) {
      const hit = await tx.journalEntry.findFirst({ where: { orgId, fiscalYear: y.year }, select: { id: true } });
      if (hit) throw new AccountingError("TAXATION_LOCKED");
      await tx.fiscalYear.update({ where: { orgId_year: { orgId, year: y.year } }, data: { taxation: y.taxation }, select: { id: true } });
    }
  }
  return created;
}

async function bookOpening(
  tx: Db,
  orgId: string,
  input: AccountingSetupInput,
  start: Date,
  actor: string,
  now: Date,
): Promise<{ id: string | null; existed: boolean }> {
  const balances = input.openingBalances.filter((b) => b.cents > 0);
  if (balances.length === 0) return { id: null, existed: false };
  const opening = await tx.ledgerAccount.findFirst({ where: { orgId, systemKey: "OPENING" }, select: { number: true } });
  if (!opening) throw new AccountingError("VALIDATION");
  if (balances.some((b) => b.accountNumber === opening.number)) throw new AccountingError("VALIDATION");
  let debit = 0;
  let credit = 0;
  for (const b of balances) {
    if (b.side === "D") debit += b.cents;
    else credit += b.cents;
  }
  const lines = balances.map((b) => ({ accountNumber: b.accountNumber, side: b.side, amountCents: b.cents }));
  const diff = debit - credit;
  if (diff !== 0) lines.push({ accountNumber: opening.number, side: diff > 0 ? "C" : "D", amountCents: Math.abs(diff) });
  const day = input.bookkeepingStart;
  try {
    const written = await writeJournalEntryWithinTx(
      tx,
      orgId,
      { origin: "IMPORT", originId: `opening:${day}`, documentDate: start, bookingDate: start, text: OPENING_ENTRY_TEXT, lines },
      { actor, now },
    );
    return { id: written.id, existed: false };
  } catch (e) {
    // Die Herkunftspruefung wirft vor jedem Schreiben; die Transaktion bleibt benutzbar.
    if (e instanceof AccountingError && e.code === "DUPLICATE_ORIGIN") {
      const sig = (l: { accountNumber: number; side: string; amountCents: number }) => `${l.accountNumber}|${l.side}|${l.amountCents}`;
      const current = await tx.journalEntry.findFirst({
        where: { orgId, origin: "IMPORT", originId: `opening:${day}`, reversesEntryId: null, reversedBy: { is: null } },
        select: { lines: { select: { accountNumber: true, side: true, amountCents: true } } },
      });
      const a = (current?.lines ?? []).map(sig).sort().join(",");
      const b = lines.map(sig).sort().join(",");
      if (a !== b) throw new AccountingError("OPENING_DIFFERS");
      return { id: null, existed: true };
    }
    throw e;
  }
}

/** Richtet die Buchhaltung ein (siehe Kopfkommentar). Idempotent; wiederholbar bis zur ersten Buchung ohne Einschraenkung. */
export async function completeAccountingSetup(
  orgId: string,
  rawInput: unknown,
  actor: string,
  options: SetupOptions = {},
): Promise<AccountingSetupResult> {
  const input = parseSetupInput(rawInput);
  const who = actor.trim();
  if (who.length === 0 || who.length > 200) throw new AccountingError("VALIDATION");
  const now = options.now ?? new Date();
  const { start, year: startYear, isJanuaryFirst } = parseStart(input.bookkeepingStart);
  const rows = options.chartRowsOverride ?? chartRows(input.chart);

  return withChangeLogRetry(() =>
    dbInternal.$transaction(async (tx) => {
      await lockOrganization(tx, orgId);
      const existing = await tx.accountingSettings.findUnique({
        where: { orgId },
        select: { id: true, chart: true, bookkeepingStart: true, setupCompletedAt: true, vatPeriod: true, permanentExtension: true, creditorMode: true },
      });
      const booked = await hasJournalEntries(tx, orgId);
      const chartChanged = existing?.chart != null && existing.chart !== input.chart;
      const startChanged = existing?.bookkeepingStart != null && existing.bookkeepingStart.getTime() !== start.getTime();
      if (chartChanged && booked) throw new AccountingError("CHART_LOCKED");
      if (startChanged && booked) throw new AccountingError("START_LOCKED");

      const datev = await tx.datevSettings.findUnique({ where: { orgId }, select: { chartOfAccounts: true } });
      if (datev?.chartOfAccounts && datev.chartOfAccounts !== input.chart) throw new AccountingError("CHART_MISMATCH");

      const hasIst = input.years.some((y) => y.taxation === "IST") || (await existingIstYear(tx, orgId));
      const gaps = await findAccountGaps(tx, orgId, input.chart, hasIst, input.missingAccounts, rows);
      if (!gapsEmpty(gaps)) throw new AccountingError("VALIDATION");
      // Kontenart fuer genannte DATEV-Konten ohne eigene Angabe aus der Konfiguration (vor Uebernahme der Vorlage lesen).
      const unprovided = await findAccountGaps(tx, orgId, input.chart, hasIst, [], rows);
      const kindByNumber = new Map(unprovided.datev.map((g) => [g.number, g.kind]));

      if (!datev?.chartOfAccounts) await applyDatevTemplateWithinTx(tx, orgId, input.chart, who);

      const missing: MissingAccountInput[] = input.missingAccounts.map((m) => ({ ...m, kind: m.kind ?? kindByNumber.get(m.number) }));

      const settingsData = {
        vatPeriod: input.vatPeriod,
        permanentExtension: input.permanentExtension,
        creditorMode: input.creditorMode,
      };
      // USt-Sperre nach markierter Meldung auch auf diesem Weg (Jahre ohne eigene Werte übernehmen die Firmeneinstellung).
      if (existing) await assertSettingsVatChangeAllowedWithinTx(tx, orgId, existing, settingsData);
      if (!existing) {
        await tx.accountingSettings.create({
          data: { orgId, chart: input.chart, bookkeepingStart: start, ...settingsData, setupCompletedAt: now, setupBy: who },
          select: { id: true },
        });
      } else {
        await tx.accountingSettings.update({
          where: { orgId },
          data: {
            ...settingsData,
            ...(existing.chart !== input.chart ? { chart: input.chart } : {}),
            ...(startChanged || existing.bookkeepingStart === null ? { bookkeepingStart: start } : {}),
            ...(existing.setupCompletedAt ? {} : { setupCompletedAt: now, setupBy: who }),
          },
          select: { id: true },
        });
      }

      const seeded = await seedAccountsAndCategories(tx, orgId, input.chart, missing, rows);
      const yearsCreated = await applyYears(tx, orgId, input, startYear, isJanuaryFirst, now);
      const opening = await bookOpening(tx, orgId, input, start, who, now);

      const settingsRow = await tx.accountingSettings.findUniqueOrThrow({ where: { orgId }, select: { id: true } });
      await appendChangeLog(tx, {
        orgId,
        entity: ACCOUNTING_SETTINGS_ENTITY,
        entityId: settingsRow.id,
        action: "SETUP",
        actor: who,
        at: now,
        diff: {
          chart: input.chart,
          bookkeepingStart: input.bookkeepingStart,
          vatPeriod: input.vatPeriod,
          permanentExtension: input.permanentExtension,
          creditorMode: input.creditorMode,
          previous: existing ? { vatPeriod: existing.vatPeriod, permanentExtension: existing.permanentExtension, creditorMode: existing.creditorMode } : null,
          years: input.years.map((y) => ({ year: y.year, taxation: y.taxation })),
          accountsCreated: seeded.accountsCreated,
          categoriesCreated: seeded.categoriesCreated,
          yearsCreated,
          openingEntryId: opening.id,
        },
      });
      return {
        accountsCreated: seeded.accountsCreated,
        categoriesCreated: seeded.categoriesCreated,
        yearsCreated,
        openingEntryId: opening.id,
        openingExisted: opening.existed,
      };
    }),
  );
}

/**
 * Buchfuehrungsbeginn nach der Einrichtung aendern. Ist schon gebucht, geht es nur noch nach hinten (START_LOCKED), hoechstens
 * bis zum Tag der ersten Buchung (START_AFTER_BOOKING) und ohne geschlossene Monate (START_PERIOD_CLOSED): Das Journal bleibt
 * dabei unberuehrt, und keine Buchung liegt vor dem Beginn. Das Beginnjahr muss als
 * Geschaeftsjahr angelegt sein (die Versteuerung wird nie geraten), der Tag nicht in der Zukunft liegen. Jahre, die der neue
 * Beginn nicht ganz abdeckt, werden PARTIAL, ganz abgedeckte COMPLETE; geaenderte Jahre verlieren eine fruehere Bestaetigung.
 * Wegen des alten Beginns uebergangene und blockierte Aufgaben werden wieder offen; der naechste Lauf prueft sie neu.
 */
export async function changeBookkeepingStart(orgId: string, rawInput: unknown, actor: string, options: { now?: Date } = {}): Promise<void> {
  const parsed = bookkeepingStartSchema.safeParse(rawInput);
  const who = actor.trim();
  if (!parsed.success || who.length === 0 || who.length > 200) throw new AccountingError("VALIDATION");
  const day = parsed.data.bookkeepingStart;
  const now = options.now ?? new Date();
  const { start, year: startYear, isJanuaryFirst } = parseStart(day);
  if (start.getTime() > now.getTime()) throw new AccountingError("VALIDATION");
  await withChangeLogRetry(() =>
    dbInternal.$transaction(async (tx) => {
      await lockOrganization(tx, orgId);
      const row = await tx.accountingSettings.findUnique({ where: { orgId }, select: { id: true, bookkeepingStart: true, setupCompletedAt: true } });
      if (!row?.setupCompletedAt) throw new AccountingError("NOT_SET_UP");
      if (row.bookkeepingStart?.getTime() === start.getTime()) return;
      const first = await tx.journalEntry.findFirst({ where: { orgId }, orderBy: { bookingDate: "asc" }, select: { bookingDate: true } });
      if (first) {
        if (row.bookkeepingStart === null || start.getTime() < row.bookkeepingStart.getTime()) throw new AccountingError("START_LOCKED");
        if (first.bookingDate.getTime() < start.getTime()) throw new AccountingError("START_AFTER_BOOKING");
        if ((await tx.accountingPeriod.count({ where: { orgId, status: "CLOSED" } })) > 0) throw new AccountingError("START_PERIOD_CLOSED");
      }
      const years = await tx.fiscalYear.findMany({ where: { orgId }, select: { year: true, completeness: true } });
      if (!years.some((y) => y.year === startYear)) throw new AccountingError("FISCAL_YEAR_MISSING");
      const changedYears: { year: number; completeness: string }[] = [];
      for (const y of years) {
        const completeness = y.year < startYear || (y.year === startYear && !isJanuaryFirst) ? "PARTIAL" : "COMPLETE";
        if (y.completeness === completeness) continue;
        await tx.fiscalYear.update({
          where: { orgId_year: { orgId, year: y.year } },
          data: { completeness, completenessConfirmedAt: null, completenessConfirmedBy: null, completenessReason: null },
          select: { id: true },
        });
        changedYears.push({ year: y.year, completeness });
      }
      await tx.accountingSettings.update({ where: { orgId }, data: { bookkeepingStart: start }, select: { id: true } });
      await tx.postingTask.updateMany({
        where: { orgId, OR: [{ status: "SKIPPED", reasonCode: "BEFORE_START" }, { status: "BLOCKED" }] },
        data: { status: "PENDING", reasonCode: null, reasonText: null, retryAfter: null, attempts: 0 },
      });
      await appendChangeLog(tx, {
        orgId,
        entity: ACCOUNTING_SETTINGS_ENTITY,
        entityId: row.id,
        action: "BOOKKEEPING_START",
        actor: who,
        at: now,
        diff: { from: row.bookkeepingStart ? berlinDateKey(row.bookkeepingStart) : null, to: day, years: changedYears },
      });
    }),
  );
}
