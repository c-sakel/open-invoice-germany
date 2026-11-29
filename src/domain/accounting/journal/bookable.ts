/**
 * Buchbarkeit eines Buchungsdatums innerhalb der Schreibtransaktion.
 * Heute: Buchhaltung eingerichtet (Kontenrahmen + Buchfuehrungsbeginn), Datum ab Beginn, Geschaeftsjahr vorhanden.
 * Erweiterungspunkt fuer Perioden (Monat geschlossen / an die Kanzlei uebergeben): hier ergaenzen, nicht im Aufrufer.
 * Bewusst unabhaengig von `enabled`: Eroeffnung und Nachbuchung laufen vor dem Einschalten.
 */
import type { Prisma } from "@/generated/prisma/client";
import { AccountingError } from "@/domain/accounting/errors";
import { berlinYear } from "@/lib/berlin-time";

export interface BookableResult {
  fiscalYear: number;
}

export async function assertBookableWithinTx(tx: Prisma.TransactionClient, orgId: string, bookingDate: Date): Promise<BookableResult> {
  const settings = await tx.accountingSettings.findUnique({
    where: { orgId },
    select: { chart: true, bookkeepingStart: true },
  });
  if (!settings || settings.chart === null || settings.bookkeepingStart === null) throw new AccountingError("NOT_SET_UP");
  if (bookingDate.getTime() < settings.bookkeepingStart.getTime()) throw new AccountingError("BEFORE_START");

  const fiscalYear = berlinYear(bookingDate);
  const year = await tx.fiscalYear.findUnique({
    where: { orgId_year: { orgId, year: fiscalYear } },
    select: { id: true },
  });
  if (!year) throw new AccountingError("FISCAL_YEAR_MISSING");
  return { fiscalYear };
}
