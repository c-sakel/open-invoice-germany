/**
 * Aufbewahrung (GoBD Rz. 113-135, § 147 AO): je Unterlagenart Frist, aeltestes vorhandenes Jahr und fruehestes Ende, dazu die
 * Ablaufhemmung je Jahr (laufende Pruefung, Einspruch, offene Festsetzung). Das Programm loescht nichts von selbst; die Seite
 * zeigt nur, was noch aufzubewahren ist.
 *
 * Fristen nach § 147 Abs. 3 AO: Buecher und Verfahrensdokumentation zehn, Buchungsbelege acht, Geschaeftsbriefe sechs Jahre;
 * Beginn nach Abs. 4 mit dem Schluss des Kalenderjahrs, in dem der letzte Eintrag gemacht oder der Beleg entstanden ist.
 */
import { dbInternal } from "@/lib/db";
import { berlinDateKey, berlinYear } from "@/lib/berlin-time";
import { lockOrganization } from "@/lib/db-lock";
import { withChangeLogRetry } from "@/lib/chain-retry";
import { appendChangeLog } from "@/domain/audit";
import { InvalidOperationError } from "@/domain/errors";
import { retentionHoldSchema } from "@/schemas/audit-controls";

export const RETENTION_HOLD_ENTITY = "RETENTION_HOLD";

export const RETENTION_KINDS = [
  { key: "BOOKS", years: 10, label: "Bücher und Anleitungen", hint: "Journal, Kassenbuch, Abschlüsse, Änderungsprotokoll, Verfahrensdokumentation" },
  { key: "INVOICES", years: 8, label: "Deine Rechnungen", hint: "Ausgestellte Rechnungen und Gutschriften, Einnahmen ohne eigene Rechnung" },
  { key: "RECEIPTS", years: 8, label: "Belege und Eingangsrechnungen", hint: "Alles aus dem Eingang mit Datei und Angaben" },
  { key: "BANK", years: 8, label: "Kontoauszüge und Zahlungen", hint: "Bankumsätze und eingetragene Zahlungen" },
  { key: "LETTERS", years: 6, label: "Geschäftsbriefe", hint: "Angebote, Aufträge, Lieferscheine, Mahnungen, gesendete E-Mails" },
] as const;
export type RetentionKind = (typeof RETENTION_KINDS)[number]["key"];

export interface RetentionRow {
  key: RetentionKind;
  years: number;
  label: string;
  hint: string;
  /** Aeltestes Jahr mit Unterlagen; null = noch keine. */
  oldestYear: number | null;
  /** Fruehestes Ende der Frist (JJJJ-MM-TT); null = keine Unterlagen. */
  earliestEnd: string | null;
  /** Das aelteste Jahr ist angehalten: die Frist laeuft weiter. */
  held: boolean;
  /** Frist des aeltesten Jahres ist abgelaufen (und nicht angehalten). */
  over: boolean;
}

export interface RetentionHoldView {
  year: number;
  active: boolean;
  reason: string;
  actor: string;
  createdAt: Date;
}

export interface RetentionView {
  rows: RetentionRow[];
  /** Jahre mit Unterlagen, juengstes zuerst, mit dem geltenden Stand. */
  years: { year: number; hold: RetentionHoldView | null }[];
}

/** Letzter Tag der Frist fuer Unterlagen aus `year`. */
export const retentionEnd = (year: number, years: number): string => `${year + years}-12-31`;

const min = (years: readonly (number | null)[]): number | null => years.reduce<number | null>((m, y) => (y === null ? m : m === null || y < m ? y : m), null);
const yearOf = (d: Date | null | undefined): number | null => (d ? berlinYear(d) : null);
const utcYear = (d: Date | null | undefined): number | null => (d ? d.getUTCFullYear() : null);

async function oldestYears(orgId: string): Promise<Record<RetentionKind, number | null>> {
  const [journal, log, cash, invoice, income, received, bank, payment, quote, note, dunning, mail] = await Promise.all([
    dbInternal.journalEntry.aggregate({ where: { orgId }, _min: { bookingDate: true } }),
    dbInternal.changeLog.findFirst({ where: { orgId }, orderBy: { id: "asc" }, select: { at: true } }),
    dbInternal.cashEntry.aggregate({ where: { orgId }, _min: { entryDate: true } }),
    dbInternal.invoice.aggregate({ where: { orgId, number: { not: null } }, _min: { issueDate: true } }),
    dbInternal.externalIncome.aggregate({ where: { orgId, status: { not: "DISCARDED" } }, _min: { createdAt: true } }),
    // Ein Beleg zaehlt ab dem Jahr, in dem er hier ankam: das ist nie zu kurz.
    dbInternal.incomingInvoice.aggregate({ where: { orgId }, _min: { receivedAt: true } }),
    dbInternal.bankTransaction.aggregate({ where: { orgId }, _min: { bookingDate: true } }),
    dbInternal.payment.aggregate({ where: { invoice: { orgId } }, _min: { paidAt: true } }),
    dbInternal.quote.aggregate({ where: { orgId, number: { not: null } }, _min: { createdAt: true } }),
    dbInternal.deliveryNote.aggregate({ where: { orgId, number: { not: null } }, _min: { createdAt: true } }),
    dbInternal.dunning.aggregate({ where: { invoice: { orgId } }, _min: { sentAt: true } }),
    dbInternal.emailLog.aggregate({ where: { orgId }, _min: { createdAt: true } }),
  ]);
  return {
    BOOKS: min([yearOf(journal._min.bookingDate), yearOf(log?.at), yearOf(cash._min.entryDate)]),
    INVOICES: min([yearOf(invoice._min.issueDate), yearOf(income._min.createdAt)]),
    RECEIPTS: yearOf(received._min.receivedAt),
    BANK: min([utcYear(bank._min.bookingDate), yearOf(payment._min.paidAt)]),
    LETTERS: min([yearOf(quote._min.createdAt), yearOf(note._min.createdAt), yearOf(dunning._min.sentAt), yearOf(mail._min.createdAt)]),
  };
}

/** Geltender Stand je Jahr (juengste Zeile). */
export async function currentHolds(orgId: string): Promise<Map<number, RetentionHoldView>> {
  const rows = await dbInternal.retentionHold.findMany({ where: { orgId }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], select: { year: true, active: true, reason: true, actor: true, createdAt: true } });
  return new Map(rows.map((r) => [r.year, r]));
}

export async function retentionOverview(orgId: string, now: Date = new Date()): Promise<RetentionView> {
  const [oldest, holds] = await Promise.all([oldestYears(orgId), currentHolds(orgId)]);
  const today = berlinDateKey(now);
  const rows = RETENTION_KINDS.map((k): RetentionRow => {
    const year = oldest[k.key];
    const held = year !== null && holds.get(year)?.active === true;
    const end = year === null ? null : retentionEnd(year, k.years);
    return { ...k, oldestYear: year, earliestEnd: end, held, over: end !== null && !held && end < today };
  });
  const first = min(Object.values(oldest));
  const last = berlinYear(now);
  const years = first === null ? [] : Array.from({ length: Math.max(0, last - first + 1) }, (_, i) => last - i).map((year) => ({ year, hold: holds.get(year) ?? null }));
  return { rows, years };
}

export async function setRetentionHold(orgId: string, raw: unknown, actor: string, now: Date = new Date()): Promise<void> {
  const input = retentionHoldSchema.parse(raw);
  await withChangeLogRetry(() =>
    dbInternal.$transaction(async (tx) => {
      await lockOrganization(tx, orgId);
      const last = await tx.retentionHold.findFirst({ where: { orgId, year: input.year }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], select: { active: true } });
      if ((last?.active ?? false) === input.active) throw new InvalidOperationError(input.active ? "Für dieses Jahr läuft die Frist schon weiter." : "Für dieses Jahr ist nichts angehalten.");
      const row = await tx.retentionHold.create({ data: { orgId, ...input, actor, createdAt: now }, select: { id: true } });
      await appendChangeLog(tx, { orgId, entity: RETENTION_HOLD_ENTITY, entityId: row.id, action: input.active ? "HOLD" : "RELEASE", actor, at: now, diff: input });
    }),
  );
}
