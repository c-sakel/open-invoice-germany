/**
 * Summen- und Saldenliste eines Geschäftsjahres aus dem Journal (rein lesend): je Konto Vortrag, Soll, Haben und Saldo.
 *
 * - Umsätze: alle Buchungszeilen des Geschäftsjahres; Summe Soll = Summe Haben (jede Buchung ist ausgeglichen).
 * - Vortrag: Saldo aller Vorjahre, nur für Bestandskonten (Geld, Anlagen und Forderungen, Verbindlichkeiten, Steuern).
 *   Erfolgs-, Privat- und Vortragskonten beginnen jedes Jahr bei null; der Vortrag ergibt deshalb in Summe nicht null.
 * - Vorzeichen: Soll positiv, Haben negativ. Die Datenbank zählt nur gleiche Beträge; summiert wird in
 *   JavaScript (eine Datenbanksumme über int4 kann überlaufen).
 */
import { readTransaction } from "@/lib/db-read";
import { z } from "zod";
import type { Prisma } from "@/generated/prisma/client";
import { AccountingError } from "../errors";
import { reportHeaderTexts, REPORT_TX_OPTIONS, type ReportHeaderTexts } from "./common";

type Tx = Prisma.TransactionClient;

/** Bestandskonten: ihr Saldo geht ins nächste Jahr über. */
export const CARRIED_KINDS: ReadonlySet<string> = new Set(["MONEY", "ASSET", "LIABILITY", "TAX"]);

export interface BalanceRow {
  accountNumber: number;
  name: string;
  kind: string;
  /** Saldo der Vorjahre (Soll positiv); 0 bei Konten ohne Vortrag. */
  openingCents: number;
  debitCents: number;
  creditCents: number;
  /** Vortrag + Soll − Haben. */
  balanceCents: number;
}

export interface BalanceReport {
  year: number;
  header: ReportHeaderTexts;
  rows: BalanceRow[];
  totals: { debitCents: number; creditCents: number };
}

export async function getAccountBalances(orgId: string, year: number): Promise<BalanceReport> {
  return readTransaction((tx) => accountBalancesWithinTx(tx, orgId, year), REPORT_TX_OPTIONS);
}

export async function accountBalancesWithinTx(tx: Tx, orgId: string, rawYear: number): Promise<BalanceReport> {
  const parsed = z.number().int().min(2000).max(2999).safeParse(rawYear);
  if (!parsed.success) throw new AccountingError("VALIDATION");
  const year = parsed.data;
  const fy = await tx.fiscalYear.findUnique({ where: { orgId_year: { orgId, year } }, select: { completeness: true } });
  if (!fy) throw new AccountingError("FISCAL_YEAR_MISSING");

  const [current, prior, accounts] = await Promise.all([
    tx.journalLine.groupBy({ by: ["accountNumber", "side", "amountCents"], where: { orgId, entry: { fiscalYear: year } }, _count: { _all: true } }),
    tx.journalLine.groupBy({ by: ["accountNumber", "side", "amountCents"], where: { orgId, entry: { fiscalYear: { lt: year } } }, _count: { _all: true } }),
    tx.ledgerAccount.findMany({ where: { orgId }, select: { number: true, name: true, kind: true } }),
  ]);
  const byNumber = new Map(accounts.map((a) => [a.number, a]));
  const rows = new Map<number, BalanceRow>();
  const ensure = (accountNumber: number): BalanceRow => {
    let r = rows.get(accountNumber);
    if (r === undefined) {
      const a = byNumber.get(accountNumber);
      r = { accountNumber, name: a?.name ?? "", kind: a?.kind ?? "", openingCents: 0, debitCents: 0, creditCents: 0, balanceCents: 0 };
      rows.set(accountNumber, r);
    }
    return r;
  };
  for (const g of prior) {
    if (!CARRIED_KINDS.has(byNumber.get(g.accountNumber)?.kind ?? "")) continue;
    const cents = g.amountCents * g._count._all;
    ensure(g.accountNumber).openingCents += g.side === "D" ? cents : -cents;
  }
  for (const g of current) {
    const r = ensure(g.accountNumber);
    if (g.side === "D") r.debitCents += g.amountCents * g._count._all;
    else r.creditCents += g.amountCents * g._count._all;
  }
  const list = [...rows.values()].filter((r) => r.openingCents !== 0 || r.debitCents !== 0 || r.creditCents !== 0).sort((a, b) => a.accountNumber - b.accountNumber);
  for (const r of list) r.balanceCents = r.openingCents + r.debitCents - r.creditCents;
  return {
    year,
    header: reportHeaderTexts(fy.completeness === "PARTIAL"),
    rows: list,
    totals: { debitCents: list.reduce((s, r) => s + r.debitCents, 0), creditCents: list.reduce((s, r) => s + r.creditCents, 0) },
  };
}
