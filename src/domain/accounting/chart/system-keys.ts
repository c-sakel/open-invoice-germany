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
  "SKONTO_GRANTED_19",
  "SKONTO_GRANTED_7",
  "SKONTO_GRANTED_0",
  "PRIVATE_WITHDRAWAL",
  "PRIVATE_DEPOSIT",
] as const;

export type SystemKey = (typeof SYSTEM_KEYS)[number];

export function isSystemKey(value: string): value is SystemKey {
  return (SYSTEM_KEYS as readonly string[]).includes(value);
}
