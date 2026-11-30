/**
 * Buchbarkeit eines Buchungsdatums innerhalb der Schreibtransaktion.
 * Heute: Buchhaltung eingerichtet (Kontenrahmen + Buchfuehrungsbeginn), Datum ab Beginn, Geschaeftsjahr vorhanden.
 * Perioden: Neue Buchung in geschlossenem Berliner Monat -> PERIOD_CLOSED. Storno eines Monats, der geschlossen ist: Datum
 * rutscht auf den 1. des aeltesten offenen Monats danach (Suche bis zum Monat nach dem laufenden), sonst NO_OPEN_PERIOD.
 * Bewusst unabhaengig von `enabled`: Eroeffnung und Nachbuchung laufen vor dem Einschalten.
 */
import type { Prisma } from "@/generated/prisma/client";
import { AccountingError } from "@/domain/accounting/errors";
import { berlinMidnight, berlinParts, berlinYear } from "@/lib/berlin-time";

export interface BookableResult {
  /** Geschaeftsjahr des effektiven Buchungsdatums. */
  fiscalYear: number;
  /** Effektives Buchungsdatum (bei Storno aus geschlossenem Monat: 1. des aeltesten offenen Folgemonats). */
  bookingDate: Date;
  /** true, wenn das Datum wegen einer geschlossenen Periode verschoben wurde. */
  shifted: boolean;
}

export interface BookableOptions {
  /** Bezugszeitpunkt fuer die Suchgrenze (laufender Monat + 1); Standard: jetzt. */
  now?: Date;
}

/** POST = neue Buchung (Datum bindend), REVERSE = Storno (Datum darf kuenftig verschoben werden). */
export type BookablePurpose = "POST" | "REVERSE";

export async function assertBookableWithinTx(
  tx: Prisma.TransactionClient,
  orgId: string,
  bookingDate: Date,
  purpose: BookablePurpose,
  options: BookableOptions = {},
): Promise<BookableResult> {
  const settings = await tx.accountingSettings.findUnique({
    where: { orgId },
    select: { chart: true, bookkeepingStart: true },
  });
  if (!settings || settings.chart === null || settings.bookkeepingStart === null) throw new AccountingError("NOT_SET_UP");
  if (bookingDate.getTime() < settings.bookkeepingStart.getTime()) throw new AccountingError("BEFORE_START");

  let effective = new Date(bookingDate.getTime());
  let shifted = false;
  const orig = berlinParts(bookingDate);
  const origPeriod = await tx.accountingPeriod.findUnique({
    where: { orgId_year_month: { orgId, year: orig.year, month: orig.month } },
    select: { status: true },
  });
  if (origPeriod?.status === "CLOSED") {
    if (purpose === "POST") throw new AccountingError("PERIOD_CLOSED");
    const limit = berlinParts(options.now ?? new Date());
    const limitIndex = limit.year * 12 + (limit.month - 1) + 1; // laufender Monat + 1
    const closed = new Set(
      (
        await tx.accountingPeriod.findMany({
          where: { orgId, status: "CLOSED", year: { gte: orig.year, lte: Math.floor(limitIndex / 12) } },
          select: { year: true, month: true },
        })
      ).map((p) => p.year * 12 + (p.month - 1)),
    );
    let idx = orig.year * 12 + (orig.month - 1) + 1;
    while (idx <= limitIndex && closed.has(idx)) idx += 1;
    if (idx > limitIndex) throw new AccountingError("NO_OPEN_PERIOD");
    effective = berlinMidnight(Math.floor(idx / 12), (idx % 12) + 1, 1);
    shifted = true;
  }

  const fiscalYear = berlinYear(effective);
  const year = await tx.fiscalYear.findUnique({
    where: { orgId_year: { orgId, year: fiscalYear } },
    select: { id: true },
  });
  if (!year) throw new AccountingError("FISCAL_YEAR_MISSING");
  return { fiscalYear, bookingDate: effective, shifted };
}
