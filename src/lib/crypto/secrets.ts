/**
 * Verschluesselung von Geheimnissen (SMTP-Passwort, Angebotslink-Tokens, Webhook-Secrets)
 * in der Datenbank. Schluessel: HKDF-SHA256 aus AUTH_SECRET, Info je nach `purpose`
 * (Default "oig-mail-settings-v1" — historischer Name, gilt weiterhin fuer Mail-Passwort
 * UND Angebotslink-Tokens, keine Bestandsdaten-Migration ohne Not).
 * Format: v1:<iv b64>:<tag b64>:<ciphertext b64>
 * Achtung: Wechsel von AUTH_SECRET macht gespeicherte Geheimnisse unlesbar (dokumentiert).
 *
 * Fix-Welle (Should-fix 10): vorher teilten sich SMTP-Passwort, Angebotslink-Tokens UND
 * Webhook-Secrets (drei fachlich unabhaengige Geheimnisklassen) denselben abgeleiteten
 * Schluessel (identischer HKDF-Info-String) — ein `purpose`-Parameter trennt sie jetzt:
 * derselbe `purpose`, mit dem verschluesselt wurde, MUSS beim Entschluesseln erneut
 * angegeben werden (sonst schlaegt die GCM-Auth-Tag-Pruefung fehl), sonst begrenzt ein
 * kompromittierter Schluessel einer Klasse nicht automatisch auch die anderen beiden.
 * Bestehende Aufrufer ohne `purpose` verhalten sich unveraendert (Default). Webhook-
 * Secrets sind die einzige Klasse, die den neuen Purpose nutzt (src/domain/webhook/
 * endpoints.ts, deliver.ts) — kein Migrationsbedarf, da keine Bestandssecrets existieren
 * (Webhooks sind neu in Phase 10).
 */
import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes } from "node:crypto";

export class SecretsUnavailableError extends Error {
  constructor() {
    super("AUTH_SECRET ist nicht gesetzt — Zugangsdaten können nicht verschlüsselt gespeichert werden.");
    this.name = "SecretsUnavailableError";
  }
}

const DEFAULT_INFO = "oig-mail-settings-v1";
/** Eigener HKDF-Info-String fuer Webhook-Secrets (Fix-Welle, Should-fix 10). */
export const WEBHOOK_SECRET_PURPOSE = "oig-webhook-secret-v1";

/** Eigener HKDF-Info-String fuer den Zugangsschluessel des Briefdienstes (Phase 16d). */
export const POSTAL_KEY_PURPOSE = "oig-postal-key-v1";

/** Eigener HKDF-Info-String fuer den Zugangsschluessel der KI-Auslesung (Belege). */
export const EXTRACTION_KEY_PURPOSE = "oig-extraction-key-v1";

/** Eigener HKDF-Info-String fuer Kundenportal-Tokens (Wiederabruf des Links durch den Betreiber). */
export const PORTAL_TOKEN_PURPOSE = "oig-portal-token-v1";

/** Eigener HKDF-Info-String fuer das Cookie nach richtig eingegebener Postleitzahl im Kundenportal. */
export const PORTAL_POSTAL_PURPOSE = "oig-portal-postal-v1";

/** Eigener HKDF-Info-String fuer API-Schluessel der Zahlungsanbieter. */
export const PAYMENT_PROVIDER_KEY_PURPOSE = "oig-payment-provider-key-v1";

/** Eigener HKDF-Info-String fuer Signaturschluessel der Zahlungsanbieter-Benachrichtigungen. */
export const PAYMENT_WEBHOOK_SECRET_PURPOSE = "oig-payment-webhook-secret-v1";

/** Eigener HKDF-Info-String fuer Bezahllink-Tokens (Wiederabruf des Links durch den Betreiber). */
export const PAYLINK_TOKEN_PURPOSE = "oig-paylink-token-v1";

/** Eigener HKDF-Info-String fuer die Pruefsumme interner Notizen im Aenderungsprotokoll. */
export const NOTE_HMAC_PURPOSE = "oig-note-hmac-v1";

/** Eigener HKDF-Info-String fuer das Passwort des Rechnungs-Postfachs. */
export const INBOUND_MAIL_PASSWORD_PURPOSE = "oig-imap-v1";

/** Eigener HKDF-Info-String fuer die gespeicherte Online-Banking-PIN (nur bei ausdruecklich gewaehlter Speicherung). */
export const FINTS_PIN_PURPOSE = "oig-fints-pin-v1";

/** Eigener HKDF-Info-String fuer die Zugangsdaten der Dienste beim Kontoabruf (Zugangsdatei, PayPal-App). */
export const BANK_FEED_SECRET_PURPOSE = "oig-bank-feed-secret-v1";

/** Eigener HKDF-Info-String fuer die Pruefsumme einer abgelehnten PIN (verhindert erneutes Senden derselben PIN). */
export const FINTS_PIN_REJECT_PURPOSE = "oig-fints-pin-reject-v1";

/** Eigener HKDF-Info-String fuer den zwischengespeicherten Bankdatensatz (BPD/UPD mit Kontoinhaber und IBAN). */
export const FINTS_BANKINFO_PURPOSE = "oig-fints-bankinfo-v1";

/** Eigener HKDF-Info-String fuer Zugangsdaten und Tokens der Belegquellen (Plugins). */
export const PLUGIN_SECRET_PURPOSE = "oig-plugin-secret-v1";

/** Zugangsdaten und Zugangstoken verbundener Onlineshops. */
export const SHOP_SECRET_PURPOSE = "oig-shop-secret-v1";

/** Zugangsschluessel des zweiten Archivs (S3). */
export const S3_SECRET_PURPOSE = "oig-s3-archive-v1";

function key(purpose: string): Buffer {
  const secret = process.env.AUTH_SECRET;
  if (!secret || secret.length < 16) throw new SecretsUnavailableError();
  return Buffer.from(hkdfSync("sha256", Buffer.from(secret, "utf8"), "", purpose, 32));
}

export function encryptSecret(plain: string, purpose: string = DEFAULT_INFO): string {
  const k = key(purpose);
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", k, iv);
  const ct = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return ["v1", iv.toString("base64"), tag.toString("base64"), ct.toString("base64")].join(":");
}

export function decryptSecret(enc: string, purpose: string = DEFAULT_INFO): string {
  const [v, ivB, tagB, ctB] = enc.split(":");
  if (v !== "v1" || !ivB || !tagB || !ctB) throw new Error("Unbekanntes Geheimnisformat");
  const decipher = createDecipheriv("aes-256-gcm", key(purpose), Buffer.from(ivB, "base64"));
  decipher.setAuthTag(Buffer.from(tagB, "base64"));
  return Buffer.concat([decipher.update(Buffer.from(ctB, "base64")), decipher.final()]).toString("utf8");
}

/**
 * HMAC-SHA256 (hex) mit einem per HKDF aus AUTH_SECRET abgeleiteten Schluessel je `purpose`.
 * Fuer Werte, die nur verglichen, nie zurueckgelesen werden (Wiederherstellungscodes, Phase 17d).
 * Wirft `SecretsUnavailableError` ohne AUTH_SECRET.
 */
export function hmacWithDerivedKey(data: string, purpose: string): string {
  return createHmac("sha256", key(purpose)).update(data, "utf8").digest("hex");
}

/**
 * HMAC-SHA256 (hex) mit einem aus AUTH_SECRET abgeleiteten Schluessel: schlaegt kurze Vermerke
 * nicht dem Woerterbuch preis, ist aber fuer dieselbe Installation reproduzierbar. Ohne AUTH_SECRET: null.
 */
export function purposeHmacHex(purpose: string, data: string): string | null {
  try {
    return createHmac("sha256", key(purpose)).update(data, "utf8").digest("hex");
  } catch (e) {
    if (e instanceof SecretsUnavailableError) return null;
    throw e;
  }
}
