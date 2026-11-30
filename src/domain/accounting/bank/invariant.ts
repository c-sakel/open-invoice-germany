/**
 * Invariante je Bankumsatz (Spec 3.4, A5): `allocatedCents` = aktive Zahlungs-Matches + aktive Bankzuordnungen.
 *
 * - Zahlungs-Matches (Bestand, `confirm.ts`/`payment-reversal.ts`): Σ `BankMatch` PAYMENT − Σ `BankMatch` UNDO. SKONTO zählt nie
 *   (der Umsatz hält nur die Hauptzahlung), REVERSAL steht am Rückbuchungs-Umsatz und ändert dessen Betrag nie
 *   (`return.ts`: RETURN -> RETURN_DONE ohne `allocatedCents`, die Ursprungszahlung wird ohne Umsatz-Fortschreibung
 *   gegengebucht). Damit gilt die Formel auch für RETURN/RETURN_DONE (Ergebnis 0).
 * - Bankzuordnungen: Σ `BankAssignment` ASSIGN − Σ `BankAssignment` UNDO.
 *
 * Aufruf am Ende jedes Schreibpfads in derselben Transaktion; eine Abweichung rollt die Transaktion zurück
 * (`BANK_CONFLICT`) und wird ohne Beträge oder Belegdaten protokolliert.
 */
import type { Prisma } from "@/generated/prisma/client";
import { describeError } from "@/lib/safe-error";
import { AccountingError } from "../errors";

type Tx = Prisma.TransactionClient;

export interface AllocationInvariant {
  ok: boolean;
  allocatedCents: number;
  /** Aktive Zahlungs-Matches (PAYMENT − UNDO). */
  matchCents: number;
  /** Aktive Bankzuordnungen (ASSIGN − UNDO). */
  assignmentCents: number;
  expectedCents: number;
}

function sumOf(groups: readonly { kind: string; _sum: { amountCents: number | null } }[], kind: string): number {
  return groups.find((g) => g.kind === kind)?._sum.amountCents ?? 0;
}

/** Rechnet die Invariante eines Umsatzes der Firma nach (fremder/unbekannter Umsatz -> VALIDATION). */
export async function checkAllocationInvariantWithinTx(tx: Tx, orgId: string, transactionId: string): Promise<AllocationInvariant> {
  const row = await tx.bankTransaction.findFirst({ where: { id: transactionId, orgId }, select: { allocatedCents: true } });
  if (!row) throw new AccountingError("VALIDATION");
  const [matches, assignments] = await Promise.all([
    tx.bankMatch.groupBy({ by: ["kind"], where: { orgId, transactionId, kind: { in: ["PAYMENT", "UNDO"] } }, _sum: { amountCents: true } }),
    tx.bankAssignment.groupBy({ by: ["kind"], where: { orgId, transactionId }, _sum: { amountCents: true } }),
  ]);
  const matchCents = sumOf(matches, "PAYMENT") - sumOf(matches, "UNDO");
  const assignmentCents = sumOf(assignments, "ASSIGN") - sumOf(assignments, "UNDO");
  const expectedCents = matchCents + assignmentCents;
  return { ok: expectedCents === row.allocatedCents, allocatedCents: row.allocatedCents, matchCents, assignmentCents, expectedCents };
}

/**
 * Prüft die Invariante; bei Abweichung Protokoll (nur Kennung des Umsatzes und Fehlerbeschreibung) und `onMismatch`
 * (Standard: `AccountingError("BANK_CONFLICT")`), damit die Transaktion zurückrollt.
 */
export async function assertAllocationInvariantWithinTx(tx: Tx, orgId: string, transactionId: string, onMismatch: () => Error = () => new AccountingError("BANK_CONFLICT")): Promise<void> {
  const r = await checkAllocationInvariantWithinTx(tx, orgId, transactionId);
  if (r.ok) return;
  const err = onMismatch();
  console.error("Bankumsatz: Invariante der Zuordnung verletzt, Vorgang zurückgerollt", { transactionId, error: describeError(err) });
  throw err;
}
