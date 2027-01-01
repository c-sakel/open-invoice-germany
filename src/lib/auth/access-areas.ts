/**
 * Arbeitsbereich je Seite, Route und Server-Aktion. Die Stufe (ansehen, bearbeiten, nur Inhaber) steht in access-routes.ts und
 * access-actions.ts, hier steht nur, zu welchem Bereich etwas gehoert. Es zaehlt der laengste passende Pfadanfang, neue Seiten
 * unter `/kunden/...` gehoeren also von selbst zu "Kunden & Produkte". Was keinen Bereich hat, darf nur der Inhaber;
 * access-coverage.test.ts schlaegt dann fehl.
 *
 * Aktionen in `src/app/<seite>/...` erben den Bereich ihrer Seite, Aktionen in `src/app/actions/` stehen unten je Datei.
 */
import { ANY_AREA, type Scope } from "@/lib/auth/areas";

/** Textvorlagen und Tags benutzt, wer Rechnungen schreibt. */
const TEXTS: Scope = [["RECHNUNGEN", "EINSTELLUNGEN"]];

const PATH_SCOPE: Readonly<Record<string, Scope>> = {
  // Gemeinsame Seiten: der Inhalt ist dort nach Bereich gefiltert (src/lib/auth/viewer-access.ts).
  "/": ANY_AREA,
  "/aufgaben": ANY_AREA,
  "/benachrichtigungen": ANY_AREA,
  "/funktionen": ANY_AREA,
  "/api/notifications": ANY_AREA,
  "/api/search": ANY_AREA,
  "/api/pdf-assets": ANY_AREA,

  "/rechnungen": ["RECHNUNGEN"],
  "/dokumente": ["RECHNUNGEN"],
  "/lieferscheine": ["RECHNUNGEN"],
  "/abos": ["RECHNUNGEN"],
  "/mahnwesen": ["RECHNUNGEN"],
  "/einnahmen": ["RECHNUNGEN"],
  "/shops": ["RECHNUNGEN"],
  "/api/shops": ["RECHNUNGEN"],
  "/vorlagen": ["RECHNUNGEN"],
  "/emails": ["RECHNUNGEN"],
  // Anhaenge haengen an einem Beleg oder an einem Kunden; die Route prueft den genauen Bereich (ATTACHMENT_SCOPE).
  "/api/attachments": [["RECHNUNGEN", "KUNDEN"]],
  "/api/dashboard": ["RECHNUNGEN"],
  "/api/delivery-notes": ["RECHNUNGEN"],
  "/api/documents": ["RECHNUNGEN"],
  "/api/dunning": ["RECHNUNGEN"],
  "/api/dunnings": ["RECHNUNGEN"],
  "/api/emails": ["RECHNUNGEN"],
  "/api/exports": ["RECHNUNGEN"],
  "/api/incomes": ["RECHNUNGEN"],
  "/api/invoices": ["RECHNUNGEN"],
  "/api/pdf/preview": ["RECHNUNGEN"],
  "/api/recurring": ["RECHNUNGEN"],
  "/api/text-templates": ["RECHNUNGEN"],

  "/eingang": ["BELEGE"],
  "/buchhaltung/belege-fehlen": ["BELEGE"],
  "/buchhaltung/regelmaessig": ["BELEGE"],
  "/buchhaltung/fahrten": ["BELEGE"],
  "/api/inbound-mail": ["BELEGE"],
  "/api/incoming-invoices": ["BELEGE"],

  "/bankabgleich": ["BANK"],
  "/buchhaltung/ueberweisungen": ["BANK"],
  "/buchhaltung/kasse": ["BANK"],
  "/buchhaltung/geldvorschau": ["BANK"],
  "/api/bank-statements": ["BANK"],
  "/api/payment-orders": ["BANK"],
  "/api/cash-books": ["BANK"],

  "/kunden": ["KUNDEN"],
  "/produkte": ["KUNDEN"],
  "/lager": ["KUNDEN"],
  "/api/customers": ["KUNDEN"],
  // Umsatz, offene Betraege und Mahnstand des Kunden
  "/api/customers/[id]/overview": ["KUNDEN", "RECHNUNGEN"],
  // Der Belegeditor braucht Vorbelegung und Auswahl auch ohne Zugriff auf die Kundenliste.
  "/api/customers/[id]/defaults": [["KUNDEN", "RECHNUNGEN"]],
  "/api/customers/[id]/last-document": ["RECHNUNGEN"],
  "/api/lookup/customers": [["KUNDEN", "RECHNUNGEN", "PROJEKTE"]],
  "/api/lookup/customers/[id]": [["KUNDEN", "RECHNUNGEN"]],
  "/api/lookup/products": [["KUNDEN", "RECHNUNGEN"]],
  "/api/exports/kunden.csv": ["KUNDEN"],
  "/api/exports/produkte.csv": ["KUNDEN"],
  "/api/imports": ["KUNDEN"],
  "/api/lager": ["KUNDEN"],

  "/projekte": ["PROJEKTE"],
  "/zeiten": ["PROJEKTE"],
  "/api/projects": ["PROJEKTE"],

  "/buchhaltung": ["STEUERN"],
  "/jahreswechsel": ["STEUERN"],
  "/api/datev": ["STEUERN"],

  "/buchhaltung/uebersicht": ["AUSWERTUNGEN"],
  "/buchhaltung/offene-posten": ["AUSWERTUNGEN"],
  "/buchhaltung/umsaetze": ["AUSWERTUNGEN"],
  "/buchhaltung/kostenstellen": ["AUSWERTUNGEN"],
  "/buchhaltung/planung": ["AUSWERTUNGEN"],
  "/buchhaltung/auswertungen": [["AUSWERTUNGEN", "STEUERN"]],
  "/buchhaltung/auswertungen/journal-export": ["STEUERN"],
  "/buchhaltung/auswertungen/senden": ["STEUERN"],
  "/api/reports": ["AUSWERTUNGEN"],

  "/einstellungen": ["EINSTELLUNGEN"],
  "/einstellungen/kurse": [["RECHNUNGEN", "BELEGE", "STEUERN", "EINSTELLUNGEN"]],
  "/einstellungen/tags": TEXTS,
  "/einstellungen/textvorlagen": TEXTS,
  "/einstellungen/vorlagen": TEXTS,
  "/einstellungen/kostenstellen": [["AUSWERTUNGEN", "STEUERN", "EINSTELLUNGEN"]],
  "/api/custom-fields": ["EINSTELLUNGEN"],
  "/api/dunning-settings": ["EINSTELLUNGEN"],
  "/api/dunning-stages": ["EINSTELLUNGEN"],
  "/api/notification-settings": ["EINSTELLUNGEN"],
  "/api/settings": ["EINSTELLUNGEN"],
};

/** Abweichender Bereich fuer eine einzelne Methode. */
const METHOD_SCOPE: Readonly<Record<string, Scope>> = {
  // Die Felder anlegen ist Einstellung, ausfuellen gehoert zum Kunden.
  "GET /api/custom-fields": [["KUNDEN", "EINSTELLUNGEN"]],
};

/** Aktionen in `src/app/actions/`: Bereich je Datei, `"datei#name"` fuer Ausnahmen. */
const ACTION_SCOPE: Readonly<Record<string, Scope>> = {
  invoices: ["RECHNUNGEN"],
  income: ["RECHNUNGEN"],
  shop: ["RECHNUNGEN"],
  "income#payIncomeFromBankAction": ["RECHNUNGEN", "BANK"],
  postal: ["RECHNUNGEN"],
  tags: TEXTS,
  "tags#tagDocumentAction": ["RECHNUNGEN"],
  "tags#untagDocumentAction": ["RECHNUNGEN"],
  templates: TEXTS,
  "text-templates": TEXTS,
  "templates-doc": ["RECHNUNGEN"],
  masterdata: ["KUNDEN"],
  "masterdata#saveOrganization": ["EINSTELLUNGEN"],
  // Neuer Kunde oder neues Produkt direkt beim Schreiben einer Rechnung.
  "masterdata#createCustomerInline": [["KUNDEN", "RECHNUNGEN"]],
  "masterdata#createProductInline": [["KUNDEN", "RECHNUNGEN"]],
  "customer-notes": ["KUNDEN"],
  "vat-check": [["KUNDEN", "RECHNUNGEN"]],
  stock: ["KUNDEN"],
  task: ANY_AREA,
  time: ["PROJEKTE"],
  projects: ["PROJEKTE"],
  // Erzeugt einen Rechnungsentwurf bzw. loest ihn wieder.
  "time#billTimesAction": ["PROJEKTE", "RECHNUNGEN"],
  "time#discardTimeDraftAction": ["PROJEKTE", "RECHNUNGEN"],
  "time#releaseTimesAction": ["PROJEKTE", "RECHNUNGEN"],
  travel: ["BELEGE"],
  expense: ["BELEGE"],
  "incoming-learning": ["BELEGE"],
  "incoming-reread": ["BELEGE"],
  "accounting-incoming": ["BELEGE"],
  transfer: ["BANK"],
  forecast: ["BANK"],
  "accounting-cash": ["BANK"],
  "accounting-cash#loadMissingReceiptsCountAction": ["BELEGE"],
  "accounting-cash#loadCashReceiptAction": ["BANK", "BELEGE"],
  // Der Versand nimmt immer Auswertungen und Steuerunterlagen zusammen.
  "advisor-report": ["STEUERN"],
  accounting: ["STEUERN"],
  "accounting-asset": ["STEUERN"],
  "accounting-report": ["STEUERN"],
  "accounting-datev": ["STEUERN"],
  oss: ["STEUERN"],
  "year-end": ["STEUERN"],
  plan: ["AUSWERTUNGEN"],
  "exchange-rate": [["RECHNUNGEN", "BELEGE", "STEUERN", "EINSTELLUNGEN"]],
  "cost-centers": [["AUSWERTUNGEN", "STEUERN", "EINSTELLUNGEN"]],
  // Der Bereich haengt am Beleg (Rechnung oder Eingangsbeleg) und wird in der Aktion geprueft.
  "cost-centers#assignCostCenterAction": [["RECHNUNGEN", "BELEGE"]],
  "base-interest-rate": ["EINSTELLUNGEN"],
  "document-settings": ["EINSTELLUNGEN"],
  "layout-design": ["EINSTELLUNGEN"],
  "payment-methods": ["EINSTELLUNGEN"],
};

/** Bereich der Seite, auf der die Aktion liegt, abweichend vom Pfad. */
const PAGE_ACTION_SCOPE: Readonly<Record<string, Scope>> = {
  // Der Link zum Kundenportal oeffnet alle Rechnungen des Kunden.
  "src/app/kunden/[id]/portal-actions.ts": ["KUNDEN", "RECHNUNGEN"],
};

const split = (path: string): string[] => path.split("/").filter(Boolean);
const PREFIXES = Object.entries(PATH_SCOPE).map(([path, scope]) => ({ segments: split(path), scope }));

/** Bereich eines Pfads (bereits dekodierte Segmente) oder eines Musters mit `[id]`. Die Startseite gilt nur fuer sich selbst. */
export function scopeOfSegments(path: readonly string[]): Scope | null {
  let best: { length: number; fixed: number; scope: Scope } | null = null;
  for (const { segments, scope } of PREFIXES) {
    if (segments.length > path.length || (segments.length === 0 && path.length > 0)) continue;
    if (!segments.every((s, i) => s.startsWith("[") || s === path[i])) continue;
    const fixed = segments.filter((s) => !s.startsWith("[")).length;
    if (!best || segments.length > best.length || (segments.length === best.length && fixed > best.fixed)) best = { length: segments.length, fixed, scope };
  }
  return best?.scope ?? null;
}

export function routeScope(method: string, path: readonly string[]): Scope | null {
  const key = `${method === "HEAD" || method === "OPTIONS" ? "GET" : method} /${path.join("/")}`;
  return Object.hasOwn(METHOD_SCOPE, key) ? METHOD_SCOPE[key]! : scopeOfSegments(path);
}

const ACTIONS_DIR = "src/app/actions/";

/** Bereich einer Server-Aktion; null = nicht eingeordnet, dann nur Inhaber. */
export function scopeOfAction(file: string, name: string): Scope | null {
  const own = (map: Readonly<Record<string, Scope>>, key: string): Scope | null => (Object.hasOwn(map, key) ? map[key]! : null);
  if (file.startsWith(ACTIONS_DIR)) {
    const key = file.slice(ACTIONS_DIR.length).replace(/\.tsx?$/, "");
    return own(ACTION_SCOPE, `${key}#${name}`) ?? own(ACTION_SCOPE, key);
  }
  return own(PAGE_ACTION_SCOPE, file) ?? (file.startsWith("src/app/") ? scopeOfSegments(split(file.slice("src/app/".length)).slice(0, -1)) : null);
}
