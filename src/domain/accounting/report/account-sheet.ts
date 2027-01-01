/**
 * Kontenblatt: alle Buchungen eines Kontos in einem Zeitraum mit laufendem Saldo, rein lesend.
 *
 * - Anfangsstand: bei Bestandskonten der Saldo der Vorjahre (wie Summen und Salden), dazu immer die Monate des Jahres vor
 *   dem Zeitraum. Erfolgs-, Privat- und Vortragskonten beginnen jedes Jahr bei null.
 * - Endstand des ganzen Jahres = Saldo des Kontos in Summen und Salden.
 * - Vorzeichen: Soll positiv, Haben negativ. Reihenfolge: Buchungstag, Buchungsnummer, Zeile.
 * - Seitenweise (`offset`, `limit`); Anfangs- und Endstand und Summen gelten immer für den ganzen Zeitraum.
 */
import { readTransaction } from "@/lib/db-read";
import { z } from "zod";
import type { Prisma } from "@/generated/prisma/client";
import { dbInternal } from "@/lib/db";
import { berlinDateKey, berlinMidnight } from "@/lib/berlin-time";
import { chunkIds } from "@/lib/id-filter";
import { AccountingError } from "../errors";
import { documentRefs, type DocumentRef } from "../journal/document-refs";
import { CARRIED_KINDS } from "./balances";
import { periodMonths, resultPeriodLabel, RESULT_PERIOD_PATTERN, type ResultPeriod } from "./bwa/period";
import { resultSetup } from "./bwa/load";
import { reportHeaderTexts, REPORT_TX_OPTIONS, type ReportHeaderTexts } from "./common";

type Tx = Prisma.TransactionClient;

/** Höchstzahl je Abruf (Oberfläche und API); der CSV- und PDF-Export liest alles. */
export const ACCOUNT_SHEET_PAGE = 200;

export interface AccountSheetRow {
  entryId: string;
  /** Berliner Buchungstag (ISO). */
  bookingDate: string;
  /** `laufende Nummer/Jahr`. */
  entryNumber: string;
  text: string;
  origin: string;
  document: DocumentRef | null;
  /** Konten der Gegenseite, aufsteigend. */
  counterAccounts: number[];
  debitCents: number;
  creditCents: number;
  /** Saldo nach dieser Zeile (Soll positiv). */
  balanceCents: number;
}

export interface AccountSheet {
  year: number;
  period: ResultPeriod;
  periodLabel: string;
  account: { number: number; name: string; kind: string };
  header: ReportHeaderTexts;
  openingCents: number;
  debitCents: number;
  creditCents: number;
  closingCents: number;
  /** Zeilen im ganzen Zeitraum. */
  total: number;
  offset: number;
  rows: AccountSheetRow[];
}

export interface AccountSheetOptions {
  account: number;
  year: number;
  period?: ResultPeriod;
  offset?: number;
  /** null: alle Zeilen (Export). */
  limit?: number | null;
}

const optionsSchema = z.object({
  account: z.number().int().min(1).max(99_999_999),
  year: z.number().int().min(2000).max(2999),
  period: z.string().regex(RESULT_PERIOD_PATTERN).default("YEAR"),
  offset: z.number().int().min(0).max(10_000_000).default(0),
  limit: z.number().int().min(1).max(1000).nullable().default(ACCOUNT_SHEET_PAGE),
});

export async function getAccountSheet(orgId: string, opts: AccountSheetOptions): Promise<AccountSheet> {
  return readTransaction((tx) => accountSheetWithinTx(tx, orgId, opts), REPORT_TX_OPTIONS);
}

export async function accountSheetWithinTx(tx: Tx, orgId: string, raw: AccountSheetOptions): Promise<AccountSheet> {
  const parsed = optionsSchema.safeParse(raw);
  if (!parsed.success) throw new AccountingError("VALIDATION");
  const o = parsed.data;
  await resultSetup(tx, orgId);
  const fy = await tx.fiscalYear.findUnique({ where: { orgId_year: { orgId, year: o.year } }, select: { completeness: true } });
  if (!fy) throw new AccountingError("FISCAL_YEAR_MISSING");
  const account = await tx.ledgerAccount.findUnique({ where: { orgId_number: { orgId, number: o.account } }, select: { id: true, number: true, name: true, kind: true } });
  if (!account) throw new AccountingError("ACCOUNT_UNKNOWN");

  const { from, to } = periodMonths(o.period);
  const start = berlinMidnight(o.year, from, 1);
  const end = berlinMidnight(o.year, to + 1, 1);

  const before: Prisma.JournalEntryWhereInput[] = [];
  if (CARRIED_KINDS.has(account.kind)) before.push({ fiscalYear: { lt: o.year } });
  if (from > 1) before.push({ fiscalYear: o.year, bookingDate: { lt: start } });
  let openingCents = 0;
  if (before.length > 0) {
    const groups = await tx.journalLine.groupBy({ by: ["side", "amountCents"], where: { orgId, ledgerAccountId: account.id, entry: { OR: before } }, _count: { _all: true } });
    for (const g of groups) openingCents += (g.side === "D" ? 1 : -1) * g.amountCents * g._count._all;
  }

  const lines = await tx.journalLine.findMany({
    where: { orgId, ledgerAccountId: account.id, entry: { fiscalYear: o.year, bookingDate: { gte: start, lt: end } } },
    orderBy: [{ entry: { bookingDate: "asc" } }, { entry: { seq: "asc" } }, { lineNo: "asc" }],
    select: { entryId: true, side: true, amountCents: true },
  });
  let balance = openingCents;
  let debitCents = 0;
  let creditCents = 0;
  const running = lines.map((l) => {
    const debit = l.side === "D" ? l.amountCents : 0;
    const credit = l.side === "D" ? 0 : l.amountCents;
    debitCents += debit;
    creditCents += credit;
    balance += debit - credit;
    return { entryId: l.entryId, side: l.side, debitCents: debit, creditCents: credit, balanceCents: balance };
  });
  const page = o.limit === null ? running.slice(o.offset) : running.slice(o.offset, o.offset + o.limit);

  const entries = new Map<string, { id: string; seq: number; fiscalYear: number; bookingDate: Date; text: string; origin: string; originId: string | null; lines: { accountNumber: number; side: string }[] }>();
  for (const ids of chunkIds(page.map((p) => p.entryId))) {
    const rows = await tx.journalEntry.findMany({
      where: { orgId, id: { in: ids } },
      select: { id: true, seq: true, fiscalYear: true, bookingDate: true, text: true, origin: true, originId: true, lines: { select: { accountNumber: true, side: true } } },
    });
    for (const e of rows) entries.set(e.id, e);
  }
  const refs = await documentRefs(tx, orgId, [...entries.values()]);
  const rows = page.map((p): AccountSheetRow => {
    const e = entries.get(p.entryId);
    if (e === undefined) throw new Error("Kontenblatt: Buchung der Zeile fehlt");
    return {
      entryId: e.id,
      bookingDate: berlinDateKey(e.bookingDate),
      entryNumber: `${e.seq}/${e.fiscalYear}`,
      text: e.text,
      origin: e.origin,
      document: refs.get(e.id) ?? null,
      counterAccounts: [...new Set(e.lines.filter((l) => l.side !== p.side).map((l) => l.accountNumber))].sort((a, b) => a - b),
      debitCents: p.debitCents,
      creditCents: p.creditCents,
      balanceCents: p.balanceCents,
    };
  });
  return {
    year: o.year,
    period: o.period,
    periodLabel: resultPeriodLabel(o.period, o.year),
    account: { number: account.number, name: account.name, kind: account.kind },
    header: reportHeaderTexts(fy.completeness === "PARTIAL"),
    openingCents,
    debitCents,
    creditCents,
    closingCents: openingCents + debitCents - creditCents,
    total: running.length,
    offset: o.offset,
    rows,
  };
}

export interface SheetAccountOption {
  number: number;
  name: string;
  kind: string;
}

/** Konten mit Buchungen (für die Auswahl), aufsteigend. */
export async function listBookedAccounts(orgId: string): Promise<SheetAccountOption[]> {
  return dbInternal.ledgerAccount.findMany({ where: { orgId, lines: { some: {} } }, select: { number: true, name: true, kind: true }, orderBy: { number: "asc" } });
}
