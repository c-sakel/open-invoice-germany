/**
 * Zugriffsstufe je Seite und je Route (ausser /api/v1, dort gilt nur der API-Schluessel mit seinem Scope).
 * Der Proxy schlaegt hier bei JEDER Anfrage nach; was fehlt, darf nur der Inhaber. access-coverage.test.ts zaehlt alle
 * page.tsx/route.ts auf und schlaegt fehl, wenn eine ohne Eintrag dazukommt. Neue Seite oder Route: hier eintragen.
 *
 * `read` heisst ansehen und herunterladen und gilt nur fuer GET ohne fachliches Schreiben und ohne Zugangsdaten.
 * Der Bereich (Rechnungen, Bank ...) steht in access-areas.ts. GET-Routen, die schreiben (z. B. der Rueckweg der Plugin-Anmeldung) oder Geheimnisse liefern, sind hoeher eingestuft.
 */
import { routeScope } from "@/lib/auth/access-areas";
import type { Scope } from "@/lib/auth/areas";
import { AUDITOR_PATHS, type AuditorLimit } from "@/lib/auth/auditor";
import { OWNER_ONLY, allows, type Access, type Grant, type Need, type Role } from "@/lib/auth/roles";

export type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

export const PAGE_ACCESS: Readonly<Record<string, Access>> = {
  // Ohne Anmeldung
  "/login": "public",
  "/login/zweiter-faktor": "public",
  "/login/passwort-vergessen": "public",
  "/login/passwort-zuruecksetzen/[token]": "public",
  "/login/einladung/[token]": "public",
  "/setup": "public",
  "/angebot/[token]": "public",
  "/portal/[token]": "public",
  "/portal/[token]/angebot/[id]": "public",
  "/zahlen/[token]": "public",

  // Eigenes Konto
  "/einstellungen/konto": "self",
  "/kein-zugriff": "self",

  // Verkauf
  "/": "read",
  "/rechnungen": "read",
  "/rechnungen/[id]": "read",
  "/rechnungen/neu": "work",
  "/rechnungen/[id]/bearbeiten": "work",
  "/rechnungen/[id]/teilgutschrift": "work",
  "/dokumente": "read",
  "/dokumente/[id]": "read",
  "/dokumente/neu": "work",
  "/dokumente/[id]/bearbeiten": "work",
  "/lieferscheine": "read",
  "/lieferscheine/[id]": "read",
  "/lieferscheine/neu": "work",
  "/lieferscheine/[id]/bearbeiten": "work",
  "/abos": "read",
  "/abos/[id]": "read",
  "/abos/neu": "work",
  "/abos/[id]/bearbeiten": "work",
  "/mahnwesen": "read",
  "/projekte": "read",
  "/projekte/neu": "work",
  "/projekte/[id]": "read",
  "/projekte/[id]/bearbeiten": "work",
  "/zeiten": "read",
  "/einnahmen": "read",
  "/einnahmen/[id]": "read",
  "/einnahmen/neu": "work",
  "/shops": "read",
  "/shops/[id]": "read",
  "/shops/[id]/einstellungen": "owner",
  "/shops/neu": "owner",
  "/aufgaben": "work",
  "/jahreswechsel": "read",
  "/pruefung": "owner",
  "/vorlagen": "work",
  "/emails/[id]": "work",
  "/benachrichtigungen": "work",
  "/funktionen": "read",
  "/kunden": "read",
  "/kunden/[id]": "read",
  "/kunden/neu": "work",
  "/kunden/import": "work",
  "/kunden/[id]/bearbeiten": "work",
  "/produkte": "read",
  "/produkte/[id]": "work",
  "/produkte/neu": "work",
  "/produkte/import": "work",
  "/lager": "read",
  "/lager/artikel/[id]": "read",
  "/lager/orte": "read",
  "/lager/orte/[id]": "read",
  "/lager/etiketten": "work",

  // Belege, Zahlungen, Buchhaltung
  "/eingang": "read",
  "/eingang/[id]": "read",
  "/eingang/[id]/druck": "read",
  "/eingang/postfach": "work",
  "/bankabgleich": "read",
  "/bankabgleich/verbinden": "work",
  "/buchhaltung/uebersicht": "read",
  "/buchhaltung/offene-posten": "read",
  "/buchhaltung/umsaetze": "read",
  "/buchhaltung/kostenstellen": "read",
  "/buchhaltung/planung": "read",
  "/buchhaltung/belege-fehlen": "read",
  "/buchhaltung/ueberweisungen": "read",
  "/buchhaltung/ueberweisungen/[id]": "read",
  "/buchhaltung/regelmaessig": "read",
  "/buchhaltung/regelmaessig/[id]": "read",
  "/buchhaltung/regelmaessig/neu": "work",
  "/buchhaltung/geldvorschau": "read",
  "/buchhaltung/kasse": "read",
  "/buchhaltung/kasse/[id]": "read",
  "/buchhaltung/fahrten": "read",
  "/buchhaltung/umsatzsteuer": "read",
  "/buchhaltung/oss": "read",
  "/buchhaltung/klaeren": "read",
  "/buchhaltung/auswertungen": "read",
  "/buchhaltung/auswertungen/bwa": "read",
  "/buchhaltung/auswertungen/euer": "read",
  "/buchhaltung/auswertungen/guv": "read",
  "/buchhaltung/auswertungen/kontenblatt": "read",
  "/buchhaltung/auswertungen/kurzauswertung": "read",
  "/buchhaltung/auswertungen/salden": "read",
  "/buchhaltung/auswertungen/senden": "work",
  "/buchhaltung/auswertungen/umsatzsteuer": "read",
  "/buchhaltung/auswertungen/zehn-tage": "read",
  "/buchhaltung/auswertungen/zm": "read",
  "/buchhaltung/perioden": "read",
  "/buchhaltung/datev": "read",
  "/buchhaltung/journal": "read",
  "/buchhaltung/anlagen": "read",
  "/buchhaltung/anlagen/[id]": "read",
  "/buchhaltung/anlagen/afa": "work",
  "/buchhaltung/handbuchung": "work",
  "/buchhaltung/wertabgabe": "work",

  // Einstellungen: Texte, Kurse und Tags gehoeren zur taeglichen Arbeit. `read` braucht den Bereich Einstellungen (Mitarbeit und
  // Steuerbuero haben ihn nicht). Zugangsdaten, Benutzer, Buchungsregeln und Protokolle bleiben beim Inhaber.
  "/einstellungen/kurse": "work",
  "/einstellungen/tags": "work",
  "/einstellungen/kostenstellen": "work",
  "/einstellungen/textvorlagen": "work",
  "/einstellungen/textvorlagen/[id]": "work",
  "/einstellungen/vorlagen": "work",
  "/einstellungen/vorlagen/[id]": "work",
  "/einstellungen": "read",
  "/einstellungen/api": "owner",
  "/einstellungen/api/assistent": "owner",
  "/einstellungen/api/assistent/verbinden": "owner",
  "/einstellungen/api/doku": "owner",
  "/einstellungen/api/protokoll": "owner",
  "/einstellungen/api/protokoll/[id]": "owner",
  "/einstellungen/api/webhooks": "owner",
  "/einstellungen/api/webhooks/[id]": "owner",
  "/einstellungen/auslesen": "owner",
  "/einstellungen/automatisierung": "owner",
  "/einstellungen/belege": "read",
  "/einstellungen/benachrichtigungen": "read",
  "/einstellungen/benutzer": "owner",
  "/einstellungen/benutzer/[id]": "owner",
  "/einstellungen/briefpapier": "read",
  "/einstellungen/briefpapier/designer": "read",
  "/einstellungen/buchhaltung": "owner",
  "/einstellungen/buchhaltung/bankregeln": "owner",
  "/einstellungen/buchhaltung/geldkonten": "owner",
  "/einstellungen/datev": "owner",
  "/einstellungen/dokumente": "read",
  "/einstellungen/druckoptionen": "read",
  "/einstellungen/email": "owner",
  "/einstellungen/kontoabruf": "owner",
  "/einstellungen/kundenfelder": "read",
  "/einstellungen/kundenportal": "read",
  "/einstellungen/mahnwesen": "read",
  "/einstellungen/marke": "read",
  "/einstellungen/nummernkreise": "read",
  "/einstellungen/online-zahlung": "owner",
  "/einstellungen/plugins": "owner",
  "/einstellungen/plugins/[id]": "owner",
  "/einstellungen/post": "owner",
  "/einstellungen/postfach": "owner",
  "/einstellungen/pruefung": "owner",
  "/einstellungen/pruefung/archiv": "owner",
  "/einstellungen/pruefung/protokoll": "owner",
  "/einstellungen/pruefung/export": "owner",
  "/einstellungen/pruefung/verfahrensdokumentation": "owner",
  "/einstellungen/pruefung/aufbewahrung": "owner",
  "/einstellungen/pruefung/berichte": "owner",
  "/einstellungen/pruefung/nummern": "owner",
  "/einstellungen/webhooks": "owner",
  "/einstellungen/zahlungsmethoden": "read",
  "/einstellungen/zahlungsmethoden/[id]": "read",
  "/einstellungen/zahlungsregeln": "read",
};

const R = { GET: "read" } as const;
const W = { POST: "work" } as const;

export const ROUTE_ACCESS: Readonly<Record<string, Readonly<Partial<Record<Method, Access>>>>> = {
  // Ohne Anmeldung oder mit eigener Pruefung in der Route (Cron-Geheimnis, Token im Link, Zwischen-Cookie, /api/docs)
  "/.well-known/appspecific/com.tesla.3p.public-key.pem": { GET: "public" },
  "/.well-known/oauth-authorization-server": { GET: "public" },
  "/.well-known/oauth-protected-resource": { GET: "public" },
  "/.well-known/oauth-protected-resource/api/mcp": { GET: "public" },
  "/api/mcp": { POST: "public" },
  "/api/mcp/revoke": { POST: "public" },
  "/api/mcp/token": { POST: "public" },
  "/manifest.webmanifest": { GET: "public" },
  "/api/health": { GET: "public" },
  "/api/live": { GET: "public" },
  "/api/auth/login": { POST: "public" },
  "/api/auth/logout": { POST: "public" },
  "/api/auth/password": { POST: "public" },
  "/api/auth/password-reset/confirm": { POST: "public" },
  "/api/auth/password-reset/request": { POST: "public" },
  "/api/auth/invitation": { POST: "public" },
  "/api/auth/passkey/login": { POST: "public" },
  "/api/auth/passkey/options": { POST: "public" },
  "/api/auth/second-factor": { POST: "public" },
  "/api/auth/setup": { POST: "public" },
  "/api/branding/appLogo": { GET: "public" },
  "/api/branding/icon": { GET: "public" },
  "/api/cron/run-all": { GET: "public", POST: "public" },
  "/api/cron/run-dunning": { GET: "public", POST: "public" },
  "/api/cron/run-recurring": { GET: "public", POST: "public" },
  "/api/docs": { GET: "public" },
  "/api/docs/assets/[...file]": { GET: "public" },
  "/api/public/angebot/[token]/pdf": { GET: "public" },
  "/api/public/payments/[provider]/[webhookPathId]": { POST: "public" },
  "/api/public/plugin/[id]/beleg": { GET: "public", POST: "public" },
  "/api/public/portal/[token]/[docType]/[docId]/[fileKind]": { GET: "public" },
  "/zahlen/[token]/bezahlen": { POST: "public" },

  // Eigenes Konto
  "/api/account/passkeys": { POST: "self", DELETE: "self" },
  "/api/account/passkeys/confirm": { POST: "self" },
  "/api/account/passkeys/options": { POST: "self" },
  "/api/account/sessions": { DELETE: "self" },
  "/api/account/totp/disable": { POST: "self" },
  "/api/account/totp/enable": { POST: "self" },
  "/api/account/totp/recovery-codes": { POST: "self" },
  "/api/account/totp/setup": { POST: "self" },

  // Ansehen und herunterladen; Aendern ist Arbeit
  "/api/attachments": W,
  "/api/attachments/[id]": { GET: "read", DELETE: "work" },
  "/api/bank-statements": W,
  "/api/customers/[id]/addresses": { GET: "read", POST: "work" },
  "/api/customers/[id]/addresses/[addressId]": { PATCH: "work", DELETE: "work" },
  "/api/customers/[id]/addresses/[addressId]/default": W,
  "/api/customers/[id]/contacts": { GET: "read", POST: "work" },
  "/api/customers/[id]/contacts/[contactId]": { PATCH: "work", DELETE: "work" },
  "/api/customers/[id]/contacts/[contactId]/default": W,
  "/api/customers/[id]/custom-fields": { PUT: "work" },
  "/api/customers/[id]/defaults": { GET: "work", PUT: "work" },
  "/api/customers/[id]/last-document": { GET: "work" },
  "/api/customers/[id]/overview": R,
  "/api/dashboard": R,
  "/api/datev/[id]/file": R,
  "/api/datev/[id]/receipts": R,
  "/api/delivery-notes": { GET: "read", POST: "work" },
  "/api/delivery-notes/[id]": { PATCH: "work" },
  "/api/delivery-notes/[id]/billing": R,
  "/api/delivery-notes/[id]/duplicate": W,
  "/api/delivery-notes/[id]/partial-invoice": W,
  "/api/delivery-notes/[id]/pdf": R,
  "/api/delivery-notes/[id]/print-options": { PUT: "work" },
  "/api/delivery-notes/[id]/status": W,
  "/api/delivery-notes/[id]/timeline": R,
  "/api/documents": { GET: "read", POST: "work" },
  "/api/documents/[id]": { PATCH: "work" },
  "/api/documents/[id]/billing": R,
  "/api/documents/[id]/convert": W,
  "/api/documents/[id]/downpayment-invoice": W,
  "/api/documents/[id]/duplicate": W,
  "/api/documents/[id]/final-invoice": W,
  "/api/documents/[id]/partial-invoice": W,
  "/api/documents/[id]/pdf": R,
  "/api/documents/[id]/print-options": { PUT: "work" },
  "/api/documents/[id]/remaining": { GET: "work" },
  // Freigabelinks sind Zugangsdaten: nicht fuer reine Leser.
  "/api/documents/[id]/share-links": { GET: "work", POST: "work" },
  "/api/documents/[id]/share-links/[linkId]": { DELETE: "work" },
  "/api/documents/[id]/share-links/[linkId]/token": { GET: "work" },
  "/api/documents/[id]/status": W,
  "/api/documents/[id]/take-over-prefill": W,
  "/api/documents/[id]/timeline": R,
  "/api/dunning/overview": R,
  "/api/dunnings/[id]/pdf": R,
  "/api/dunnings/[id]/send": W,
  // Gesendete Mails enthalten Freigabe-, Portal- und Bezahllinks.
  "/api/emails/[id]": { GET: "work" },
  "/api/emails/prefill": { GET: "work" },
  "/api/emails/preview": W,
  "/api/emails/send": W,
  "/api/exports/[file]": R,
  "/api/cash-books/[id]/export": R,
  "/api/imports/[resource]": { GET: "work", POST: "work" },
  "/api/inbound-mail/[id]/file": { GET: "work" },
  "/api/incoming-invoices": W,
  "/api/incoming-invoices/[id]/attachment/[n]": R,
  "/api/incoming-invoices/[id]/file": R,
  "/api/incoming-invoices/[id]/preview": R,
  "/api/incoming-invoices/capture": W,
  "/api/incoming-invoices/export": R,
  "/api/invoices": { GET: "read", POST: "work" },
  "/api/invoices/[id]": { PATCH: "work" },
  "/api/invoices/[id]/cancel": W,
  "/api/invoices/[id]/cancel-preview": { GET: "work" },
  "/api/invoices/[id]/credit": W,
  "/api/invoices/[id]/delivery-note": W,
  "/api/invoices/[id]/dunning": W,
  "/api/invoices/[id]/dunning-state": W,
  "/api/invoices/[id]/duplicate": W,
  "/api/invoices/[id]/finalize": W,
  "/api/invoices/[id]/payment": W,
  "/api/invoices/[id]/payment/[pid]/reverse": W,
  "/api/invoices/[id]/pdf": R,
  "/api/invoices/[id]/print-options": { PUT: "work" },
  "/api/invoices/[id]/remaining": { GET: "work" },
  "/api/invoices/[id]/skonto-check": { GET: "work" },
  "/api/invoices/[id]/timeline": R,
  "/api/invoices/[id]/xrechnung": R,
  "/api/invoices/[id]/zugferd": R,
  "/api/invoices/bulk-cancel": W,
  "/api/invoices/bulk-cancel/preview": W,
  "/api/invoices/bulk-send": W,
  "/api/invoices/bulk-send/preview": W,
  "/api/invoices/pdf-zip": { GET: "read" },
  "/api/lager/etiketten": W,
  "/api/lookup/customers": R,
  "/api/lookup/customers/[id]": R,
  "/api/lookup/products": R,
  "/api/notifications": { GET: "work" },
  "/api/notifications/read": W,
  "/api/notifications/unread-count": R,
  "/api/payment-orders/[id]/file": { GET: "work" },
  "/api/pdf-assets/[version]/[file]": R,
  "/api/pdf/preview": W,
  "/api/recurring": { GET: "read", POST: "work" },
  "/api/recurring/[id]": { PATCH: "work" },
  "/api/recurring/[id]/run": W,
  "/api/recurring/[id]/usage": W,
  "/api/recurring/[id]/usage/[usageId]": { DELETE: "work" },
  "/api/shops/[id]/file": W,
  "/api/incomes": W,
  "/api/incomes/[id]/file": R,
  "/api/incomes/[id]/preview": R,
  "/api/reports/[file]": R,
  "/buchhaltung/offene-posten/csv": R,
  "/buchhaltung/umsaetze/csv": R,
  "/buchhaltung/kostenstellen/csv": R,
  "/zeiten/csv": R,
  "/zeiten/nachweis": R,
  "/buchhaltung/planung/csv": R,
  "/api/search": R,
  "/api/text-templates": { GET: "work" },
  "/api/text-templates/pick": { GET: "work" },
  "/buchhaltung/auswertungen/datei/[bericht]": R,
  "/buchhaltung/auswertungen/euer/csv": R,
  "/buchhaltung/auswertungen/journal-export": R,
  "/buchhaltung/auswertungen/kontenblatt/daten": R,
  "/buchhaltung/auswertungen/kurzauswertung/csv": R,
  "/buchhaltung/auswertungen/salden/csv": R,
  "/buchhaltung/auswertungen/umsatzsteuer/csv": R,
  "/buchhaltung/auswertungen/zm/csv": R,
  "/buchhaltung/uebersicht/csv": R,
  "/buchhaltung/oss/csv": R,

  // Einstellungen und Zugangsdaten
  "/api/api-keys": { GET: "owner", POST: "owner" },
  "/api/api-keys/[id]": { PATCH: "owner", DELETE: "owner" },
  "/api/api-keys/[id]/rotate": { POST: "owner" },
  "/api/custom-fields": { GET: "work", POST: "work" },
  "/api/custom-fields/[id]": { PATCH: "work", DELETE: "work" },
  "/api/custom-fields/reorder": { POST: "work" },
  "/api/dunning-settings": { GET: "read", PUT: "work" },
  "/api/dunning-stages": { GET: "read", POST: "work" },
  "/api/dunning-stages/[id]": { PATCH: "work", DELETE: "work" },
  "/api/dunning-stages/reorder": { POST: "work" },
  "/api/notification-settings": { GET: "read", PUT: "work" },
  // GET, aber schreibend: speichert die Zugangsdaten der Belegquelle.
  "/api/plugins/oauth/callback": { GET: "owner" },
  "/api/scheduler/run": { POST: "owner" },
  "/api/scheduler/runs": { GET: "owner" },
  "/api/settings/api-log": { PUT: "owner", DELETE: "owner" },
  "/api/settings/api-log/csv": { GET: "owner" },
  "/api/settings/mcp": { PUT: "owner" },
  "/api/settings/mcp/connect": { POST: "owner" },
  "/api/settings/mcp/connections/[id]": { DELETE: "owner" },
  "/api/settings/audit/chain": { GET: "owner", POST: "owner" },
  "/api/settings/audit/chain/confirm": { POST: "owner" },
  "/api/settings/audit/controls/[id]": { GET: "owner" },
  "/api/settings/audit/export": { GET: "owner" },
  "/api/settings/audit/log": { GET: "owner" },
  "/api/settings/audit/packages": { GET: "owner" },
  "/api/settings/audit/packages/[id]/file": { GET: "owner" },
  "/api/settings/procedure-doc/preview": { GET: "owner" },
  "/api/settings/procedure-doc/[version]": { GET: "owner" },
  "/api/settings/branding": { GET: "read", PUT: "work" },
  "/api/settings/branding/preview": { GET: "read" },
  "/api/settings/branding/upload": { POST: "work", DELETE: "work" },
  "/api/settings/documents": { GET: "read", PUT: "work" },
  "/api/settings/layout-design/preview": { POST: "work" },
  "/api/settings/number-ranges": { GET: "read" },
  "/api/settings/number-ranges/[docType]": { PUT: "work" },
  "/api/settings/print": { GET: "read", PUT: "work" },
  "/api/webhooks": { GET: "owner", POST: "owner" },
  "/api/webhooks/[id]": { GET: "owner", PATCH: "owner" },
  "/api/webhooks/[id]/deliveries/[deliveryId]/replay": { POST: "owner" },
  "/api/webhooks/[id]/test": { POST: "owner" },
  "/einstellungen/plugins/[id]/erweiterung": { GET: "owner" },
};

interface Compiled {
  pattern: string;
  segments: string[];
  methods: Partial<Record<string, Access>>;
  page: boolean;
}

const split = (path: string): string[] => path.split("/").filter(Boolean);

const COMPILED: readonly Compiled[] = [
  ...Object.entries(PAGE_ACCESS).map(([path, access]) => ({ pattern: path, segments: split(path), methods: { GET: access }, page: true })),
  ...Object.entries(ROUTE_ACCESS).map(([path, methods]) => ({ pattern: path, segments: split(path), methods, page: false })),
];

/** Wie Next.js: jedes Segment einmal dekodieren, damit `/rechnungen/%6Eeu` als `/rechnungen/neu` zaehlt. */
function requestSegments(pathname: string): string[] {
  return split(pathname).map((s) => {
    try {
      return decodeURIComponent(s);
    } catch {
      return s;
    }
  });
}

const isParam = (s: string): boolean => s.startsWith("[");

/** Passt das Muster? Ergebnis ist die Rangfolge von Next.js je Segment (fest vor Platzhalter), sonst null. */
function match(pattern: readonly string[], path: readonly string[]): string | null {
  let rank = "";
  for (let i = 0; i < pattern.length; i++) {
    const p = pattern[i]!;
    if (p.startsWith("[...")) return path.length > i ? `${rank}2` : null;
    if (i >= path.length) return null;
    if (isParam(p)) rank += "1";
    else if (p === path[i]) rank += "0";
    else return null;
  }
  return pattern.length === path.length ? rank : null;
}

function find(pathname: string): Compiled | null {
  const path = requestSegments(pathname);
  let best: { rank: string; entry: Compiled } | null = null;
  for (const entry of COMPILED) {
    const rank = match(entry.segments, path);
    if (rank !== null && (!best || rank < best.rank)) best = { rank, entry };
  }
  return best?.entry ?? null;
}

/** Stufe fuer Methode und Pfad (ohne Query); unbekannter Pfad oder unbekannte Methode = nur Inhaber. */
export function routeAccess(method: string, pathname: string): Access {
  const verb = method.toUpperCase();
  return find(pathname)?.methods[verb === "HEAD" || verb === "OPTIONS" ? "GET" : verb] ?? "owner";
}

/** Stufe und Bereich fuer Methode und Pfad; ohne Bereich = nur Inhaber. */
export function routeNeed(method: string, pathname: string): Need {
  const access = routeAccess(method, pathname);
  if (access === "public" || access === "self") return { access, scope: [] };
  const scope = routeScope(method.toUpperCase(), requestSegments(pathname));
  const auditor = auditorLimit(method, pathname) !== null;
  return access === "owner" || scope === null ? { ...OWNER_ONLY, auditor } : { access, scope, auditor };
}

/** Lesewege, die der Pruefzugang oeffnen darf, mit ihrer Zeitgrenze; `null` = gesperrt. */
export function auditorLimit(method: string, pathname: string): AuditorLimit | null {
  if (!["GET", "HEAD"].includes(method.toUpperCase())) return null;
  const pattern = find(pathname)?.pattern;
  return pattern !== undefined && Object.hasOwn(AUDITOR_PATHS, pattern) ? AUDITOR_PATHS[pattern]! : null;
}

/** Ist der Pfad eine Seite? (Routen ignorieren die Kopfzeile einer Server-Aktion und laufen trotzdem.) */
export function isPage(pathname: string): boolean {
  return find(pathname)?.page ?? false;
}

/**
 * Darf das Konto diese Seite oder diesen Download oeffnen? Fuer Menues, Knoepfe und Links; `href` darf Query und Anker haben.
 * Die Durchsetzung passiert unabhaengig davon im Proxy.
 */
export function canAccess(who: Role | Grant, href: string): boolean {
  return allows(who, routeNeed("GET", href.split(/[?#]/)[0] ?? "/"));
}

/** Bereich einer Seite fuer die Oberflaeche ("darf hier etwas geaendert werden?"); null bei Seiten ohne Bereich. */
export function pageScope(pathname: string): Scope | null {
  return routeNeed("GET", pathname).access === "self" ? null : routeScope("GET", requestSegments(pathname));
}

/** Einstieg in die Einstellungen: Stammdaten, sonst das eigene Konto. */
export function settingsHome(who: Role | Grant): string {
  return canAccess(who, "/einstellungen") ? "/einstellungen" : "/einstellungen/konto";
}
