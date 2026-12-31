/**
 * Outbox der Buchhaltung: Festschreiben, Storno, Gutschrift, Zahlung und Gegenbuchung legen in ihrer
 * eigenen Transaktion nur eine Buchungsaufgabe an (`PostingTask`), wenn die Buchhaltung der Firma eingeschaltet ist.
 * Gebucht wird spaeter im seriellen Lauf (`runner.ts`).
 *
 * Die Fakturierung darf davon nie blockiert oder veraendert werden: gelesen wird nur `AccountingSettings.enabled`,
 * geschrieben nur die Aufgabe. Keine Kontenpruefung, kein Geschaeftsjahr, keine Zuordnung. Unique-Konflikte werden
 * vorher ausgeschlossen (INVOICE: `findUnique`), damit in der Quell-Transaktion nie ein P2002 entsteht
 * (unter Postgres wuerde ein fehlgeschlagenes Statement die ganze Transaktion abbrechen).
 */
import type { Prisma } from "@/generated/prisma/client";

export type PostingOrigin = "INVOICE" | "PAYMENT" | "INCOME" | "INCOME_PAYMENT";

/** Buchungsreihenfolge: Belege vor ihren Zahlungen. INCOME = Einnahme ohne eigene Rechnung. */
export const POSTING_ORIGIN_ORDER: readonly PostingOrigin[] = ["INVOICE", "INCOME", "PAYMENT", "INCOME_PAYMENT"];

export function isPostingOrigin(v: string): v is PostingOrigin {
  return (POSTING_ORIGIN_ORDER as readonly string[]).includes(v);
}

export interface EnqueuePostingInput {
  orgId: string;
  origin: PostingOrigin;
  /** Beleg-Id (INVOICE, INCOME) bzw. Id der Zahlungszeile (PAYMENT, INCOME_PAYMENT). */
  originId: string;
  createdBy: string;
}

/** Legt die Buchungsaufgabe an, wenn die Buchhaltung eingeschaltet ist; liefert, ob eine Aufgabe neu angelegt wurde. */
export async function enqueuePostingWithinTx(tx: Prisma.TransactionClient, input: EnqueuePostingInput): Promise<boolean> {
  const settings = await tx.accountingSettings.findUnique({ where: { orgId: input.orgId }, select: { enabled: true } });
  if (!settings?.enabled) return false;
  if (input.origin !== "PAYMENT") {
    const existing = await tx.postingTask.findUnique({
      where: { orgId_origin_originId: { orgId: input.orgId, origin: input.origin, originId: input.originId } },
      select: { id: true },
    });
    if (existing) return false;
  }
  const createdBy = input.createdBy.trim().slice(0, 200) || "system";
  await tx.postingTask.create({
    data: { orgId: input.orgId, origin: input.origin, originId: input.originId, createdBy },
    select: { id: true },
  });
  return true;
}
