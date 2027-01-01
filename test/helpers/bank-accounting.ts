/**
 * Fixtures fuer Bankzuordnung mit Buchhaltung: Firma mit eingeschalteter Buchhaltung (echte Dienste), Geldkonto je IBAN,
 * Bankumsaetze und Auswertungen des Journals. Fiktive IBANs mit gueltiger Pruefziffer, fiktive Namen, kein Netz.
 */
import { randomUUID } from "node:crypto";
import { dbInternal } from "@/lib/db";
import { setLedgerIban } from "@/domain/accounting/bank/money-accounts";
import { checkAllocationInvariantWithinTx, type AllocationInvariant } from "@/domain/accounting/bank/invariant";
import { AccountingError } from "@/domain/accounting/errors";
import { BankAllocationError, BankConflictError } from "@/domain/bank/errors";
import { NotFoundError } from "@/domain/errors";
import { getDatevSettings } from "@/domain/export/datev/settings";
import type { AccountingChart, AccountingTaxation } from "@/schemas/accounting";
import { mkPostingOrg, type PostingTestOrg } from "./posting-fixtures";

/** Fiktive IBANs (gueltige Pruefziffer). */
export const TEST_IBANS = {
  A: "DE89370400440532013000",
  B: "DE02120300000000202051",
  C: "DE02100100109307118603",
  D: "DE02500105170137075030",
  UNMAPPED: "DE02300209000106531065",
} as const;

export interface BankAccountingOrg extends PostingTestOrg {
  /** Bankkonto der Einstellungen (Systemkonto BANK), mit IBAN A verknuepft. */
  bank: number;
  year: number;
}

/** Firma mit Buchhaltung (Standard: SKR03, Soll, Beginn 01.01. des Jahres) und Bankkonto der Einstellungen an IBAN A. */
export async function mkBankAccountingOrg(opts: { year: number; enabled?: boolean; name?: string; start?: string; chart?: AccountingChart; taxation?: AccountingTaxation }): Promise<BankAccountingOrg> {
  const o = await mkPostingOrg({ ...opts, enabled: opts.enabled ?? true, name: opts.name ?? `Bankzuordnung ${randomUUID().slice(0, 6)}` });
  const bank = (await getDatevSettings(o.orgId)).bankAccount ?? 0;
  if (bank <= 0) throw new Error("Bankkonto der Einstellungen fehlt");
  await setLedgerIban(o.orgId, { accountNumber: bank, iban: TEST_IBANS.A }, "test");
  return { ...o, bank, year: opts.year };
}

/** Weiteres Geldkonto (Art MONEY) mit optionaler IBAN. */
export async function mkMoneyAccount(orgId: string, number: number, iban: string | null): Promise<number> {
  await dbInternal.ledgerAccount.create({ data: { orgId, number, name: `Geldkonto ${number}`, kind: "MONEY" }, select: { id: true } });
  if (iban !== null) await setLedgerIban(orgId, { accountNumber: number, iban }, "test");
  return number;
}

export interface MkAccountingTx {
  amountCents: number;
  /** Buchungstag `JJJJ-MM-TT` (UTC-Mitternacht wie der Import). */
  day: string;
  direction: "CRDT" | "DBIT";
  accountIban?: string;
  kind?: "REGULAR" | "OWN_RETURN";
  status?: string;
  currency?: string;
  counterpartyIban?: string;
  remittance?: string;
  endToEndId?: string;
}

export async function mkAccountingTx(o: { orgId: string; importId: string }, t: MkAccountingTx): Promise<string> {
  const row = await dbInternal.bankTransaction.create({
    data: {
      orgId: o.orgId,
      importId: o.importId,
      accountIban: t.accountIban ?? TEST_IBANS.A,
      fingerprint: randomUUID(),
      bookingDate: new Date(`${t.day}T00:00:00.000Z`),
      amountCents: t.amountCents,
      currency: t.currency ?? "EUR",
      direction: t.direction,
      kind: t.kind ?? "REGULAR",
      status: t.status ?? "OPEN",
      counterpartyName: "Gegenpartei Muster",
      counterpartyIban: t.counterpartyIban ?? "GB82WEST12345698765432",
      remittance: t.remittance ?? "Verwendungszweck Muster",
      endToEndId: t.endToEndId ?? null,
    },
    select: { id: true },
  });
  return row.id;
}

export const txState = (id: string) =>
  dbInternal.bankTransaction.findUniqueOrThrow({ where: { id }, select: { status: true, allocatedCents: true } });

/** Zeilen einer Buchung als [Konto, Seite, Betrag]. */
export async function linesOf(entryId: string): Promise<Array<[number, string, number]>> {
  const rows = await dbInternal.journalLine.findMany({ where: { entryId }, orderBy: { lineNo: "asc" }, select: { accountNumber: true, side: true, amountCents: true } });
  return rows.map((r) => [r.accountNumber, r.side, r.amountCents]);
}

/** Saldo eines Kontos (Soll − Haben) ueber alle Buchungen der Firma. */
export async function accountBalance(orgId: string, accountNumber: number): Promise<number> {
  const rows = await dbInternal.journalLine.findMany({ where: { orgId, accountNumber }, select: { side: true, amountCents: true } });
  return rows.reduce((s, r) => s + (r.side === "D" ? r.amountCents : -r.amountCents), 0);
}

export const assignmentsOf = (transactionId: string) =>
  dbInternal.bankAssignment.findMany({
    where: { transactionId },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: { id: true, kind: true, target: true, amountCents: true, categoryKey: true, taxCode: true, journalEntryId: true, refAssignmentId: true, counterpartTransactionId: true, reason: true, createdBy: true },
  });

/** Schliesst einen Monat direkt (Testabkuerzung, ohne Periodendienst). */
export async function closeMonth(orgId: string, year: number, month: number): Promise<void> {
  await dbInternal.accountingPeriod.upsert({
    where: { orgId_year_month: { orgId, year, month } },
    create: { orgId, year, month, status: "CLOSED", closedAt: new Date(), closedBy: "test" },
    update: { status: "CLOSED", closedAt: new Date(), closedBy: "test" },
    select: { id: true },
  });
}

export async function reopenMonth(orgId: string, year: number, month: number): Promise<void> {
  await dbInternal.accountingPeriod.update({ where: { orgId_year_month: { orgId, year, month } }, data: { status: "OPEN" }, select: { id: true } });
}

/** Invariante eines Umsatzes (allocatedCents = aktive Zahlungs-Matches + aktive Zuordnungen), in eigener Transaktion gelesen. */
export const allocationInvariant = (orgId: string, transactionId: string): Promise<AllocationInvariant> =>
  dbInternal.$transaction((tx) => checkAllocationInvariantWithinTx(tx, orgId, transactionId));

/** Fachliche Kennung eines Fehlers der Bank-/Buchhaltungsdienste; Unbekanntes als `OTHER:<Text>` (Test schlaegt dann an). */
export function failureCode(reason: unknown): string {
  if (reason instanceof AccountingError) return reason.code;
  if (reason instanceof BankConflictError) return "BANK_CONFLICT";
  if (reason instanceof BankAllocationError) return "BANK_OVERALLOCATION";
  if (reason instanceof NotFoundError) return "NOT_FOUND";
  return `OTHER:${String(reason)}`;
}

/** Wartet auf ein Promise, scheitert nach `ms` (Deadlock-Erkennung ueber Zeitgrenze). */
export async function withDeadline<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`Zeitgrenze ${ms} ms ueberschritten: ${label}`)), ms);
  });
  try {
    return await Promise.race([p, limit]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
