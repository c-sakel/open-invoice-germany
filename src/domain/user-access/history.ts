/**
 * "Wer hat was getan": Verlauf eines Kontos aus dem Aenderungsprotokoll (ChangeLog) und dem Aktivitaetsprotokoll (ActivityLog).
 * Nur was, wann und woran; Inhalte der Aenderung stehen hier nicht. Beide Protokolle halten vieles doppelt fest: eine Aktivitaet
 * entfaellt, wenn dasselbe Ziel kurz davor oder danach schon im Aenderungsprotokoll steht.
 */
import { dbInternal } from "@/lib/db";
import { ACTIVITY_TYPES } from "@/domain/activity/log";
import { viewedPath } from "@/domain/audit/auditor-log";
import { auditorViewLabels } from "@/domain/audit/auditor-view-label";

export interface UserEvent {
  id: string;
  at: string;
  /** Woran, z. B. "Rechnung"; null, wenn `did` schon alles sagt. */
  what: string | null;
  /** Nummer oder Name des Ziels, soweit es noch existiert. */
  target: string | null;
  /** z. B. "festgeschrieben" */
  did: string;
  href: string | null;
}

interface Target {
  label: string;
  path?: string;
}

const TARGETS: Readonly<Record<string, Target>> = {
  INVOICE: { label: "Rechnung", path: "/rechnungen/" },
  QUOTE: { label: "Angebot oder Auftrag", path: "/dokumente/" },
  DELIVERY_NOTE: { label: "Lieferschein", path: "/lieferscheine/" },
  CUSTOMER: { label: "Kunde", path: "/kunden/" },
  PRODUCT: { label: "Produkt", path: "/produkte/" },
  RECURRING: { label: "Abo", path: "/abos/" },
  INCOMING_INVOICE: { label: "Beleg", path: "/eingang/" },
  EXTERNAL_INCOME: { label: "Einnahme", path: "/einnahmen/" },
  RECURRING_EXPENSE: { label: "Regelmäßige Ausgabe", path: "/buchhaltung/regelmaessig/" },
  PAYMENT_ORDER: { label: "Überweisung", path: "/buchhaltung/ueberweisungen/" },
  CASH_BOOK: { label: "Kassenbuch", path: "/buchhaltung/kasse/" },
  FIXED_ASSET: { label: "Anlage", path: "/buchhaltung/anlagen/" },
  CASH_ENTRY: { label: "Kasseneintrag" },
  CASH_FORECAST: { label: "Geldvorschau" },
  PAYMENT: { label: "Zahlung" },
  DUNNING: { label: "Mahnung" },
  EMAIL: { label: "E-Mail" },
  POSTAL: { label: "Postversand" },
  ATTACHMENT: { label: "Anhang" },
  JOURNAL_ENTRY: { label: "Buchung" },
  POSTING_TASK: { label: "Buchungsaufgabe" },
  LEDGER_ACCOUNT: { label: "Buchungskonto" },
  ACCOUNTING_PERIOD: { label: "Buchungsmonat" },
  ACCOUNTING_SETTINGS: { label: "Buchhaltung" },
  FISCAL_YEAR: { label: "Geschäftsjahr" },
  EUER_YEAR: { label: "Gewinnermittlung" },
  TAX_REPORT: { label: "Steuermeldung" },
  DEPRECIATION_RUN: { label: "Abschreibung" },
  BANK_TRANSACTION: { label: "Bankumsatz" },
  BANK_RULE: { label: "Bankregel" },
  BANK_CONNECTION: { label: "Bankzugang" },
  COST_CENTER: { label: "Kostenstelle" },
  FINANCE_PLAN: { label: "Planung" },
  DATEV_EXPORT: { label: "DATEV-Export" },
  INCOMING_SUPPLIER_RULE: { label: "Lieferantenregel" },
  EXTRACTION_SETTINGS: { label: "Belege auslesen" },
  SETTINGS: { label: "Einstellungen" },
  ORGANIZATION: { label: "Firmendaten" },
  WEBHOOK_ENDPOINT: { label: "Webhook" },
  USER: { label: "Benutzer" },
  AUDIT_EXPORT: { label: "Daten für die Prüfung" },
  USER_INVITATION: { label: "Einladung" },
  API_KEY: { label: "API-Schlüssel" },
  TAG: { label: "Tag" },
  TEMPLATE: { label: "Belegvorlage" },
  INBOUND_MAIL: { label: "Postfach" },
  PLUGIN: { label: "Erweiterung" },
  MCP_CONNECTION: { label: "KI-Assistent" },
};

const ACTIONS: Readonly<Record<string, string>> = {
  CREATE: "angelegt",
  ADD: "hinzugefügt",
  SAVE: "gespeichert",
  UPDATE: "geändert",
  UPDATED: "geändert",
  UPDATE_ROLE: "Rolle geändert",
  UPDATE_ACCESS: "Zugang geändert",
  UPDATE_LOGIN: "Anmeldung geändert",
  UPDATE_RIGHTS: "Rechte geändert",
  AUDITOR_LOGIN: "angemeldet",
  BLOCK: "gesperrt",
  UNBLOCK: "freigegeben",
  FINALIZE: "festgeschrieben",
  CANCEL: "storniert",
  CANCELLED: "storniert",
  ARCHIVE: "archiviert",
  DELETE: "gelöscht",
  REMOVE: "entfernt",
  DELETE_PRE_FINALIZE: "Entwurf gelöscht",
  PAYMENT: "Zahlung erfasst",
  PAYMENT_REVERSED: "Zahlung zurückgenommen",
  PAYMENT_REVERSAL: "Zahlung zurückgenommen",
  SKONTO: "Skonto gebucht",
  BOOK: "gebucht",
  POST: "gebucht",
  REVERSE: "zurückgenommen",
  BOOKING_REVERSED: "Buchung zurückgenommen",
  STATUS: "Status geändert",
  REJECT: "abgelehnt",
  CONFIRM: "bestätigt",
  ASSIGN: "zugeordnet",
  LINK: "verknüpft",
  UNLINK: "Verknüpfung gelöst",
  IGNORE: "ignoriert",
  CLOSE: "abgeschlossen",
  REOPEN: "wieder geöffnet",
  HANDOVER: "übergeben",
  SUBMITTED: "abgegeben",
  EXPORT: "exportiert",
  RECEIVE: "hochgeladen",
  RENEW: "neuer Link",
  REVOKE: "zurückgezogen",
  ENABLE: "eingeschaltet",
  ENABLED: "eingeschaltet",
  DISABLE: "ausgeschaltet",
  DISABLED: "ausgeschaltet",
  DUNNING_CREATE: "Mahnung erstellt",
  DUNNING_SEND: "Mahnung verschickt",
  DUNNING_STATE: "Mahnstatus geändert",
  COST_CENTER: "Kostenstelle geändert",
  SHARE_LINK_CREATED: "Link zum Annehmen erstellt",
  SHARE_LINK_REVOKED: "Link zum Annehmen gesperrt",
  PARTIAL_INVOICE_CREATE: "Teilrechnung erstellt",
  DOWNPAYMENT_INVOICE_CREATE: "Abschlagsrechnung erstellt",
  FINAL_INVOICE_CREATE: "Schlussrechnung erstellt",
  COUNT: "Kassensturz",
};

/** So nah beieinander gelten beide Protokolle als dasselbe Ereignis. */
const SAME_MS = 3_000;

/** Die Beschriftungen stehen sonst allein ("Bearbeitet"); hinter dem Ziel klein, soweit es ein einzelnes Taetigkeitswort ist. */
const activityText = (type: string): string => {
  const label = (ACTIVITY_TYPES as Record<string, string>)[type] ?? "Aktivität";
  return /^[A-ZÄÖÜ][a-zäöüß]+(t|en)$/.test(label) ? label[0]!.toLowerCase() + label.slice(1) : label;
};

/** Nummer oder Name fuer die haeufigsten Ziele, je Art eine Abfrage. */
async function targetNames(orgId: string, refs: readonly { entity: string; id: string }[]): Promise<Map<string, string>> {
  const ids = (entity: string): string[] => [...new Set(refs.filter((r) => r.entity === entity).map((r) => r.id))];
  const names = new Map<string, string>();
  const put = (entity: string, rows: readonly { id: string; name: string | null }[]): void => rows.forEach((r) => r.name && names.set(`${entity}:${r.id}`, r.name));
  const where = (entity: string) => ({ orgId, id: { in: ids(entity) } });
  const numbered = async (entity: string, load: () => Promise<{ id: string; number: string | null }[]>) => {
    if (ids(entity).length > 0) put(entity, (await load()).map((r) => ({ id: r.id, name: r.number ?? "Entwurf" })));
  };
  const named = async (entity: string, load: () => Promise<{ id: string; name: string }[]>) => {
    if (ids(entity).length > 0) put(entity, await load());
  };
  await Promise.all([
    numbered("INVOICE", () => dbInternal.invoice.findMany({ where: where("INVOICE"), select: { id: true, number: true } })),
    numbered("QUOTE", () => dbInternal.quote.findMany({ where: where("QUOTE"), select: { id: true, number: true } })),
    numbered("DELIVERY_NOTE", () => dbInternal.deliveryNote.findMany({ where: where("DELIVERY_NOTE"), select: { id: true, number: true } })),
    named("CUSTOMER", () => dbInternal.customer.findMany({ where: where("CUSTOMER"), select: { id: true, name: true } })),
    named("PRODUCT", () => dbInternal.product.findMany({ where: where("PRODUCT"), select: { id: true, name: true } })),
  ]);
  return names;
}

export interface UserHistory {
  events: UserEvent[];
  /** Es gibt aeltere Eintraege (`before` = Zeitpunkt des letzten). */
  before: string | null;
}

export async function userHistory(orgId: string, userId: string, opts: { limit?: number; before?: Date | null } = {}): Promise<UserHistory> {
  const limit = opts.limit ?? 50;
  const at = opts.before ? { at: { lt: opts.before } } : {};
  // Abgewiesene Anmeldungen stehen mit Platzhalter-Akteur am Konto selbst.
  const [changes, activities] = await Promise.all([
    dbInternal.changeLog.findMany({ where: { orgId, actor: userId, ...at }, orderBy: [{ at: "desc" }, { id: "desc" }], take: limit + 1, select: { id: true, entity: true, entityId: true, action: true, at: true } }),
    dbInternal.activityLog.findMany({
      where: { orgId, OR: [{ actor: userId }, { entityType: "USER", entityId: userId }], ...at },
      orderBy: [{ at: "desc" }, { id: "desc" }],
      take: limit + 1,
      select: { id: true, entityType: true, entityId: true, type: true, at: true, dataJson: true },
    }),
  ]);
  const seen = new Map<string, number[]>();
  for (const c of changes) seen.set(c.entityId, [...(seen.get(c.entityId) ?? []), c.at.getTime()]);
  const fresh = activities.filter((a) => a.type === "AUDITOR_VIEW" || !(seen.get(a.entityId) ?? []).some((t) => Math.abs(t - a.at.getTime()) <= SAME_MS));
  const all = [
    ...changes.map((c) => ({ viewed: null, id: `c${c.id}`, at: c.at, entity: c.entity, entityId: c.entityId, what: TARGETS[c.entity]?.label ?? "Daten", did: ACTIONS[c.action] ?? "geändert" })),
    ...fresh.map((a) => ({ id: a.id, at: a.at, entity: a.entityType, entityId: a.entityId, what: a.entityType === "USER" ? null : (TARGETS[a.entityType]?.label ?? null), did: activityText(a.type), viewed: a.type === "AUDITOR_VIEW" ? viewedPath(a.dataJson) : null })),
  ].sort((a, b) => b.at.getTime() - a.at.getTime());
  const page = all.slice(0, limit);
  const names = await targetNames(orgId, page.map((e) => ({ entity: e.entity, id: e.entityId })));
  const views = page.filter((e) => e.viewed !== null);
  const viewLabels = new Map((await auditorViewLabels(orgId, views.map((e) => e.viewed!))).map((label, i) => [views[i]!.id, label]));
  return {
    events: page.map((e) => {
      const name = names.get(`${e.entity}:${e.entityId}`) ?? null;
      const path = TARGETS[e.entity]?.path;
      // Nur was es noch gibt, bekommt einen Link; bei Arten ohne Namen laesst sich das nicht sagen.
      return { id: e.id, at: e.at.toISOString(), what: e.what, did: viewLabels.has(e.id) ? `angesehen: ${viewLabels.get(e.id)}` : e.did, target: name, href: path && name ? path + e.entityId : null };
    }),
    before: all.length > limit ? page.at(-1)!.at.toISOString() : null,
  };
}
