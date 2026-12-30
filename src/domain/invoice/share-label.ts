/**
 * Positionstext einer Teil- oder Abschlagsrechnung ueber einen Anteil ("Teilleistung 30 % zu AN-1", "Abschlag
 * 500,00 € brutto auf AB-2") in Belegsprache und Belegwaehrung.
 */
import { docLocale, docStrings, formatDocMoney, type DocLanguage } from "@/lib/i18n/doc";

export type ShareAmount = { permille: number } | { amountCents: number; isGross: boolean; currency: string };

export function shareLabel(kind: "PARTIAL" | "DOWNPAYMENT", share: ShareAmount, sourceNumber: string, lang: DocLanguage): string {
  const t = docStrings(lang).lines;
  const amount =
    "permille" in share
      ? `${(share.permille / 10).toLocaleString(docLocale(lang), { minimumFractionDigits: share.permille % 10 === 0 ? 0 : 1, maximumFractionDigits: 1 })} %`
      : `${formatDocMoney(share.amountCents, share.currency, lang)} ${share.isGross ? t.shareGross : t.shareNet}`;
  return kind === "PARTIAL" ? t.partialShare(amount, sourceNumber) : t.downpaymentShare(amount, sourceNumber);
}

/** Von `shareLabel` erzeugte Position (beide Sprachen), im Unterschied zu von Hand ergaenzten Positionen. */
export function isShareLine(description: string): boolean {
  return /^(Teilleistung|Abschlag|Partial supply|Down payment) \S/.test(description);
}
