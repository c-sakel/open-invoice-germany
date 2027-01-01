/**
 * Arbeitsbereich je Adresse unter /api/v1, fuer API-Schluessel mit eingeschraenkten Bereichen. Gegenstueck zu access-areas.ts
 * (Oberflaeche), dieselben acht Bereiche. Geprueft wird an einer Stelle: `withApi` (src/api/auth.ts), fuer den KI-Assistenten
 * ueber `toolScope` (src/mcp/http/catalog.ts). Es zaehlt der laengste passende Pfadanfang.
 *
 * Ein Schluessel ohne Einschraenkung (`rights === null`) darf wie bisher alles, was seine Berechtigungen hergeben. Ein
 * eingeschraenkter Schluessel kommt an nichts, was hier fehlt; api-areas.test.ts schlaegt fehl, wenn eine neue Adresse keinen
 * Eintrag hat.
 */
import { AREAS, AREA_LABELS, ANY_AREA, hasScope, type Area, type AreaRights, type Scope } from "@/lib/auth/areas";

/** Daten aus mehreren Bereichen auf einmal (Protokolle, gemeinsame Listen): nur wer alle Bereiche hat. */
const EVERYTHING: Scope = AREAS;

const V1_SCOPE: Readonly<Record<string, Scope>> = {
  "ping": ANY_AREA,
  "System": ANY_AREA,

  "Invoice": ["RECHNUNGEN"],
  "Quote": ["RECHNUNGEN"],
  "OrderConfirmation": ["RECHNUNGEN"],
  "DeliveryNote": ["RECHNUNGEN"],
  "Dunning": ["RECHNUNGEN"],
  "Recurring": ["RECHNUNGEN"],
  "Income": ["RECHNUNGEN"],
  "Shop": ["RECHNUNGEN"],
  "ShopOrder": ["RECHNUNGEN"],
  "DocumentTemplate": ["RECHNUNGEN"],
  "EmailLog": ["RECHNUNGEN"],
  "PostalJob": ["RECHNUNGEN"],
  "PostalPrice": ["RECHNUNGEN"],
  "PostalQuote": ["RECHNUNGEN"],
  "TextTemplate": [["RECHNUNGEN", "EINSTELLUNGEN"]],
  "Payment": ["RECHNUNGEN", "BANK"],

  "IncomingInvoice": ["BELEGE"],
  "InboundMail": ["BELEGE"],
  "Accounting/MissingReceipt": ["BELEGE"],
  "Accounting/OwnReceipt": ["BELEGE"],

  "BankTransaction": ["BANK"],
  "BankStatement": ["BANK"],
  "BankFetchRun": ["BANK"],
  "Accounting/CashBook": ["BANK"],
  "Accounting/BankRule": ["BANK"],
  "Accounting/BankRuleHit": ["BANK"],
  "Accounting/MoneyAccount": ["BANK"],
  "Accounting/Withdrawal": ["BANK"],

  "Contact": ["KUNDEN"],
  "ContactAddress": ["KUNDEN"],
  "ContactPerson": ["KUNDEN"],
  "Product": ["KUNDEN"],
  // Der Link ins Kundenportal zeigt alle Rechnungen des Kunden.
  "Contact/[id]/portal-link": ["KUNDEN", "RECHNUNGEN"],
  "Contact/[id]/portal-events": ["KUNDEN", "RECHNUNGEN"],

  "Project": ["PROJEKTE"],
  "TimeEntry": ["PROJEKTE"],
  // Legt einen Rechnungsentwurf an.
  "TimeEntry/bill": ["PROJEKTE", "RECHNUNGEN"],

  "Accounting": ["STEUERN"],
  "DatevExport": ["STEUERN"],
  "CostCenter": [["STEUERN", "BELEGE", "RECHNUNGEN"]],

  "Report": ["AUSWERTUNGEN"],
  "Report/oss": ["STEUERN"],
  "Report/ossReturn": ["STEUERN"],
  "Report/smallBusiness": [["AUSWERTUNGEN", "STEUERN"]],

  "Settings": ["EINSTELLUNGEN"],
  "Layout": ["EINSTELLUNGEN"],
  "EmailTemplate": ["EINSTELLUNGEN"],
  "PaymentMethod": ["EINSTELLUNGEN"],
  "PaymentRule": ["EINSTELLUNGEN", "BANK"],
  "PaymentRuleRun": ["EINSTELLUNGEN", "BANK"],
  "BaseInterestRate": ["EINSTELLUNGEN"],
  "ExtractionSettings": ["EINSTELLUNGEN"],
  "ExchangeRate": [["RECHNUNGEN", "BELEGE", "BANK", "STEUERN"]],

  // Anhaenge, Tags und Aufgaben haengen an Belegen aus mehreren Bereichen.
  "Attachment": ["RECHNUNGEN", "BELEGE", "KUNDEN"],
  "Tag": EVERYTHING,
  "Task": EVERYTHING,
  "ApiKey": EVERYTHING,
  "ApiRequestLog": EVERYTHING,
  "AuditChain": EVERYTHING,
  "ChangeLog": EVERYTHING,
  "AuditControl": EVERYTHING,
  "AuditExport": EVERYTHING,
  "ProcedureDocumentation": EVERYTHING,
  "Webhook": EVERYTHING,
};

/** `/api/v1/Contact/abc/portal-link/send` trifft `Contact/[id]/portal-link`, weil Platzhalter jeden Wert annehmen. */
function matches(prefix: string[], path: string[]): boolean {
  return prefix.length <= path.length && prefix.every((p, i) => p === path[i] || (p.startsWith("[") && path[i] !== undefined));
}

const ENTRIES = Object.entries(V1_SCOPE)
  .map(([key, scope]) => ({ parts: key.split("/"), scope }))
  .sort((a, b) => b.parts.length - a.parts.length);

/** Bereich einer Adresse (`/api/v1/...`, mit echten Kennungen oder `[id]`); `null` = nicht eingetragen. */
export function apiScopeOf(pathname: string): Scope | null {
  const path = pathname.replace(/^\/api\/v1\/?/, "").split("/").filter(Boolean);
  return ENTRIES.find((e) => matches(e.parts, path))?.scope ?? null;
}

export function mayUseApiPath(rights: AreaRights | null, pathname: string, need: "READ" | "WRITE"): boolean {
  if (rights === null) return true;
  const scope = apiScopeOf(pathname);
  return scope !== null && hasScope(rights, scope, need);
}

/** "Belege" bzw. "Bank & Zahlungen und Einstellungen" fuer die Fehlermeldung. */
export function scopeLabel(scope: Scope): string {
  return scope.map((s) => (typeof s === "string" ? AREA_LABELS[s as Area] : s.map((a) => AREA_LABELS[a]).join(" oder "))).join(" und ");
}
