/** Systemschlüssel: fest benannte Konten, auf die der Buchungsdienst zugreift (je Kontenrahmen eine Nummer oder null). */
export const SYSTEM_KEYS = [
  "RECEIVABLES",
  "PAYABLES",
  "BANK",
  "CASH",
  "TRANSIT",
  "OPENING",
  "VAT_OUT_19",
  "VAT_OUT_7",
  "VAT_OUT_NOT_DUE_19",
  "VAT_OUT_NOT_DUE_7",
  "INPUT_VAT_19",
  "INPUT_VAT_7",
  "VAT_PREPAYMENT",
  // Steuerschuld des Empfängers (§ 13b), ig. Erwerb und Einfuhr: eigene Konten, nie auf den allgemeinen 19-%-/7-%-Konten.
  "VAT_OUT_13B_19",
  "INPUT_VAT_13B_19",
  "VAT_OUT_IGE_19",
  "INPUT_VAT_IGE_19",
  "VAT_OUT_IGE_7",
  "INPUT_VAT_IGE_7",
  "INPUT_VAT_EUST",
  "SKONTO_GRANTED_19",
  "SKONTO_GRANTED_7",
  // Allgemeines Skontokonto für 0-%-Umsätze: die Kennzahl-Minderung (41/21/43/60) kommt aus dem Steuerschlüssel der Ursprungsrechnung.
  "SKONTO_GRANTED_0",
  // One-Stop-Shop (§ 18j UStG): Steuer anderer EU-Länder, nie Teil der deutschen Umsatzsteuer (daher ohne Präfix VAT_OUT_).
  "OSS_REVENUE_GOODS",
  "OSS_REVENUE_SERVICE",
  "OSS_TAX_GOODS",
  "OSS_TAX_SERVICE",
  "OSS_PAYMENT",
  "OSS_DOWNPAYMENT",
  "PRIVATE_WITHDRAWAL",
  "PRIVATE_DEPOSIT",
] as const;

/** Konten, die es nur für den One-Stop-Shop gibt; sie entstehen beim Einschalten von selbst. */
export const OSS_SYSTEM_KEYS: readonly string[] = ["OSS_REVENUE_GOODS", "OSS_REVENUE_SERVICE", "OSS_TAX_GOODS", "OSS_TAX_SERVICE", "OSS_PAYMENT", "OSS_DOWNPAYMENT"];

export type SystemKey = (typeof SYSTEM_KEYS)[number];

export function isSystemKey(value: string): value is SystemKey {
  return (SYSTEM_KEYS as readonly string[]).includes(value);
}
