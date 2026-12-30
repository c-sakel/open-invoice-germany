/** Laufzeit eines Anmeldevorgangs beim Anbieter. */
export const OAUTH_STATE_TTL_MS = 10 * 60 * 1000;
/** Zugangstoken wird erneuert, wenn es weniger als diese Zeit gueltig ist. */
export const TOKEN_MIN_LEFT_MS = 5 * 60 * 1000;
/** Belege je Lauf (unter dem Annahme-Limit je Minute); der Rest folgt im naechsten Lauf. */
export const MAX_DOCUMENTS_PER_RUN = 20;
export const MAX_PAGES_PER_RUN = 40;
/** Fehlgeschlagene Belege werden hoechstens so oft versucht. */
export const MAX_DOCUMENT_ATTEMPTS = 5;
/** Rechnungen koennen nach dem Vorgang erscheinen: jeder Lauf sieht so weit vor den letzten vollstaendigen Abruf zurueck. */
export const LOOKBACK_MS = 60 * 24 * 60 * 60 * 1000;
export const RETRY_AFTER_ERROR_MS = 60 * 60 * 1000;
export const MAX_FETCH_SINCE_DAYS = 3 * 366;
