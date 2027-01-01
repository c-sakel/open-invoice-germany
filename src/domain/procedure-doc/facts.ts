/**
 * Fakten fuer die Verfahrensdokumentation aus den echten Einstellungen. Rein lesend und je Firma begrenzt. Zugangsdaten werden
 * gar nicht erst geladen (enge `select`s); Bankkonten erscheinen nur mit verkuerzter IBAN, Postfach und Upload-Adresse nie.
 */
import pkg from "@/../package.json";
import { dbInternal, isPostgresUrl } from "@/lib/db";
import { archiveRoot } from "@/lib/archive/storage";
import { accessEnded } from "@/lib/auth/access-ended";
import { AREAS, AREA_LABELS, LEVEL_LABELS, parseRights } from "@/lib/auth/areas";
import { ROLE_LABELS, parseRole } from "@/lib/auth/roles";
import { berlinDateKey, berlinYear } from "@/lib/berlin-time";
import { maskIban } from "@/lib/iban";
import { formatCents } from "@/lib/money";
import { enabledPlugins } from "@/domain/plugin/settings";
import { PLUGINS } from "@/lib/plugin/registry";
import { taxSchemeLabel } from "@/lib/tax-scheme-label";
import type { ListFact, ProcedureFacts, SystemFact } from "@/lib/procedure-doc/types";
import { listNumberRanges } from "@/domain/numbering/ranges";
import { isSchedulerEnabled } from "@/domain/scheduler/enabled";
import { attachmentsDir, readBackupStatus } from "@/domain/system/storage-status";

const RANGE_LABEL: Record<string, string> = {
  CUSTOMER: "Kunden",
  PRODUCT: "Artikel",
  ANGEBOT: "Angebote",
  AUFTRAGSBESTAETIGUNG: "Auftragsbestätigungen",
  PROFORMA: "Proforma-Rechnungen",
  DELIVERY_NOTE: "Lieferscheine",
  INVOICE: "Rechnungen",
  CREDIT_NOTE: "Gutschriften und Stornorechnungen",
  DUNNING: "Mahnungen",
};
const VAT_PERIOD: Record<string, string> = { MONTH: "monatlich", QUARTER: "vierteljährlich", NONE: "keine Voranmeldung" };
const BANK_KIND: Record<string, string> = { FINTS: "Abruf bei der Bank (FinTS)", ONLINE: "Abruf über einen Kontodienst (PSD2)", PAYPAL: "Abruf bei PayPal" };
const SHOP_NAME: Record<string, string> = { WOOCOMMERCE: "WooCommerce", SHOPIFY: "Shopify", SHOPWARE: "Shopware", AMAZON: "Amazon" };
const PROVIDER_NAME: Record<string, string> = { MOLLIE: "Mollie", STRIPE: "Stripe" };
const PLUGIN_PURPOSE: Record<string, string> = { SOURCE: "Holt Rechnungen beim Anbieter ab", PUSH: "Übernimmt Rechnungen aus dem Kundenkonto im Browser", TARGET: "Leitet Belege weiter" };

const dayDe = (d: Date): string => berlinDateKey(d).split("-").reverse().join(".");
const list = (x: readonly string[]): string | null => (x.length > 0 ? [...new Set(x)].join(", ") : null);

/** "{PREFIX}{YYYY}-{SEQ}" -> "RE-JJJJ-laufende Nummer". */
const patternText = (pattern: string, prefix: string): string =>
  pattern.replace("{PREFIX}", prefix).replace("{YYYY}", "JJJJ").replace("{YY}", "JJ").replace("{MM}", "MM").replace("{DD}", "TT").replace(/\{SEQ(:\d+)?\}/, "laufende Nummer");

/** Rechnername einer Adresse, ohne Pfad und Zugangsdaten. */
function hostOf(url: string | null): string | null {
  try {
    return url ? new URL(url).hostname : null;
  } catch {
    return null;
  }
}

async function loadRows(orgId: string) {
  const db = dbInternal;
  const own = { where: { orgId } } as const;
  const any = { where: { orgId }, select: { id: true } } as const;
  const instance = await db.organization.findFirst({ orderBy: { createdAt: "asc" }, select: { id: true } });
  const [org, accounting, years, docs, users, rights, mail, post, mailbox, extraction, portal, datev, plugins, shops, payAccounts, bank, moneyAccounts, rules, bankRules, cashBooks, stages, dunning, api, keys, mcp, hooks, advisor, recurring, autoSend, chain] =
    await Promise.all([
      db.organization.findUniqueOrThrow({ where: { id: orgId }, select: { legalName: true, addressLine1: true, addressLine2: true, postalCode: true, city: true, country: true, ownerName: true, taxNumber: true, vatId: true, smallBusiness: true, defaultTaxScheme: true } }),
      db.accountingSettings.findUnique({ ...own, select: { enabled: true, chart: true, bookkeepingStart: true, vatPeriod: true, permanentExtension: true, creditorMode: true, zmPeriod: true, setupCompletedAt: true } }),
      db.fiscalYear.findMany({ ...own, orderBy: { year: "asc" }, select: { year: true, taxation: true, completeness: true } }),
      db.documentSettings.findUnique({ ...own, select: { ossSince: true, autoFinalizeOnSend: true, viesCheckEnabled: true, fxRateSource: true } }),
      db.user.findMany({ where: instance?.id === orgId ? { OR: [{ orgId }, { orgId: null }] } : { orgId }, orderBy: { createdAt: "asc" }, select: { id: true, email: true, role: true, totpEnabledAt: true, blockedAt: true, accessExpiresAt: true } }),
      db.userAccess.findMany({ ...own, select: { email: true, rightsJson: true } }),
      db.mailSettings.findUnique({ ...own, select: { id: true } }),
      db.postalSettings.findUnique({ ...own, select: { enabled: true, mode: true, autoDunningPost: true } }),
      db.inboundMailboxSettings.findUnique({ ...own, select: { enabled: true } }),
      db.extractionSettings.findUnique({ ...own, select: { enabled: true, autoExtract: true, endpointUrl: true, model: true } }),
      db.customerPortalSettings.findUnique({ ...own, select: { enabled: true } }),
      db.datevSettings.findUnique({ ...own, select: { chartOfAccounts: true, lockBatch: true, confirmedAt: true } }),
      enabledPlugins(orgId, db),
      db.shopConnection.findMany({ where: { orgId, status: { in: ["ACTIVE", "PAUSED"] } }, select: { provider: true, name: true, mode: true, invoiceAction: true, autoBook: true } }),
      db.paymentProviderAccount.findMany({ where: { orgId, enabled: true }, select: { provider: true, mode: true } }),
      db.bankConnection.findMany({ where: { orgId, state: { not: "ARCHIVED" } }, orderBy: { createdAt: "asc" }, select: { kind: true, label: true, autoEnabled: true, accounts: { where: { selected: true }, select: { iban: true } } } }),
      db.ledgerAccount.findMany({ where: { orgId, kind: "MONEY", archived: false, iban: { not: null } }, orderBy: { number: "asc" }, select: { iban: true, name: true } }),
      db.paymentRule.count({ where: { orgId, active: true, archivedAt: null } }),
      db.bankRule.count({ where: { orgId, active: true, archived: false, autoBook: true } }),
      db.cashBook.findMany({ where: { orgId, archived: false }, orderBy: { createdAt: "asc" }, select: { id: true, name: true, currency: true } }),
      db.dunningStage.findMany({ where: { orgId, enabled: true }, orderBy: { order: "asc" }, select: { id: true, name: true, daysAfterDue: true, feeCents: true, autoSend: true } }),
      db.dunningSettings.findUnique({ ...own, select: { autoCreate: true, autoSend: true } }),
      db.apiSettings.findUnique({ ...own, select: { mcpEnabled: true } }),
      db.apiKey.count({ where: { orgId, revokedAt: null, OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }] } }),
      db.mcpConnection.findMany({ where: { orgId, revokedAt: null }, select: { access: true } }),
      db.webhookEndpoint.count({ where: { orgId, active: true } }),
      db.advisorReportSettings.findUnique({ ...own, select: { autoEnabled: true } }),
      db.recurringInvoice.count({ where: { orgId, status: "ACTIVE" } }),
      db.recurringInvoice.count({ where: { orgId, status: "ACTIVE", autoFinalize: true } }),
      db.chainVerification.findFirst({ where: { orgId }, orderBy: { checkedAt: "desc" }, select: { checkedAt: true, valid: true } }),
    ]);
  const [travel, time, stock, costCenters, recurringExpenses, orders, fixedAssets, bankImports, secondArchive] = await Promise.all([
    db.travelEntry.findFirst(any),
    db.timeEntry.findFirst(any),
    db.stockMovement.findFirst(any),
    db.costCenter.findFirst(any),
    db.recurringExpense.findFirst(any),
    db.paymentOrder.findFirst(any),
    db.fixedAsset.findFirst(any),
    db.bankStatementImport.findFirst(any),
    db.externalArchive.findFirst({ where: { orgId, status: { not: "REPLACED" } }, orderBy: { createdAt: "desc" }, select: { endpoint: true, bucket: true, folder: true, lockMode: true } }),
  ]);
  return { org, accounting, years, docs, users, rights, mail, post, mailbox, extraction, portal, datev, plugins, shops, payAccounts, bank, moneyAccounts, rules, bankRules, cashBooks, stages, dunning, api, keys, mcp, hooks, advisor, recurring, autoSend, chain, travel, time, stock, costCenters, recurringExpenses, orders, fixedAssets, bankImports, secondArchive };
}

type Rows = Awaited<ReturnType<typeof loadRows>>;

function systemsOf(r: Rows): SystemFact[] {
  const s = (key: string, label: string, purpose: string, used: boolean, detail: string | null = null): SystemFact => ({ key, label, purpose, used, detail: used ? detail : null });
  const ai = r.extraction?.enabled === true;
  return [
    s("accounting", "Buchhaltung", "Bucht Rechnungen, Belege, Bank und Kasse in ein Journal", r.accounting?.enabled === true),
    s("mail", "E-Mail-Versand", "Verschickt Rechnungen, Angebote und Mahnungen über den eigenen Mailserver", r.mail !== null),
    s("post", "Postversand", "Übergibt Briefe an einen Druck- und Versanddienst (LetterXpress)", r.post?.enabled === true, r.post?.mode === "LIVE" ? null : "nur Probebetrieb"),
    s("mailbox", "Rechnungs-Postfach", "Holt Anhänge aus einem eigenen Postfach ab; übernommen werden sie erst nach Bestätigung", r.mailbox?.enabled === true),
    s("ai", "Belege mit KI auslesen", "Schickt Belege an einen KI-Dienst, der Betrag, Datum und Lieferant vorschlägt", ai, list([hostOf(r.extraction?.endpointUrl ?? null), r.extraction?.model ?? null].filter((x): x is string => x !== null))),
    s("bankFetch", "Kontoabruf", "Holt Kontoumsätze elektronisch ab", r.bank.length > 0, list(r.bank.map((b) => BANK_KIND[b.kind] ?? b.kind))),
    s("bankFile", "Kontoauszug als Datei", "Übernimmt Umsätze aus CAMT-, MT940- oder CSV-Dateien der Bank", r.bankImports !== null),
    s("payOnline", "Online-Zahlung", "Kunden bezahlen über einen Zahlungslink", r.payAccounts.length > 0, list(r.payAccounts.map((p) => `${PROVIDER_NAME[p.provider] ?? p.provider}${p.mode === "TEST" ? " (Testbetrieb)" : ""}`))),
    s("transfers", "Überweisungen aus dem Programm", "Erzeugt eine SEPA-Datei, die im Onlinebanking freigegeben wird", r.orders !== null),
    s("cash", "Kassenbuch", "Hält Einnahmen und Ausgaben in bar fest", r.cashBooks.length > 0, list(r.cashBooks.map((c) => c.name))),
    s("shops", "Onlineshops", "Übernimmt Bestellungen als Rechnung oder Einnahme", r.shops.length > 0, list(r.shops.map((x) => `${x.name} (${SHOP_NAME[x.provider] ?? x.provider}, als ${x.mode === "INCOME" ? "Einnahme" : "Rechnung"})`))),
    ...PLUGINS.map((p) => s(`plugin:${p.id}`, p.name, PLUGIN_PURPOSE[p.kind] ?? "Erweiterung", r.plugins.some((x) => x.pluginId === p.id))),
    s("portal", "Kundenportal", "Kunden sehen ihre Rechnungen über einen persönlichen Link", r.portal?.enabled === true),
    s("travel", "Fahrten und Reisen", "Berechnet Kilometer- und Verpflegungspauschalen", r.travel !== null),
    s("time", "Zeiterfassung", "Hält Stunden fest, die später abgerechnet werden", r.time !== null),
    s("stock", "Lager", "Zählt Bestände und bucht Abgänge aus Rechnungen", r.stock !== null),
    s("assets", "Anlagenverzeichnis", "Führt Geräte und Fahrzeuge mit Abschreibung", r.fixedAssets !== null),
    s("recurringExpense", "Regelmäßige Ausgaben", "Erinnert an Miete, Abos und Verträge", r.recurringExpenses !== null),
    s("costCenters", "Kostenstellen", "Teilt Einnahmen und Ausgaben nach Bereichen auf", r.costCenters !== null),
    s("datev", "DATEV-Datei", "Übergibt Buchungen und Belege an das Steuerbüro", r.datev?.confirmedAt != null, r.datev?.chartOfAccounts ?? null),
    s("api", "Programmierschnittstelle (API)", "Andere Programme lesen oder schreiben Daten mit einem Schlüssel", r.keys > 0),
    s("mcp", "KI-Assistent", "Ein KI-Assistent liest oder bearbeitet Daten im Auftrag des Inhabers", r.api?.mcpEnabled === true && r.mcp.length > 0, r.mcp.some((m) => m.access === "WRITE") ? "darf auch schreiben" : "darf nur lesen"),
    s("webhooks", "Webhooks", "Meldet Ereignisse an andere Programme", r.hooks > 0),
  ];
}

function automationsOf(r: Rows): SystemFact[] {
  const s = (key: string, label: string, purpose: string, used: boolean): SystemFact => ({ key, label, purpose, used, detail: null });
  const active = new Set(r.dunning?.autoSend ? r.stages.filter((x) => x.autoSend).map((x) => x.name) : []);
  return [
    s("recurring", "Wiederkehrende Rechnungen", "Rechnungen entstehen zum Stichtag von selbst", r.recurring > 0),
    s("recurringFinal", "Wiederkehrende Rechnungen sofort festschreiben", "Ohne vorherige Durchsicht festgeschrieben", r.autoSend > 0),
    s("dunningCreate", "Mahnungen anlegen", "Überfällige Rechnungen erhalten von selbst die nächste Mahnstufe", r.dunning?.autoCreate ?? true),
    s("dunningSend", "Mahnungen verschicken", "Ausgewählte Mahnstufen gehen ohne Zutun hinaus", active.size > 0),
    s("bankAuto", "Kontoumsätze abrufen", "Einmal am Tag ohne Anmeldung", r.bank.some((b) => b.autoEnabled)),
    s("bankRules", "Bankregeln mit automatischer Buchung", "Wiederkehrende Umsätze werden nach fester Regel gebucht", r.bankRules > 0),
    s("paymentRules", "Aktionen nach Zahlungseingang", "Zum Beispiel eine Zahlungsbestätigung verschicken", r.rules > 0),
    s("aiAuto", "Neue Belege sofort auslesen", "Die Werte bleiben Vorschläge, bis ein Mensch sie bestätigt", r.extraction?.enabled === true && r.extraction.autoExtract),
    s("shopFinal", "Shop-Rechnungen sofort festschreiben", "Bestellungen werden ohne Durchsicht zur Rechnung", r.shops.some((x) => x.mode === "INVOICE" && x.invoiceAction === "FINAL")),
    s("shopBook", "Shop-Einnahmen sofort buchen", "Bestellungen werden ohne Durchsicht gebucht", r.shops.some((x) => x.mode === "INCOME" && x.autoBook)),
    s("advisorMail", "Auswertungen an das Steuerbüro", "Einmal im Monat per E-Mail", r.advisor?.autoEnabled === true),
  ];
}

function usersOf(r: Rows, now: Date): ListFact[] {
  const rights = new Map(r.rights.map((x) => [x.email.toLowerCase(), x.rightsJson]));
  return r.users.map((u) => {
    const role = parseRole(u.role);
    const own = role === "INDIVIDUELL" ? parseRights(rights.get(u.email.toLowerCase())) : null;
    const areas = own ? AREAS.filter((a) => own[a] !== "NONE").map((a) => `${AREA_LABELS[a]}: ${LEVEL_LABELS[own[a]]}`) : [];
    const state = accessEnded(u, now) ? "gesperrt" : u.accessExpiresAt ? `befristet bis ${dayDe(new Date(u.accessExpiresAt.getTime() - 1))}` : null;
    return { id: u.id, label: u.email, value: [(role ? ROLE_LABELS[role] : "Ohne Rechte") + (areas.length > 0 ? ` (${areas.join(", ")})` : ""), u.totpEnabledAt ? "mit 2FA" : "ohne 2FA", state].filter(Boolean).join(", ") };
  });
}

function bankAccountsOf(r: Rows): ListFact[] {
  const out = new Map<string, ListFact>();
  for (const a of r.moneyAccounts) if (a.iban) out.set(a.iban, { id: maskIban(a.iban), label: `${a.name}, ${maskIban(a.iban)}`, value: "Umsätze als Datei oder von Hand" });
  for (const b of r.bank)
    for (const a of b.accounts) {
      // PayPal und manche Kontodienste liefern statt einer IBAN eine Kennung: nie ausschreiben.
      const no = /^[A-Z]{2}\d{2}/.test(a.iban) ? maskIban(a.iban) : "Konto beim Anbieter";
      out.set(a.iban, { id: `${b.kind}:${no}`, label: `${b.label}, ${no}`, value: (BANK_KIND[b.kind] ?? b.kind) + (b.autoEnabled ? ", täglich automatisch" : ", auf Knopfdruck") });
    }
  return [...out.values()];
}

const LOCK: Readonly<Record<string, string>> = { COMPLIANCE: "streng", GOVERNANCE: "mit Ausnahme", NONE: "ausgeschaltet" };
const secondArchiveText = (a: { endpoint: string; bucket: string; folder: string; lockMode: string } | null): string | null =>
  a && `${a.endpoint}, Bucket ${a.bucket}${a.folder === "" ? "" : `, Ordner ${a.folder}`}, Löschschutz ${LOCK[a.lockMode] ?? a.lockMode}`;

export async function collectFacts(orgId: string, now: Date = new Date()): Promise<ProcedureFacts> {
  const [r, ranges, backup] = await Promise.all([loadRows(orgId), listNumberRanges(orgId, berlinYear(now)), readBackupStatus()]);
  const { org, accounting: acc } = r;
  return {
    company: {
      name: org.legalName,
      address: [org.addressLine1, org.addressLine2, `${org.postalCode} ${org.city}`, org.country === "DE" ? null : org.country].filter(Boolean).join(", "),
      owner: org.ownerName,
      taxNumber: org.taxNumber,
      vatId: org.vatId,
      taxScheme: org.smallBusiness ? taxSchemeLabel("KLEINUNTERNEHMER") : taxSchemeLabel(org.defaultTaxScheme),
      smallBusiness: org.smallBusiness,
    },
    program: { version: pkg.version, commit: process.env.APP_COMMIT?.trim() || null },
    accounting: {
      setUp: acc?.setupCompletedAt != null,
      enabled: acc?.enabled ?? false,
      chart: acc?.chart ?? r.datev?.chartOfAccounts ?? null,
      start: acc?.bookkeepingStart ? dayDe(acc.bookkeepingStart) : null,
      creditorMode: acc?.creditorMode === "PERSONAL" ? "ein Konto je Lieferant" : "ein Sammelkonto für alle Lieferanten",
      vatPeriod: VAT_PERIOD[acc?.vatPeriod ?? "NONE"] ?? "keine Voranmeldung",
      permanentExtension: acc?.permanentExtension ?? false,
      zmPeriod: acc?.zmPeriod ? (VAT_PERIOD[acc.zmPeriod] ?? null) : null,
      oss: r.docs?.ossSince ? dayDe(r.docs.ossSince) : null,
      years: r.years.map((y) => ({ year: y.year, taxation: y.taxation === "IST" ? "Ist-Versteuerung (nach Zahlung)" : "Soll-Versteuerung (nach Rechnung)", complete: y.completeness === "COMPLETE" })),
    },
    systems: systemsOf(r),
    automations: automationsOf(r),
    users: usersOf(r, now),
    bankAccounts: bankAccountsOf(r),
    cashBooks: r.cashBooks.map((c) => ({ id: c.id, label: c.name, value: c.currency })),
    numberRanges: ranges.map((n) => ({ id: n.docType, label: RANGE_LABEL[n.docType] ?? n.docType, value: `${patternText(n.pattern, n.prefix)}${n.yearlyReset ? ", jedes Jahr neu ab 1" : ", fortlaufend über alle Jahre"}`, example: n.nextNumberPreview })),
    dunningStages: r.stages.map((x) => ({ id: x.id, label: x.name, value: `${x.daysAfterDue} Tage nach Fälligkeit, ${x.feeCents > 0 ? `Gebühr ${formatCents(x.feeCents)}` : "ohne Gebühr"}` })),
    storage: { database: isPostgresUrl(process.env.DATABASE_URL) ? "PostgreSQL" : "SQLite", archiveDir: archiveRoot(), attachmentsDir: attachmentsDir(), secondArchive: secondArchiveText(r.secondArchive) },
    backup: { monitored: Boolean(process.env.BACKUP_STATUS_FILE), lastOkAt: backup?.lastOkAt ?? null },
    chain: r.chain ? { checkedAt: r.chain.checkedAt.toISOString(), valid: r.chain.valid } : null,
    schedulerOn: isSchedulerEnabled(),
  };
}
