/**
 * Nachträgliche Änderung der Anschaffungskosten eines Anlageguts aus einer Buchungszeile: Skonto mindert sie (§ 255 Abs. 1
 * S. 3 HGB), die Gegenbuchung einer Zahlung hebt die Minderung auf. Der gespeicherte Betrag des Guts bleibt der
 * Zeilenbetrag; die Änderungen werden aus dem Journal gelesen (ausgleichende Zeilen der Belegbuchung auf demselben Konto mit
 * derselben Kategorie und demselben Steuerschlüssel) und wirken im Jahr ihrer Buchung. Verzeichnis und Konto stimmen so
 * überein. Mehrere gleiche Kontierungszeilen eines Belegs teilen sich das Skonto nach Betrag.
 */
import type { Prisma } from "@/generated/prisma/client";
import { berlinYear } from "@/lib/berlin-time";
import { chunkIds } from "@/lib/id-filter";
import { allocateProportional } from "@/lib/pricing/allocate";
import { creditSigned } from "../posting/journal-common";

export interface CostChange {
  /** Buchungstag. */
  date: Date;
  /** Jahr der Wirkung (Berliner Kalenderjahr des Buchungstags). */
  year: number;
  /** Minderung in Cent (negativ: Minderung aufgehoben). */
  cents: number;
}

const LINE_SELECT = { id: true, entryId: true, accountNumber: true, categoryKey: true, taxCode: true, side: true, amountCents: true } as const satisfies Prisma.JournalLineSelect;
type Line = Prisma.JournalLineGetPayload<{ select: typeof LINE_SELECT }>;

const groupKey = (l: Pick<Line, "accountNumber" | "categoryKey" | "taxCode">): string => `${l.accountNumber}|${l.categoryKey}|${l.taxCode}`;

/** Summe der Minderungen (ohne `until`: alle). */
export function reducedCents(changes: readonly CostChange[], until?: Date): number {
  return changes.reduce((s, c) => (until === undefined || c.date.getTime() <= until.getTime() ? s + c.cents : s), 0);
}

/** Änderungen je Buchungszeile (nur Zeilen mit Änderungen), aufsteigend nach Buchungstag. */
export async function costChangesByLine(tx: Prisma.TransactionClient, orgId: string, lineIds: readonly string[]): Promise<Map<string, CostChange[]>> {
  const out = new Map<string, CostChange[]>();
  for (const ids of chunkIds(lineIds)) {
    const lines = await tx.journalLine.findMany({ where: { orgId, id: { in: ids }, categoryKey: { not: null } }, select: LINE_SELECT });
    const entryIds = [...new Set(lines.map((l) => l.entryId))];
    if (entryIds.length === 0) continue;
    const settling = await tx.journalLine.findMany({
      where: { orgId, settlesEntryId: { in: entryIds }, categoryKey: { not: null } },
      orderBy: [{ entry: { bookingDate: "asc" } }, { entry: { createdAt: "asc" } }, { entryId: "asc" }, { lineNo: "asc" }],
      select: { ...LINE_SELECT, settlesEntryId: true, entry: { select: { bookingDate: true } } },
    });
    if (settling.length === 0) continue;
    const booked = await tx.journalLine.findMany({ where: { orgId, entryId: { in: entryIds }, side: "D", categoryKey: { not: null } }, orderBy: [{ entryId: "asc" }, { lineNo: "asc" }], select: LINE_SELECT });
    for (const line of lines) {
      const own = settling.filter((s) => s.settlesEntryId === line.entryId && groupKey(s) === groupKey(line));
      if (own.length === 0) continue;
      const group = booked.filter((b) => b.entryId === line.entryId && groupKey(b) === groupKey(line));
      const index = group.findIndex((b) => b.id === line.id);
      if (index < 0) continue;
      const weights = group.map((b) => b.amountCents);
      const changes: CostChange[] = [];
      let total = 0;
      let share = 0;
      for (const s of own) {
        total += creditSigned({ side: s.side === "D" ? "D" : "C", amountCents: s.amountCents });
        const next = allocateProportional(Math.max(0, total), weights)[index];
        if (next !== share) changes.push({ date: s.entry.bookingDate, year: berlinYear(s.entry.bookingDate), cents: next - share });
        share = next;
      }
      if (changes.length > 0) out.set(line.id, changes);
    }
  }
  return out;
}

/** Ergänzt Anlagegüter um ihre Änderungen (ohne Buchungszeile: keine). */
export async function withCostChanges<T extends { acquisitionLineId: string | null }>(tx: Prisma.TransactionClient, orgId: string, rows: readonly T[]): Promise<(T & { costChanges: CostChange[] })[]> {
  const byLine = await costChangesByLine(tx, orgId, rows.flatMap((r) => (r.acquisitionLineId === null ? [] : [r.acquisitionLineId])));
  return rows.map((r) => ({ ...r, costChanges: (r.acquisitionLineId !== null && byLine.get(r.acquisitionLineId)) || [] }));
}
