/**
 * Fixtures fuer Berichtstests (EÜR, 10-Tage-Regel): Firma mit eingeschalteter Buchhaltung (SKR03, Soll, Beginn 01.01.),
 * Bankkonto an IBAN A, optional Folgejahr; Bausteine fuer Rechnungen samt Zahlungen (Buchungslauf), Eingangsbelege,
 * Bankumsaetze (Kategorie, Zahlung eines Belegs), Kasse, AfA (Import-Buchung) und freie Journalbuchungen.
 * Alle Schreibwege ueber die echten Dienste, ausser `bulkJournal` (Massendaten fuer den Blocktest direkt ins Journal,
 * ohne Kette; nur fuer Lesetests). Fiktive Werte, kein Netz.
 */
import { randomUUID } from "node:crypto";
import { dbInternal } from "@/lib/db";
import { berlinMidnight } from "@/lib/berlin-time";
import { withChangeLogRetry } from "@/lib/chain-retry";
import { createFiscalYear } from "@/domain/accounting/fiscal-year";
import { writeJournalEntryWithinTx } from "@/domain/accounting/journal/write";
import type { JournalEntryDraft, JournalLineDraft } from "@/domain/accounting/journal/draft";
import { runPostingTasks } from "@/domain/accounting/posting/runner";
import { assignBankTransaction, undoBankAssignment } from "@/domain/accounting/bank/assign";
import { createCashBook } from "@/domain/accounting/cash/book";
import { addCashEntry } from "@/domain/accounting/cash/entry";
import type { AccountingChart, AccountingTaxation } from "@/schemas/accounting";
import type { AllocationLineInput } from "@/schemas/accounting-incoming";
import { mkBankAccountingOrg, mkAccountingTx, type BankAccountingOrg } from "./bank-accounting";
import { bookedIncomingFixture } from "./accounting-incoming";
import { mkPostingInvoice, pay } from "./posting-fixtures";

export interface ReportTestOrg extends BankAccountingOrg {
  /** Schreibzeitpunkt der Fixtures (nach allen Buchungstagen). */
  now: Date;
}

const key = (): string => `rk-${randomUUID()}`;

/** Berliner Mitternacht eines Tages `JJJJ-MM-TT`. */
export function dayOf(iso: string): Date {
  return berlinMidnight(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)), Number(iso.slice(8, 10)));
}

/** 10:00 UTC eines Tages (Rechnungs-/Zahlungszeitpunkt). */
export function atOf(iso: string): Date {
  return new Date(`${iso}T10:00:00.000Z`);
}

/** Firma fuer Berichte: Jahr `year`, optional Folgejahr (Soll, vollstaendig). */
export async function mkReportOrg(opts: { year: number; nextYear?: boolean; name?: string; now: Date; start?: string; chart?: AccountingChart; taxation?: AccountingTaxation }): Promise<ReportTestOrg> {
  const { year, start, chart, taxation } = opts;
  const o = await mkBankAccountingOrg({ year, start, chart, taxation, name: opts.name ?? `Auswertung ${randomUUID().slice(0, 6)}` });
  if (opts.nextYear) await createFiscalYear(o.orgId, { year: year + 1, taxation: taxation ?? "SOLL", completeness: "COMPLETE" }, "test", { now: opts.now });
  return { ...o, now: opts.now };
}

/** Freie Journalbuchung (Herkunft IMPORT, Pflichtbegruendung); liefert die Buchungs-Id. */
export async function bookJournal(o: { orgId: string; now: Date }, iso: string, lines: JournalLineDraft[], extra: Partial<JournalEntryDraft> = {}): Promise<string> {
  const draft: JournalEntryDraft = {
    origin: "IMPORT",
    documentDate: dayOf(iso),
    bookingDate: dayOf(iso),
    text: "Testbuchung Auswertung",
    reason: "Testbuchung für die Auswertung",
    idempotencyKey: key(),
    lines,
    ...extra,
  };
  const r = await withChangeLogRetry(() => dbInternal.$transaction((tx) => writeJournalEntryWithinTx(tx, o.orgId, draft, { actor: "tester", now: o.now })));
  return r.id;
}

/** Erlös 19 % als freie Buchung (Bank an Erlös und Umsatzsteuer mit Kz 81 samt Basis); liefert die Buchungs-Id. */
export function bookSale19(o: { orgId: string; now: Date }, iso: string, netCents: number): Promise<string> {
  const tax = Math.round(netCents * 0.19);
  return bookJournal(o, iso, [
    { accountNumber: 1400, side: "D", amountCents: netCents + tax },
    { accountNumber: 8400, side: "C", amountCents: netCents, taxCode: "UST19" },
    { accountNumber: 1776, side: "C", amountCents: tax, taxCode: "UST19", vatKz: "81", vatBaseCents: netCents },
  ]);
}

/** Ausgangsrechnung festschreiben und buchen (Buchungslauf); liefert Rechnungs-Id und Brutto. */
export async function invoiceBooked(o: ReportTestOrg, iso: string, netCents: number, taxRate: number): Promise<{ id: string; grossCents: number }> {
  const inv = await mkPostingInvoice(o, atOf(iso), { netCents, taxRate });
  await runPostingTasks({ orgId: o.orgId, now: o.now });
  return { id: inv.id, grossCents: inv.grossCents };
}

/** Zahlung einer Rechnung erfassen und buchen. */
export async function invoicePaid(o: ReportTestOrg, invoiceId: string, cents: number, iso: string): Promise<void> {
  await pay(o, invoiceId, cents, atOf(iso));
  await runPostingTasks({ orgId: o.orgId, now: o.now });
}

/** Buchungs-Id der aktiven Buchung einer Herkunft. */
export async function entryOf(orgId: string, origin: string, originId: string): Promise<string> {
  const e = await dbInternal.journalEntry.findFirst({ where: { orgId, origin, originId, reversesEntryId: null, reversedBy: null }, select: { id: true } });
  if (!e) throw new Error(`Buchung ${origin} fehlt`);
  return e.id;
}

/** Eingangsbeleg offen buchen (Verbindlichkeit); optional wirksame Faelligkeit. */
export async function incomingOpen(o: ReportTestOrg, iso: string, lines: AllocationLineInput[], dueIso?: string): Promise<{ incomingId: string; entryId: string; grossCents: number }> {
  const f = await bookedIncomingFixture({ orgId: o.orgId, year: Number(iso.slice(0, 4)), lines, mode: "OPEN", issueDate: atOf(iso), bookingDate: iso, now: o.now });
  if (dueIso !== undefined) {
    await dbInternal.incomingInvoice.update({ where: { id: f.incomingId }, data: { dueAt: dayOf(dueIso) }, select: { id: true } });
  }
  return { incomingId: f.incomingId, entryId: f.entryId, grossCents: f.grossCents };
}

/** Bankumsatz anlegen und zuordnen; liefert die Id der Buchung. */
async function bankAssigned(o: ReportTestOrg, iso: string, direction: "CRDT" | "DBIT", cents: number, assignment: Parameters<typeof assignBankTransaction>[2]): Promise<string> {
  const txId = await mkAccountingTx(o, { amountCents: cents, day: iso, direction });
  await assignBankTransaction(o.orgId, txId, assignment, "tester", { now: o.now, createdBy: "user" });
  const a = await dbInternal.bankAssignment.findFirst({
    where: { orgId: o.orgId, transactionId: txId },
    select: { journalEntryId: true, incomingPayment: { select: { journalEntryId: true } } },
  });
  const id = a?.journalEntryId ?? a?.incomingPayment?.journalEntryId ?? null;
  if (id === null) throw new Error("Bankbuchung fehlt");
  return id;
}

/** Bankumsatz an Kategorie (Steuerschluessel aus der Kategorie). */
export function bankCategory(o: ReportTestOrg, iso: string, direction: "CRDT" | "DBIT", cents: number, categoryKey: string): Promise<string> {
  return bankAssigned(o, iso, direction, cents, { expectedAllocatedCents: 0, idempotencyKey: key(), assignments: [{ target: "CATEGORY", categoryKey, amountCents: cents }] });
}

/** Bankumsatz (Lastschrift) als Zahlung eines offen gebuchten Eingangsbelegs. */
export function bankIncomingPayment(o: ReportTestOrg, iso: string, incomingId: string, cents: number): Promise<string> {
  return bankAssigned(o, iso, "DBIT", cents, { expectedAllocatedCents: 0, idempotencyKey: key(), assignments: [{ target: "INCOMING_PAYMENT", incomingInvoiceId: incomingId, amountCents: cents }] });
}

/** Bankzuordnung einer Kategorie-Buchung zurücknehmen (Generalumkehr); liefert die Id der Stornobuchung. */
export async function bankUndo(o: ReportTestOrg, entryId: string): Promise<string> {
  const a = await dbInternal.bankAssignment.findFirst({ where: { orgId: o.orgId, journalEntryId: entryId }, select: { id: true, transactionId: true } });
  if (!a) throw new Error("Bankzuordnung fehlt");
  await undoBankAssignment(o.orgId, a.transactionId, { assignmentId: a.id, reason: "Falsche Zuordnung im Test", idempotencyKey: key() }, "tester", { now: o.now });
  const rev = await dbInternal.journalEntry.findFirst({ where: { orgId: o.orgId, reversesEntryId: entryId }, select: { id: true } });
  if (!rev) throw new Error("Stornobuchung fehlt");
  return rev.id;
}

/** Kassenbuch anlegen. */
export async function cashBookOf(o: ReportTestOrg): Promise<string> {
  return (await createCashBook(o.orgId, { name: "Ladenkasse" }, "tester", { now: o.now })).id;
}

/** Kassenbuchung an Kategorie. */
export async function cashEntry(o: ReportTestOrg, cashBookId: string, iso: string, direction: "IN" | "OUT", cents: number, categoryKey: string): Promise<void> {
  await addCashEntry(o.orgId, { cashBookId, date: iso, direction, amountCents: cents, categoryKey, text: "Kassenbuchung Muster", idempotencyKey: key() }, "tester", { now: o.now });
}

/** AfA als Import-Buchung: Soll AfA-Konto, Haben Anlagekonto. */
export function depreciation(o: ReportTestOrg, iso: string, cents: number, expenseAccount = 4830, assetAccount = 420): Promise<string> {
  return bookJournal(o, iso, [
    { accountNumber: expenseAccount, side: "D", amountCents: cents },
    { accountNumber: assetAccount, side: "C", amountCents: cents },
  ]);
}

export interface BulkLine {
  accountNumber: number;
  side: "D" | "C";
  amountCents: number;
  taxCode?: string | null;
  categoryKey?: string | null;
  settlesEntryId?: string | null;
}

/**
 * Massendaten fuer Blocktests: Buchungen direkt ins Journal (ohne Kette, ohne Pruefung des Buchungsdienstes). Nur fuer
 * Lesetests einer eigenen Firma. Laufende Nummern ab `seqFrom` je Jahr; liefert die Ids in Eingabereihenfolge.
 */
export async function bulkJournal(orgId: string, rows: readonly { iso: string; lines: readonly BulkLine[] }[], seqFrom = 1_000_000): Promise<string[]> {
  const accounts = await dbInternal.ledgerAccount.findMany({ where: { orgId }, select: { id: true, number: true, euerKey: true } });
  const byNumber = new Map(accounts.map((a) => [a.number, a]));
  const ids = rows.map(() => randomUUID().replace(/-/g, "").slice(0, 25));
  const seqByYear = new Map<number, number>();
  const entries = rows.map((r, i) => {
    const year = Number(r.iso.slice(0, 4));
    const seq = (seqByYear.get(year) ?? seqFrom) + 1;
    seqByYear.set(year, seq);
    return {
      id: ids[i] as string,
      orgId,
      fiscalYear: year,
      seq,
      documentDate: dayOf(r.iso),
      bookingDate: dayOf(r.iso),
      text: "Massenbuchung",
      origin: "IMPORT",
      originId: null,
      originKey: `IMPORT:bulk-${ids[i]}`,
      reason: "Massenbuchung für den Blocktest",
      contentSha256: "0".repeat(64),
      actor: "test",
    };
  });
  const lines = rows.flatMap((r, i) =>
    r.lines.map((l, n) => {
      const acc = byNumber.get(l.accountNumber);
      if (!acc) throw new Error(`Konto ${l.accountNumber} fehlt`);
      return {
        orgId,
        entryId: ids[i] as string,
        lineNo: n + 1,
        ledgerAccountId: acc.id,
        accountNumber: l.accountNumber,
        side: l.side,
        amountCents: l.amountCents,
        taxCode: l.taxCode ?? null,
        categoryKey: l.categoryKey ?? null,
        euerKey: acc.euerKey,
        settlesEntryId: l.settlesEntryId ?? null,
      };
    }),
  );
  for (let i = 0; i < entries.length; i += 500) await dbInternal.journalEntry.createMany({ data: entries.slice(i, i + 500) });
  for (let i = 0; i < lines.length; i += 500) await dbInternal.journalLine.createMany({ data: lines.slice(i, i + 500) });
  return ids;
}
