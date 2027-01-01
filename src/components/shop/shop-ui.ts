/** Worte und Klickanleitungen der Onlineshops (rein, auch fuer Client-Komponenten). */
import type { ShopProviderId } from "@/lib/shop/types";

export interface ShopSetup {
  provider: ShopProviderId;
  name: string;
  /** Ein Satz fuer die Auswahl. */
  summary: string;
  /** Schritt 1: Wo der Nutzer im Shop klickt. */
  steps: readonly string[];
  docsUrl: string;
  address: { label: string; placeholder: string; hint: string } | null;
  /** Die beiden Schluessel mit genau den Namen, die der Shop anzeigt. */
  keys: readonly { name: "key" | "secret" | "clientId" | "clientSecret"; label: string; placeholder: string; secret: boolean }[];
}

export const SHOP_SETUP: Readonly<Record<ShopProviderId, ShopSetup>> = {
  WOOCOMMERCE: {
    provider: "WOOCOMMERCE", name: "WooCommerce", summary: "Shop mit WordPress",
    steps: [
      "Melde dich in deinem WordPress an.",
      "Klicke links auf WooCommerce, dann Einstellungen, dann oben auf Erweitert und darunter auf REST-API.",
      "Klicke auf „Schlüssel hinzufügen“. Als Beschreibung passt „Buchhaltung“. Bei Berechtigungen wählst du „Lesen“.",
      "Klicke auf „API-Schlüssel generieren“. Lass die Seite offen: Den geheimen Schlüssel zeigt WooCommerce nur einmal.",
    ],
    docsUrl: "https://developer.woocommerce.com/docs/apis/rest-api/v3/authentication/",
    address: { label: "Adresse deines Shops", placeholder: "www.mein-shop.de", hint: "So, wie sie oben im Browser steht." },
    keys: [{ name: "key", label: "Kundenschlüssel (Consumer key)", placeholder: "ck_…", secret: false }, { name: "secret", label: "Geheimer Schlüssel (Consumer secret)", placeholder: "cs_…", secret: true }],
  },
  SHOPIFY: {
    provider: "SHOPIFY", name: "Shopify", summary: "Shop bei Shopify",
    steps: [
      "Öffne dev.shopify.com/dashboard mit dem Konto, dem dein Shop gehört. Klicke auf „Create app“ und nenne die App „Buchhaltung“.",
      "Trage bei „Scopes“ ein: read_orders, read_products. Klicke auf „Release“.",
      "Öffne in der App „Settings“, dann „Access requests“. Erlaube bei „Protected customer data access“ Name, Adresse und E-Mail. Sonst fehlen die Käufer auf der Rechnung.",
      "Klicke auf der Startseite der App auf „Install app“ und wähle deinen Shop.",
      "Öffne noch einmal „Settings“. Dort stehen Client-ID und Secret.",
    ],
    docsUrl: "https://shopify.dev/docs/apps/build/dev-dashboard/get-api-access-tokens",
    address: { label: "Name deines Shops bei Shopify", placeholder: "mein-shop.myshopify.com", hint: "Steht in der Shopify-Verwaltung oben in der Adresse hinter „store/“." },
    keys: [{ name: "clientId", label: "Client-ID", placeholder: "", secret: false }, { name: "clientSecret", label: "Secret", placeholder: "", secret: true }],
  },
  SHOPWARE: {
    provider: "SHOPWARE", name: "Shopware 6", summary: "Eigener Shop oder Shopware Cloud",
    steps: [
      "Melde dich in der Verwaltung deines Shops an.",
      "Klicke links unten auf Einstellungen, dann System, dann Integrationen.",
      "Klicke auf „Integration hinzufügen“ und nenne sie „Buchhaltung“. Gib ihr eine Rolle, die Bestellungen, Kunden und Produkte lesen darf.",
      "Kopiere beide Schlüssel, bevor du speicherst: Den Sicherheitsschlüssel zeigt Shopware nur einmal.",
    ],
    docsUrl: "https://docs.shopware.com/de/shopware-6-de/einstellungen/system/integrationen",
    address: { label: "Adresse deines Shops", placeholder: "www.mein-shop.de", hint: "So, wie sie oben im Browser steht." },
    keys: [{ name: "clientId", label: "Zugangs-ID", placeholder: "SWIA…", secret: false }, { name: "clientSecret", label: "Sicherheitsschlüssel", placeholder: "", secret: true }],
  },
  AMAZON: {
    provider: "AMAZON", name: "Amazon", summary: "Einmal im Monat eine Datei hochladen",
    steps: [
      "Melde dich bei Amazon Seller Central an.",
      "Öffne das Menü Berichte und dort die Steuerberichte.",
      "Lade den „Umsatzsteuer-Transaktionsbericht“ für den Monat herunter. Er ist meist ein paar Tage nach Monatsende fertig.",
      "Lade die Datei hier hoch. Ändere sie vorher nicht in Excel.",
    ],
    docsUrl: "https://developer-docs.amazon/sp-api/docs/report-type-values-tax",
    address: null,
    keys: [],
  },
};

const orders = (n: number): string => (n === 1 ? "1 Bestellung" : `${n} Bestellungen`);

/** Ergebnis eines Abrufs in einem Satz. */
export function shopRunText(r: { created: number; done: number; review: number; failed: number; before?: number; unknown?: number }): string {
  const waiting = r.review + r.failed;
  const parts = [r.created === 0 ? "Keine neuen Bestellungen." : `${orders(r.created)} neu geholt.`];
  if (waiting > 0) parts.push(waiting === 1 ? "Eine wartet auf dich." : `${waiting} warten auf dich.`);
  if ((r.before ?? 0) > 0) parts.push(`${r.before} Zeilen liegen vor deinem ersten Tag und blieben weg.`);
  if ((r.unknown ?? 0) > 0) parts.push(`${r.unknown} Zeilen haben eine unbekannte Art und wurden nicht übernommen.`);
  return parts.join(" ");
}

/** Was mit neuen Bestellungen passiert, in einem Satz. */
export function shopModeText(s: { mode: "INVOICE" | "INCOME" | null; invoiceAction: string; sendMail: boolean; incomeGrouping: string; autoBook: boolean }): string {
  if (s.mode === null) return "Noch nicht fertig eingerichtet.";
  if (s.mode === "INVOICE") {
    if (s.invoiceAction !== "FINAL") return "Aus jeder Bestellung wird ein Rechnungsentwurf.";
    return s.sendMail ? "Aus jeder Bestellung wird eine fertige Rechnung, die gleich per E-Mail hinausgeht." : "Aus jeder Bestellung wird eine fertige Rechnung.";
  }
  const what = s.incomeGrouping === "DAILY" ? "Die Verkäufe eines Tages werden zusammen zu einer Einnahme" : "Jede Bestellung wird eine Einnahme";
  return `${what}${s.autoBook ? " und gleich gebucht." : ", die du noch bestätigst."}`;
}

export const SHOP_TAB_LABEL = { all: "Alle", review: "Bitte prüfen", open: "Wartet", done: "Erledigt", ignored: "Nicht übernommen" } as const;

const dateTime = new Intl.DateTimeFormat("de-DE", { timeZone: "Europe/Berlin", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
export const shopTime = (d: Date | string): string => `${dateTime.format(new Date(d))} Uhr`.replace(",", "");
const date = new Intl.DateTimeFormat("de-DE", { timeZone: "Europe/Berlin", dateStyle: "medium" });
export const shopDay = (d: Date | string): string => date.format(new Date(d));

const month = new Intl.DateTimeFormat("de-DE", { timeZone: "UTC", month: "long", year: "numeric" });
export const shopMonth = (m: string): string => month.format(new Date(`${m}-01T00:00:00Z`));
