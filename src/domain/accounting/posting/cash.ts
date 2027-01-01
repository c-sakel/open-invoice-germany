/**
 * Buchungsregeln für das Kassenbuch (rein): `planCashEntry` bildet den Entwurf mit Herkunft `CASH` (Herkunfts-Id = Kassen-
 * bucheintrag) über denselben Kategorie-Kern wie Handbuchung und Bank; Richtung IN = Einnahme, OUT = Ausgabe, Prüfung
 * der Richtung wie D8 (`BANK_DIRECTION_MISMATCH`); Anlagenkauf (ASSET, Plan 24d D8) nur als Ausgabe (OUT), Vorsteuer wie
 * bei einer Ausgabe, danach Hinweis „Anlagegut anlegen“ im Ergebnis des Eintrags.
 *
 * Aufgeteilte Einträge (`parts`) bilden eine Buchung: je Teil eigene Aufwands-/Erlös- und Steuerzeilen, das Geld in einer Zeile.
 *
 * `cashRunningCheck`: Die Kasse darf an keinem Tag ab dem Eintragstag negativ werden (Tagesendbestand; Kassensturz-
 * Differenzen sind eigene Einträge). Rückdatierte Einträge werden gegen alle späteren Tage geprüft.
 */
import { AccountingError } from "@/domain/accounting/errors";
import type { JournalEntryDraft, JournalLineDraft } from "@/domain/accounting/journal/draft";
import { journalText } from "./journal-common";
import { planCategoryLines, type ManualAccount, type ManualCategory } from "./manual";
import { planDay } from "./bank";

export interface CashEntryInput {
  direction: "IN" | "OUT";
  amountCents: number;
  day: string;
  category: ManualCategory | undefined;
  taxCode?: string;
  /** Aufgeteilter Eintrag: ersetzt `category` und `taxCode`; die Summe ist `amountCents`. */
  parts?: readonly { category: ManualCategory | undefined; taxCode?: string; amountCents: number }[];
  /** Geldkonto der Kasse (Kontonummer). */
  cashAccount: number;
  accounts: readonly ManualAccount[];
  /** Kleinunternehmer (§ 19 UStG): nie Vorsteuerabzug. */
  smallBusiness?: boolean;
  cashEntryId: string;
  text: string;
}

export function planCashEntry(input: CashEntryInput): JournalEntryDraft {
  if (!Number.isSafeInteger(input.amountCents) || input.amountCents <= 0) throw new AccountingError("AMOUNT_INVALID");
  const day = planDay(input.day);
  const id = input.cashEntryId.trim();
  if (id.length === 0) throw new AccountingError("ORIGIN_MISSING");
  const parts = input.parts ?? [{ category: input.category, taxCode: input.taxCode, amountCents: input.amountCents }];
  if (parts.some((p) => !Number.isSafeInteger(p.amountCents) || p.amountCents <= 0) || parts.reduce((sum, p) => sum + p.amountCents, 0) !== input.amountCents) throw new AccountingError("AMOUNT_INVALID");
  const planned = parts.flatMap((p) =>
    planCategoryLines(
      { category: p.category, flow: input.direction, grossCents: p.amountCents, moneyAccountNumber: input.cashAccount, taxCode: p.taxCode },
      input.accounts,
      { flowMismatchCode: "BANK_DIRECTION_MISMATCH", bankRules: true, smallBusiness: input.smallBusiness === true },
    ),
  );
  // Ein Geldstueck, eine Zeile: das Kassenkonto steht auch bei einer Aufteilung nur einmal in der Buchung (Kassenbuch = Journalzeilen).
  const money: JournalLineDraft = { accountNumber: input.cashAccount, side: input.direction === "IN" ? "D" : "C", amountCents: input.amountCents };
  const rest = planned.filter((l) => l.accountNumber !== input.cashAccount);
  const lines = parts.length === 1 ? planned : input.direction === "IN" ? [money, ...rest] : [...rest, money];
  return { origin: "CASH", originId: id, documentDate: day, bookingDate: day, text: journalText(input.text), lines };
}

export interface CashDailyDelta {
  /** Berliner Kalendertag (ISO). */
  day: string;
  /** Bewegung des Tages in Cent (Einnahmen positiv, Ausgaben negativ). */
  deltaCents: number;
}

export type CashRunningResult = { ok: true } | { ok: false; code: "CASH_NEGATIVE"; day: string };

/**
 * Wird die Kasse durch `delta` am `entryDay` an diesem oder einem späteren Tag negativ? Der Anfangsbestand `openingCents`
 * (Standard 0) gilt vor dem ersten Tag. Liefert den ersten betroffenen Tag.
 */
export function cashRunningCheck(dailyDeltas: readonly CashDailyDelta[], entryDay: string, delta: number, openingCents = 0): CashRunningResult {
  // Eine Einlage oder Korrektur kann keinen Bestand verschlechtern: auch bei bereits negativem Bestand erlaubt.
  if (delta >= 0) return { ok: true };
  const byDay = new Map<string, number>();
  for (const d of dailyDeltas) byDay.set(d.day, (byDay.get(d.day) ?? 0) + d.deltaCents);
  byDay.set(entryDay, (byDay.get(entryDay) ?? 0) + delta);
  let balance = openingCents;
  for (const day of [...byDay.keys()].sort()) {
    balance += byDay.get(day) ?? 0;
    if (day >= entryDay && balance < 0) return { ok: false, code: "CASH_NEGATIVE", day };
  }
  return { ok: true };
}
