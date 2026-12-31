/**
 * Kleinunternehmer (§ 19 UStG) und Vorsteuer: kein Abzug der Steuer aus Eingangsrechnungen und der Einfuhrumsatzsteuer
 * (§ 19 Abs. 1 Satz 3, § 15 UStG), die Steuer gehört zum Aufwand. § 13b und ig. Erwerb bleiben: dort wird die Steuer
 * geschuldet, die Buchungsregeln lassen nur den Abzug weg.
 */
import type { Prisma } from "@/generated/prisma/client";
import { berlinYear } from "@/lib/berlin-time";
import { AccountingError } from "../errors";
import { deductsInputTax, taxCodeByValue } from "./codes";

/** Vorsteuer aus einer Rechnung bzw. dem Zollbescheid (19/7 %, EUSt), nicht § 13b/ig. Erwerb. */
export function isInvoiceInputTax(value: string | null | undefined): boolean {
  return deductsInputTax(value) && taxCodeByValue(value as string)?.counterAccountKey === null;
}

/** Standardschlüssel einer Kategorie für Kleinunternehmer: statt Vorsteuer 19/7 % ohne Vorsteuer (Brutto in den Aufwand). */
export function defaultTaxCodeFor(value: string | null, smallBusiness: boolean): string | null {
  return smallBusiness && isInvoiceInputTax(value) ? "NO_VST" : value;
}

/** Ausdrücklich angegebener Vorsteuerschlüssel eines Kleinunternehmers -> `SMALL_BUSINESS_INPUT_TAX`. */
export function assertInputTaxAllowed(value: string | null | undefined, smallBusiness: boolean): void {
  if (smallBusiness && isInvoiceInputTax(value)) throw new AccountingError("SMALL_BUSINESS_INPUT_TAX");
}

/**
 * War die Firma im Jahr von `day` Kleinunternehmer? Gespeichert ist nur der heutige Status. Wer zum Jahreswechsel
 * Kleinunternehmer geworden ist, muss für das Vorjahr weiter Vorsteuer buchen können: Trägt das Jahr gebuchte Rechnungen mit
 * Umsatzsteuer 19/7 %, galt dort die Regelbesteuerung. Ohne `day` gilt der heutige Status.
 */
export async function smallBusinessOn(tx: Pick<Prisma.TransactionClient, "organization" | "journalLine">, orgId: string, day?: Date): Promise<boolean> {
  const org = await tx.organization.findUnique({ where: { id: orgId }, select: { smallBusiness: true } });
  if (org?.smallBusiness !== true) return false;
  if (day === undefined) return true;
  const charged = await tx.journalLine.findFirst({
    where: { orgId, taxCode: { in: ["UST19", "UST7"] }, entry: { fiscalYear: berlinYear(day), origin: { in: ["INVOICE", "INCOME"] }, reversesEntryId: null, reversedBy: { is: null } } },
    select: { id: true },
  });
  return charged === null;
}
