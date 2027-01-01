/** Worte der Shop-Anbindung, auch fuer Client-Komponenten: Anbieter, Zustaende, Gruende und Fehler in einfachem Deutsch. */
import type { ShopErrorCode, ShopProviderId } from "@/lib/shop/types";

export const SHOP_PROVIDER_LABEL: Readonly<Record<ShopProviderId, string>> = { WOOCOMMERCE: "WooCommerce", SHOPIFY: "Shopify", SHOPWARE: "Shopware 6", AMAZON: "Amazon" };

export const SHOP_ORDER_STATES = ["WAITING", "OPEN", "REVIEW", "DONE", "IGNORED", "FAILED"] as const;
export type ShopOrderState = (typeof SHOP_ORDER_STATES)[number];
export const SHOP_STATE_LABEL: Readonly<Record<ShopOrderState, string>> = {
  WAITING: "Wartet auf Zahlung", OPEN: "Kommt gleich dran", REVIEW: "Bitte prüfen", DONE: "Erledigt", IGNORED: "Nicht übernommen", FAILED: "Hat nicht geklappt",
};

export const SHOP_REASONS = [
  "TEST_ORDER", "GIFT_CARD", "TAX_UNCLEAR", "FOREIGN_STOCK", "BUYER_HIDDEN", "ROW_UNKNOWN", "SUM_MISMATCH", "TAX_MISMATCH", "FOREIGN_CURRENCY", "COUNTRY_MISSING", "SPECIAL_REGION", "KU_WITH_TAX",
  "MARKETPLACE_TAX", "ZERO_RATE", "RATE_UNKNOWN", "VAT_ID_INVALID", "VAT_ID_WITH_TAX", "EU_WITHOUT_TAX", "OSS_NOT_SET", "OSS_CHECK", "OSS_RATE", "COUNTRY_DIFFERS", "EXPORT_WITH_TAX", "SERVICE_ABROAD", "ADDRESS_MISSING",
  "CHANGED_AFTER", "CANCELLED_AFTER", "REFUND_UNCLEAR", "REFUND_CREDIT", "REFUND_DRAFT", "REFUND_IST_MONTH", "REFUND_BANK", "REFUND_TOO_HIGH", "REFUND_ORDER_UNKNOWN", "INCOME_DISCARDED",
  "CANCELLED", "REFUNDED_BEFORE", "EMPTY", "BY_USER", "NOT_ACCEPTED", "INTERNAL",
] as const;
export type ShopReason = (typeof SHOP_REASONS)[number];

/** Was los ist und was zu tun ist, je in hoechstens zwei kurzen Saetzen. */
export const SHOP_REASON_TEXT: Readonly<Record<ShopReason, string>> = {
  TEST_ORDER: "Das ist eine Testbestellung. Sie zählt nicht als Umsatz.",
  GIFT_CARD: "In der Bestellung ist ein Gutschein. Ob darauf schon Steuer fällig ist, hängt von der Art des Gutscheins ab.",
  TAX_UNCLEAR: "Der Steuersatz ist in der Bestellung nicht eindeutig. Prüfe die Steuer im Shop.",
  FOREIGN_STOCK: "Die Ware kam aus einem Lager im Ausland. Dafür gelten andere Steuerregeln. Frag deine Steuerberatung.",
  BUYER_HIDDEN: "Der Shop gibt die Daten des Käufers nicht heraus.",
  ROW_UNKNOWN: "Ein Teil der Bestellung ist hier unbekannt.",
  SUM_MISMATCH: "Die Positionen ergeben nicht den Betrag der Bestellung.",
  TAX_MISMATCH: "Die Steuer passt nicht zum Steuersatz. Prüfe die Steuer im Shop.",
  FOREIGN_CURRENCY: "Die Bestellung ist nicht in Euro.",
  COUNTRY_MISSING: "In der Bestellung fehlt das Land des Käufers.",
  SPECIAL_REGION: "Für diesen Ort gelten besondere Steuerregeln, zum Beispiel Helgoland, Büsingen, Nordirland oder die Kanaren.",
  KU_WITH_TAX: "Du bist Kleinunternehmer, der Shop hat aber Umsatzsteuer berechnet. Schalte die Steuer im Shop aus.",
  MARKETPLACE_TAX: "Der Marktplatz gibt an, dass er die Steuer selbst zahlt. Ob das bei dir stimmt, muss ein Mensch prüfen.",
  ZERO_RATE: "Ein Verkauf in Deutschland ohne Umsatzsteuer. Prüfe, ob das stimmt.",
  RATE_UNKNOWN: "Dieser Steuersatz gehört nicht nach Deutschland. Prüfe die Steuer im Shop.",
  VAT_ID_INVALID: "Die USt-IdNr. des Käufers ist nicht gültig aufgebaut.",
  VAT_ID_WITH_TAX: "Der Käufer hat eine USt-IdNr. angegeben, der Shop hat trotzdem Steuer berechnet.",
  EU_WITHOUT_TAX: "Ein Verkauf ins EU-Ausland ohne Steuer, aber ohne USt-IdNr. des Käufers. Dann fehlt die Steuer.",
  OSS_NOT_SET: "Der Shop hat die Steuer eines anderen EU-Lands berechnet. Stelle zuerst ein, ob du den One-Stop-Shop (OSS) nutzt.",
  OSS_CHECK: "Du nutzt den One-Stop-Shop, der Shop hat aber deutsche Steuer berechnet. Prüfe die Steuer im Shop.",
  OSS_RATE: "Der Steuersatz ist höher als der normale Satz des Landes.",
  COUNTRY_DIFFERS: "Rechnungsadresse und Lieferadresse liegen in verschiedenen Ländern. Entscheidend ist das Land der Lieferung.",
  EXPORT_WITH_TAX: "Ein Verkauf in ein Land außerhalb der EU, aber mit Umsatzsteuer.",
  SERVICE_ABROAD: "Eine Leistung an Kunden außerhalb der EU. Wo sie versteuert wird, hängt vom Einzelfall ab.",
  ADDRESS_MISSING: "Name oder Anschrift des Käufers ist unvollständig. Ohne sie geht keine Rechnung.",
  CHANGED_AFTER: "Die Bestellung wurde im Shop geändert, nachdem sie hier übernommen war. Prüfe den Beleg.",
  CANCELLED_AFTER: "Die Bestellung wurde im Shop abgebrochen, nachdem sie hier übernommen war. Prüfe den Beleg.",
  REFUND_UNCLEAR: "Der Shop meldet eine Erstattung, nennt aber nicht den Betrag je Steuersatz.",
  REFUND_CREDIT: "Im Shop wurde Geld erstattet. Schreibe dazu eine Gutschrift.",
  REFUND_DRAFT: "Im Shop wurde Geld erstattet, die Rechnung ist aber noch ein Entwurf. Passe den Entwurf von Hand an.",
  REFUND_IST_MONTH: "Die Erstattung kam in einem anderen Monat als die Zahlung. Die Steuer dafür ist schon gemeldet, das muss ein Mensch buchen.",
  REFUND_BANK: "Die Zahlung ist schon mit deinem Bankkonto abgeglichen. Nimm die Erstattung deshalb von Hand auf.",
  REFUND_TOO_HIGH: "Die Erstattung ist höher als der Betrag, der hier noch offen oder bezahlt ist.",
  REFUND_ORDER_UNKNOWN: "Zu dieser Erstattung fehlt hier der Verkauf. Lies auch den Bericht des Verkaufsmonats ein.",
  INCOME_DISCARDED: "Die Einnahme zu dieser Bestellung ist verworfen.",
  CANCELLED: "Im Shop abgebrochen.",
  REFUNDED_BEFORE: "Im Shop ganz erstattet, bevor sie hier übernommen war.",
  EMPTY: "Die Bestellung kostet nichts.",
  BY_USER: "Du kümmerst dich selbst darum.",
  NOT_ACCEPTED: "Die Angaben der Bestellung ließen sich so nicht übernehmen.",
  INTERNAL: "Da ist etwas schiefgegangen. Versuch es noch einmal.",
};

/** Hinweis, wo der Nutzer den Grund aus der Welt schafft. */
export const SHOP_REASON_LINK: Readonly<Partial<Record<ShopReason, { href: string; label: string }>>> = {
  OSS_NOT_SET: { href: "/einstellungen/buchhaltung", label: "One-Stop-Shop einstellen" },
};

/** Bei diesen Gruenden laesst sich trotzdem ein Entwurf anlegen: Zeilen, Betraege und Anschrift sind da. */
export const SHOP_DRAFT_POSSIBLE: ReadonlySet<ShopReason> = new Set<ShopReason>([
  "GIFT_CARD", "FOREIGN_STOCK", "TAX_MISMATCH", "SPECIAL_REGION", "KU_WITH_TAX", "MARKETPLACE_TAX", "ZERO_RATE", "RATE_UNKNOWN", "VAT_ID_INVALID", "VAT_ID_WITH_TAX", "EU_WITHOUT_TAX", "OSS_NOT_SET", "OSS_CHECK", "OSS_RATE",
  "COUNTRY_DIFFERS", "EXPORT_WITH_TAX", "SERVICE_ABROAD",
]);

export const SHOP_ERROR_TEXT: Readonly<Record<ShopErrorCode, string>> = {
  ADDRESS_INVALID: "Diese Adresse geht nicht. Trage sie so ein, wie sie oben im Browser steht, zum Beispiel www.mein-shop.de.",
  NETWORK_BLOCKED: "Diese Installation darf gerade keine fremden Dienste abrufen.",
  NETWORK_FAILED: "Der Shop ist gerade nicht erreichbar. Prüfe die Adresse und versuche es noch einmal.",
  TIMEOUT: "Der Shop hat zu lange nicht geantwortet. Versuche es später noch einmal.",
  REDIRECT: "Dein Shop leitet auf eine andere Adresse um. Trage die Adresse genau so ein, wie sie im Browser steht, zum Beispiel mit www.",
  NOT_A_SHOP: "Unter dieser Adresse antwortet kein passender Shop. Prüfe die Adresse.",
  LOGIN_FAILED: "Der Shop hat die Zugangsdaten abgelehnt. Kopiere beide Schlüssel noch einmal, ohne Leerzeichen.",
  RIGHTS_MISSING: "Der Schlüssel darf keine Bestellungen lesen. Gib ihm im Shop das Recht zum Lesen.",
  CUSTOMER_DATA_LOCKED: "Shopify gibt die Kundendaten noch nicht frei. Öffne deine App im Dev Dashboard, dann Settings, Access requests und erlaube dort Name, Adresse und E-Mail.",
  NOT_SAME_ORGANIZATION: "Die App und der Shop gehören zu verschiedenen Shopify-Konten. Lege die App mit dem Konto an, dem der Shop gehört.",
  RATE_LIMIT: "Der Shop bittet um eine Pause. Der nächste Abruf macht von selbst weiter.",
  SHOP_DOWN: "Der Shop meldet selbst einen Fehler. Versuche es später noch einmal.",
  ANSWER_INVALID: "Die Antwort des Shops war nicht lesbar. Passiert das öfter, prüfe, ob im Shop ein Update ansteht.",
  TOO_LARGE: "Das war zu viel auf einmal.",
  NOT_CONNECTED: "Der Shop ist noch nicht verbunden.",
  FILE_INVALID: "Diese Datei ließ sich nicht lesen. Lade den Bericht bei Amazon noch einmal herunter und ändere ihn nicht in Excel.",
  FILE_COLUMNS: "Das ist nicht der richtige Bericht. Gebraucht wird der Umsatzsteuer-Transaktionsbericht.",
  FILE_CURRENCY: "Die Datei enthält eine unbekannte Währung.",
  INTERNAL: "Da ist etwas schiefgegangen. Versuche es noch einmal.",
};

export function shopReasonText(code: string | null): string {
  return code !== null && code in SHOP_REASON_TEXT ? SHOP_REASON_TEXT[code as ShopReason] : SHOP_REASON_TEXT.INTERNAL;
}

export function shopErrorText(code: string | null): string {
  return code !== null && code in SHOP_ERROR_TEXT ? SHOP_ERROR_TEXT[code as ShopErrorCode] : SHOP_ERROR_TEXT.INTERNAL;
}
