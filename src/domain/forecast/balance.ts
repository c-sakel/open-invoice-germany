/**
 * Bekannter Kontostand heute: je Bankkonto der juengste Saldo aus dem Kontoauszug plus spaetere Umsaetze, dazu die Kassen.
 * Gibt es keinen Saldo, gilt der von Hand eingetragene Stand; ohne beides null, nie 0. Ein spaeter von Hand eingetragener
 * Stand geht dem Auszug vor.
 */
import { dbInternal } from "@/lib/db";
import { berlinDateKey } from "@/lib/berlin-time";
import { withChangeLogRetry } from "@/lib/chain-retry";
import { lockOrganization } from "@/lib/db-lock";
import { maskIban, normalizeIban } from "@/lib/iban";
import { isoDayDate, isoDayOf } from "@/lib/iso-day";
import { appendChangeLog } from "@/domain/audit";
import { ValidationError } from "@/domain/errors";
import { statementPoints } from "@/domain/accounting/bank/balance-check";
import { listCashBooks } from "@/domain/accounting/cash/read";

export interface BalancePart {
  kind: "BANK" | "MANUAL" | "CASH";
  /** Maskierte IBAN, Name der Kasse oder "Konto". */
  label: string;
  /** Tag des Saldos; Kasse: heute. */
  asOf: string;
  cents: number;
}

export interface StartBalance {
  parts: BalancePart[];
  totalCents: number;
  /** Aeltester Bankstand. */
  asOf: string;
}

export interface BalanceResult {
  /** null = Kontostand unbekannt. */
  balance: StartBalance | null;
  /** Konten mit Umsaetzen, aber ohne Saldo im Auszug (maskiert). */
  withoutBalance: string[];
}

/** Umsaetze nach dem Saldotag; nur aus Auszuegen, die auch die Ausgaben enthalten. */
async function movementSince(orgId: string, iban: string, rawIbans: readonly string[], day: string, today: string): Promise<{ cents: number; last: string }> {
  const rows = await dbInternal.bankTransaction.findMany({
    where: { orgId, accountIban: { in: [...rawIbans, iban] }, currency: "EUR", bookingDate: { gt: isoDayDate(day), lte: isoDayDate(today) }, import: { is: { debitsIncluded: true } } },
    select: { direction: true, amountCents: true, bookingDate: true },
  });
  return rows.reduce((sum, r) => ({ cents: sum.cents + (r.direction === "CRDT" ? r.amountCents : -r.amountCents), last: isoDayOf(r.bookingDate) > sum.last ? isoDayOf(r.bookingDate) : sum.last }), { cents: 0, last: day });
}

export async function startBalance(orgId: string, now: Date = new Date()): Promise<BalanceResult> {
  const today = berlinDateKey(now);
  const [balances, accounts, manual, books] = await Promise.all([
    dbInternal.bankStatementBalance.findMany({ where: { orgId, currency: "EUR" }, select: { accountIban: true, importId: true, statementRef: true, code: true, balanceDate: true, amountCents: true, createdAt: true } }),
    dbInternal.bankTransaction.groupBy({ by: ["accountIban"], where: { orgId } }),
    dbInternal.cashForecastSettings.findUnique({ where: { orgId } }),
    listCashBooks(orgId),
  ]);
  const rawOf = new Map<string, string[]>();
  for (const a of accounts) rawOf.set(normalizeIban(a.accountIban), [...(rawOf.get(normalizeIban(a.accountIban)) ?? []), a.accountIban]);
  const byIban = new Map<string, typeof balances>();
  for (const b of balances) byIban.set(normalizeIban(b.accountIban), [...(byIban.get(normalizeIban(b.accountIban)) ?? []), b]);

  const bank: BalancePart[] = [];
  for (const [iban, rows] of [...byIban].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const latest = statementPoints(rows, today).at(-1);
    if (latest === undefined) continue;
    const later = await movementSince(orgId, iban, rawOf.get(iban) ?? [], latest.date, today);
    bank.push({ kind: "BANK", label: maskIban(iban), asOf: later.last, cents: latest.cents + later.cents });
  }
  const known = new Set(bank.map((b) => b.label));
  const withoutBalance = [...rawOf.keys()].map(maskIban).filter((label) => !known.has(label)).sort();

  const cash = books.filter((b) => !b.archived && b.currency === "EUR").map((b): BalancePart => ({ kind: "CASH", label: b.name, asOf: today, cents: b.balanceCents }));
  const manualDay = manual ? isoDayOf(manual.manualBalanceOn) : null;
  const newest = bank.map((b) => b.asOf).sort().at(-1);
  let money = bank;
  if (manual && manualDay !== null && (newest === undefined || manualDay > newest)) money = [{ kind: "MANUAL", label: "von Hand eingetragen", asOf: manualDay, cents: manual.manualBalanceCents }];
  if (money.length === 0) return { balance: null, withoutBalance };
  const parts = [...money, ...cash];
  return { balance: { parts, totalCents: parts.reduce((sum, p) => sum + p.cents, 0), asOf: money.map((p) => p.asOf).sort()[0]! }, withoutBalance: money[0]!.kind === "MANUAL" ? [] : withoutBalance };
}

const MAX_CENTS = 2_147_483_647;

/** Traegt den heutigen Stand aller Bankkonten zusammen ein (nur fuer die Vorschau, keine Buchung). */
export async function setManualBalance(orgId: string, cents: number, actor: string, now: Date = new Date()): Promise<void> {
  if (!Number.isInteger(cents) || Math.abs(cents) > MAX_CENTS) throw new ValidationError("Bitte einen gültigen Betrag eingeben.");
  const day = berlinDateKey(now);
  const data = { manualBalanceCents: cents, manualBalanceOn: isoDayDate(day), updatedBy: actor };
  await withChangeLogRetry(() =>
    dbInternal.$transaction(async (tx) => {
      await lockOrganization(tx, orgId);
      await tx.cashForecastSettings.upsert({ where: { orgId }, create: { orgId, ...data }, update: data, select: { orgId: true } });
      await appendChangeLog(tx, { orgId, entity: "CASH_FORECAST", entityId: orgId, action: "BALANCE", actor, at: now, diff: { cents, day } });
    }),
  );
}
