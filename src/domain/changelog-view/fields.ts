/** Feldnamen und Werte des Änderungsprotokolls in Alltagsdeutsch. Reine Funktionen ohne Datenbank. */
import { AREA_LABELS, LEVEL_LABELS, type Area, type Level } from "@/lib/auth/areas";
import { ROLE_LABELS, type Role } from "@/lib/auth/roles";
import { berlinParts } from "@/lib/berlin-time";
import { fieldLabel } from "@/lib/forms/field-labels";
import { formatCents, formatQuantity } from "@/lib/money";
import { STATUS_LABEL } from "@/lib/status-label";
import { taxSchemeLabel } from "@/lib/tax-scheme-label";
import { isKnownUnitCode, unitLabel } from "@/lib/units";

/** Namen, die in Formularen nicht vorkommen oder dort anders heißen. */
const LABELS: Readonly<Record<string, string>> = {
  accessExpiresAt: "Zugang bis",
  auditFromYear: "Prüfung ab Jahr",
  auditToYear: "Prüfung bis Jahr",
  accountNumber: "Kontonummer",
  actionsJson: "Was die Regel tut",
  activity: "Tätigkeit",
  addressLine1: "Straße & Nr.",
  allowedIpsJson: "Erlaubte Internetadressen",
  allowedMethodsJson: "Erlaubte Zahlungsarten",
  allowedSenderDomainsJson: "Erlaubte Absender",
  amountsCents: "Beträge",
  apiKeyEnc: "Zugangsschlüssel",
  access: "Zugriff",
  archived: "Archiviert",
  archivedAt: "Archiviert am",
  autoBook: "Automatisch buchen",
  autoBookMaxCents: "Automatisch buchen bis",
  autoCreate: "Mahnungen automatisch erstellen",
  autoEnabled: "Automatischer Abruf",
  autoHour: "Uhrzeit des Abrufs",
  bankAccount: "Bankkonto",
  bankCode: "Bankleitzahl",
  baseInterestRateBp: "Basiszinssatz",
  baseRateValidFrom: "Basiszinssatz gültig ab",
  billable: "Abrechenbar",
  billing: "Abrechnung",
  blockedAt: "Gesperrt am",
  bookingDate: "Buchungstag",
  bookkeepingStart: "Beginn der Buchhaltung",
  buKey: "Steuerschlüssel",
  buyerCountry: "Land des Käufers",
  buyerVatId: "USt-IdNr. des Käufers",
  buyerName: "Name des Käufers",
  cashAccount: "Kassenkonto",
  categoryKey: "Kategorie",
  channel: "Weg",
  currentValue: "Stand des Zählers",
  ibanConfirmed: "IBAN bestätigt",
  number: "Nummer",
  supplierName: "Lieferant",
  supplierVatId: "USt-IdNr. des Lieferanten",
  supplierContactId: "Lieferant",
  taxes: "Steuer",
  status: "Status",
  source: "Herkunft",
  chart: "Kontenrahmen",
  chartOfAccounts: "Kontenrahmen",
  clientId: "Kennung des Assistenten",
  clientName: "Name des Assistenten",
  collectiveDebtorAccount: "Sammelkonto",
  commit: "Programmstand",
  configJson: "Einstellungen",
  confirmedAt: "Bestätigt am",
  confirmedHash: "Prüfwert der Bestätigung",
  confirmedNote: "Notiz zur Bestätigung",
  connectedAt: "Verbunden am",
  connectionId: "Bankzugang",
  continuesAfter: "Reise geht danach weiter",
  continuesBefore: "Reise begann früher",
  correctsId: "Korrigierter Beleg",
  countedCents: "Gezählt",
  counterpartyIban: "IBAN der Gegenseite",
  createdBy: "Erfasst von",
  creditInvoiceId: "Gutschrift",
  creditNote: "Gutschrift",
  creditorAccount: "Kreditorenkonto",
  currenciesJson: "Währungen",
  customFieldsJson: "Eigene Felder",
  datevAccount: "DATEV-Konto",
  datevCreditorAccount: "DATEV-Lieferantenkonto",
  day: "Tag",
  debtorMode: "Kundenkonten",
  debtorRangeStart: "Erstes Kundenkonto",
  decision: "Entscheidung",
  deductStock: "Lagerbestand abbuchen",
  delayMinutes: "Wartezeit (Minuten)",
  depreciationCents: "Abschreibung",
  dictationCode: "Diktatkürzel",
  differenceCents: "Differenz",
  direction: "Richtung",
  discardReason: "Grund",
  docNumber: "Belegnummer",
  doneAt: "Erledigt am",
  doneBy: "Erledigt von",
  duplicateOfIncomingId: "Doppelt zu Beleg",
  endDay: "Letzter Tag",
  endTime: "Ende",
  error: "Fehler",
  events: "Ereignisse",
  executionDay: "Ausführung am",
  expiresAt: "Gültig bis",
  exportDebtors: "Kunden mitgeben",
  exportPayments: "Zahlungen mitgeben",
  exportPaymentsSince: "Zahlungen ab",
  externalId: "Fremde Kennung",
  fetchSince: "Abruf ab",
  fileName: "Datei",
  filename: "Datei",
  firstFetchDays: "Erster Abruf (Tage zurück)",
  fiscalYear: "Geschäftsjahr",
  fiscalYearStartMonth: "Beginn des Geschäftsjahrs (Monat)",
  folder: "Ordner",
  endpoint: "Adresse",
  region: "Region",
  bucket: "Bucket",
  lockMode: "Löschschutz",
  format: "Format",
  fromDocument: "Aus Beleg",
  fromPlace: "Von",
  fullDayCents: "Pauschale ganzer Tag",
  goodsKind: "Art der Waren",
  gracePeriodDays: "Kulanztage",
  grossTotalCents: "Brutto",
  importFrom: "Übernahme ab",
  incomeGrouping: "Zusammenfassen",
  incomeId: "Einnahme",
  incomingInvoiceId: "Beleg",
  interestCents: "Zinsen",
  invoiceAction: "Umgang mit Bestellungen",
  invoiceId: "Rechnung",
  invoiceTagId: "Tag",
  irreversible: "Darf Endgültiges auslösen",
  isArchived: "Archiviert",
  key: "Kennzeichen",
  kind: "Art",
  km: "Kilometer",
  kuExternalRevenueJson: "Umsatz außerhalb des Programms",
  lineCount: "Anzahl Positionen",
  lockBatch: "Stapel festschreiben",
  logBodies: "Inhalte mitschreiben",
  logRequests: "Anfragen mitschreiben",
  maxRows: "Höchstzahl Einträge",
  mcpEnabled: "KI-Zugang",
  mealsJson: "Mahlzeiten",
  method: "Methode",
  migrations: "Neue Datenbankschritte",
  mime: "Dateityp",
  minutes: "Dauer",
  mode: "Betriebsart",
  month: "Monat",
  nextDue: "Nächste Fälligkeit",
  nextRunDate: "Nächste Rechnung am",
  orderId: "Bestellung",
  orderedAt: "Bestellt am",
  order: "Reihenfolge",
  origin: "Herkunft",
  originalFileName: "Datei",
  ossDefaultKind: "Art der Umsätze (OSS)",
  ossKind: "Art des Umsatzes (OSS)",
  ossSince: "OSS seit",
  paidAmountCents: "Insgesamt bezahlt",
  paidOn: "Bezahlt am",
  partialDayCents: "Pauschale An- und Abreisetag",
  passwordEnc: "Passwort",
  passwordHash: "Passwort",
  pattern: "Aufbau der Nummer",
  pausedUntil: "Pausiert bis",
  paymentCents: "Zahlung",
  periodEnd: "Zeitraum bis",
  periodKey: "Zeitraum",
  periodStart: "Zeitraum von",
  permanentExtension: "Dauerfristverlängerung",
  pinEnc: "PIN",
  pinMode: "Umgang mit der PIN",
  pluginId: "Erweiterung",
  prefix: "Anfang der Nummer",
  productId: "Kennung des Programms",
  productName: "Kontoart",
  provider: "Anbieter",
  purpose: "Anlass",
  quarter: "Quartal",
  rateCents: "Stundensatz",
  rateMicros: "Kurs",
  reasonCode: "Grund",
  receiptExpected: "Beleg erwartet",
  receiptId: "Beleg",
  recordPayments: "Zahlungen übernehmen",
  recurringInvoiceId: "Abo",
  recurringLineId: "Position des Abos",
  refundedAt: "Erstattet am",
  remindOn: "Erinnerung am",
  replacesId: "Ersetzt Schlüssel",
  retentionDays: "Aufbewahrung (Tage)",
  reversedBy: "Storniert durch",
  revokedAt: "Zurückgezogen am",
  rights: "Rechte",
  rightsJson: "Rechte",
  roundTrip: "Hin und zurück",
  schema: "Datenbankstand",
  scopesJson: "Umfang",
  secret: "Geheimer Schlüssel",
  secretEnc: "Zugangsdaten",
  secretsEnc: "Zugangsdaten",
  selected: "Wird abgerufen",
  sendMail: "Rechnung verschicken",
  seq: "Laufende Nummer",
  nextSeq: "Nächste Nummer",
  seqPadding: "Stellen der Nummer",
  setupDoneAt: "Eingerichtet am",
  sha256: "Prüfwert der Datei",
  showInMail: "Zahllink in E-Mails",
  showInPortal: "Zahllink im Kundenportal",
  showOnPdf: "Zahllink auf der Rechnung",
  size: "Größe (Bytes)",
  sizeBytes: "Größe (Bytes)",
  skipReason: "Grund",
  skontoCents: "Skonto",
  sourcesJson: "Zahlungswege",
  specialPrepaymentCents: "Sondervorauszahlung",
  stage: "Mahnstufe",
  startTime: "Beginn",
  subAccount: "Unterkonto",
  submittedAt: "Gemeldet am",
  submittedBy: "Gemeldet von",
  syncProducts: "Artikel abgleichen",
  taxCode: "Steuerschlüssel",
  taxRateBp: "Steuersatz",
  taxRatesJson: "Steuersätze",
  taxation: "Besteuerung",
  toPlace: "Nach",
  tokenEnc: "Zugangsdaten",
  totalCents: "Summe",
  totpEnabledAt: "Anmeldung mit Code seit",
  totpRequired: "Anmeldung mit Code Pflicht",
  trigger: "Auslöser",
  usageDate: "Tag",
  useGeneralReversal: "Stornos als Generalumkehr",
  userId: "Benutzer",
  valuesJson: "Gemeldete Werte",
  valuesSha256: "Prüfwert der Meldung",
  vatIdValidatedAt: "USt-IdNr. geprüft am",
  vatPeriod: "Voranmeldung",
  vehicle: "Fahrzeug",
  version: "Programmversion",
  voidReason: "Grund",
  voidedAt: "Zurückgenommen am",
  voidedBy: "Zurückgenommen von",
  webhookPathId: "Empfangsadresse",
  webhookSecretEnc: "Geheimer Schlüssel",
  year: "Jahr",
  yearlyReset: "Jedes Jahr neu beginnen",
};

/** Name eines Feldes; `null`, wenn es keinen gibt (dann steht es nur in der technischen Ansicht). */
export const changeFieldLabel = (field: string): string | null => LABELS[field] ?? fieldLabel([field]);

const DOC_TYPES: Readonly<Record<string, string>> = {
  INVOICE: "Rechnung", CREDIT_NOTE: "Gutschrift", QUOTE: "Angebot", ANGEBOT: "Angebot", ORDER_CONFIRMATION: "Auftragsbestätigung", AUFTRAGSBESTAETIGUNG: "Auftragsbestätigung", PROFORMA: "Proforma-Rechnung",
  DELIVERY_NOTE: "Lieferschein", DUNNING: "Mahnung", CUSTOMER: "Kunde", RECURRING: "Abo", INCOMING_INVOICE: "Beleg", RECEIPT: "Quittung", OTHER: "Sonstiges",
};
export const docTypeText = (v: string): string => DOC_TYPES[v] ?? v;

/** Zustände außerhalb der Ausgangsbelege. */
const STATES: Readonly<Record<string, string>> = {
  MATCHED: "Zugeordnet", PARTIAL: "Teilweise zugeordnet", IGNORED: "Ignoriert", RETURN: "Rückbuchung", RETURN_DONE: "Rückbuchung gebucht",
  NEW: "Neu", IN_REVIEW: "In Prüfung", REVIEW: "In Prüfung", APPROVED: "Freigegeben", INBOX: "Zu prüfen", DUPLICATE: "Doppelt", SKIPPED: "Übersprungen",
  CONFIRMED: "Bestätigt", SETUP: "Wird eingerichtet", REMOVED: "Getrennt", DONE: "Erledigt", FAILED: "Fehlgeschlagen", PENDING: "Wartet", PREPARED: "Vorbereitet", REVERTED: "Zurückgenommen", REPLACED: "Ersetzt oder getrennt",
};

/** Feste Werte je Feld. Was hier fehlt, erscheint unverändert. */
const VALUES: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  type: { BUSINESS: "Firma", CONSUMER: "Privatperson", BILLING: "Rechnungsadresse", SHIPPING: "Lieferadresse", OTHER: "Weitere Anschrift", INVOICE: "Rechnung", CREDIT_NOTE: "Gutschrift", CORRECTION: "Korrektur" },
  kind: {
    INVOICE: "Rechnung", CREDIT_NOTE: "Gutschrift", MARKETPLACE: "Marktplatz", REFUND: "Erstattung", INTEREST: "Zinsen", GRANT: "Zuschuss", OTHER: "Sonstiges", OFFER: "Angebot", ORDER_CONFIRMATION: "Auftragsbestätigung", PROFORMA: "Proforma-Rechnung",
    ANGEBOT: "Angebot", AUFTRAGSBESTAETIGUNG: "Auftragsbestätigung", EINVOICE: "E-Rechnung", HYBRID: "E-Rechnung mit PDF", DRIVE: "Fahrt", TRIP: "Reise", REVENUE: "Erlös", EXPENSE: "Ausgabe", PAYMENT: "Zahlung", BANK: "Bank", ASSET: "Vermögen", LIABILITY: "Schulden", EQUITY: "Eigenkapital", TAX: "Steuer", PRIVATE: "Privat", MONEY: "Geldkonto", IN: "Einnahme", OUT: "Ausgabe",
  },
  direction: { IN: "Eingang", OUT: "Ausgang", CRDT: "Eingang", DBIT: "Ausgang" },
  taxation: { IST: "Ist (nach Zahlung)", SOLL: "Soll (nach Rechnung)" },
  vatPeriod: { MONTH: "monatlich", QUARTER: "vierteljährlich", NONE: "keine" },
  zmPeriod: { MONTH: "monatlich", QUARTER: "vierteljährlich" },
  interval: { DAY: "täglich", WEEKLY: "wöchentlich", MONTHLY: "monatlich", QUARTERLY: "vierteljährlich", YEARLY: "jährlich" },
  billingTiming: { ADVANCE: "im Voraus", ARREARS: "im Nachhinein" },
  method: { TRANSFER: "Überweisung", CASH: "Bar", CARD: "Karte", SEPA: "Lastschrift", ONLINE: "Online", PAYPAL: "PayPal", OTHER: "Sonstiges", LINEAR: "gleichmäßig über die Jahre", GWG: "sofort (geringwertig)", POOL: "Sammelposten" },
  channel: { EMAIL: "E-Mail", POST: "Post", EMAIL_AND_POST: "E-Mail und Post", CUSTOMER: "wie beim Kunden", UPLOAD: "Hochgeladen", FORM: "Von Hand", API: "Schnittstelle", MCP: "KI-Assistent", MAILBOX: "Postfach", PLUGIN: "Erweiterung", SHOP: "Onlineshop", user: "Von Hand", api: "Schnittstelle", mcp: "KI-Assistent", rule: "Bankregel" },
  docType: DOC_TYPES,
  group: { INTANGIBLE: "Immateriell", VEHICLE: "Fahrzeug", OFFICE: "Büro", OTHER: "Sonstiges" },
  origin: {
    INVOICE: "Rechnung", PAYMENT: "Zahlung", INCOME: "Einnahme", INCOME_PAYMENT: "Zahlung einer Einnahme", TAX_TRANSFER: "Steuerumbuchung", IMPORT: "Import", INCOMING: "Beleg", INCOMING_PAYMENT: "Zahlung eines Belegs", BANK: "Bank", CASH: "Kasse",
    ASSET: "Anlage", MANUAL: "Von Hand", COMPUTED: "Berechnet", IMPORTED: "Übernommen", UPLOAD: "Hochgeladen", FINTS: "Kontoabruf",
  },
  source: { MANUAL: "Von Hand", LINE: "Aus einem Beleg", OPENING: "Anfangsbestand", ECB: "Europäische Zentralbank", ECB_DAILY: "Europäische Zentralbank", BMF_MONTHLY: "Bundesfinanzministerium" },
  fxRateSource: { MANUAL: "Von Hand", ECB_DAILY: "Europäische Zentralbank", BMF_MONTHLY: "Bundesfinanzministerium" },
  taxCategory: { S: "Steuerpflichtig", AE: "Steuer schuldet der Kunde", K: "Lieferung in die EU", G: "Ausfuhr", E: "Steuerfrei", Z: "Nullsatz", O: "Nicht steuerbar" },
  ossCategory: { NONE: "keine", GOODS_DISTANCE: "Warenversand", ELECTRONIC_SERVICE: "Elektronische Leistung" },
  onQuoteAccept: { NONE: "nichts", ORDER_CONFIRMATION: "Auftragsbestätigung erstellen", INVOICE: "Rechnung erstellen" },
  debtorMode: { PERSONAL: "je Kunde ein Konto", COLLECTIVE: "ein Sammelkonto" },
  invoiceAction: { DRAFT: "als Entwurf", FINAL: "sofort ausstellen" },
  incomeGrouping: { SINGLE: "einzeln", DAILY: "je Tag" },
  trigger: { PAID_FULL: "vollständig bezahlt", PAID_PARTIAL: "teilweise bezahlt" },
  lockMode: { COMPLIANCE: "streng", GOVERNANCE: "mit Ausnahme", NONE: "ohne" },
  language: { de: "Deutsch", en: "Englisch" },
  access: { READ: "Ansehen", WRITE: "Bearbeiten" },
  decision: { OSS: "Steuer des Käuferlands", DOMESTIC: "Deutsche Steuer", ACCEPTED: "Angenommen", REJECTED: "Abgelehnt", CONFIRMED: "Bestätigt", REVOKED: "Zurückgezogen" },
  ossKind: { GOODS: "Waren", SERVICE: "Leistungen" },
  ossDefaultKind: { GOODS: "Waren", SERVICE: "Leistungen" },
  goodsKind: { GOODS: "Waren", SERVICE: "Leistungen" },
  position: { HEAD: "Kopftext", FOOT: "Fußtext", TERMS_DELIVERY: "Lieferbedingungen", TERMS_PAYMENT: "Zahlungsbedingungen" },
  mode: { LIVE: "Echtbetrieb", TEST: "Testbetrieb", INVOICE: "Rechnungen", INCOME: "Einnahmen" },
};

const two = (n: number): string => String(n).padStart(2, "0");
const time = new Intl.DateTimeFormat("de-DE", { timeZone: "Europe/Berlin", hour: "2-digit", minute: "2-digit" });

export function dayTextDe(d: Date): string {
  const p = berlinParts(d);
  return `${two(p.day)}.${two(p.month)}.${p.year}`;
}
export const clockTextDe = (d: Date): string => `${time.format(d)} Uhr`;
export const dateTimeTextDe = (d: Date): string => `${dayTextDe(d)}, ${clockTextDe(d)}`;

const ISO_DAY = /^(\d{4})-(\d{2})-(\d{2})$/;
const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;

function textValue(field: string, v: string): string {
  const day = ISO_DAY.exec(v);
  if (day) return `${day[3]}.${day[2]}.${day[1]}`;
  if (ISO_TIME.test(v)) {
    const d = new Date(v);
    // Kalendertage liegen auf Mitternacht (UTC oder Berlin); dort wäre eine Uhrzeit irreführend.
    return /T00:00:00/.test(v) || time.format(d) === "00:00" ? dayTextDe(d) : dateTimeTextDe(d);
  }
  if (field === "taxScheme" || field === "defaultTaxScheme") return taxSchemeLabel(v);
  if (field === "role") return ROLE_LABELS[v as Role] ?? v;
  if (field === "unit") return isKnownUnitCode(v) ? unitLabel(v) : v;
  if (field === "status" || field === "state" || field === "previousStatus") return STATES[v] ?? STATUS_LABEL[v] ?? v;
  const fixed = VALUES[field];
  return fixed && Object.hasOwn(fixed, v) ? fixed[v]! : v;
}

/** Ein technisches Kürzel ohne Übersetzung, das nur in der technischen Ansicht etwas sagt. */
export const isBareCode = (field: string, v: unknown): boolean => typeof v === "string" && CODE_FIELDS.has(field) && textValue(field, v) === v;
const CODE_FIELDS: ReadonlySet<string> = new Set([...Object.keys(VALUES), "status", "state", "reasonCode", "format"]);

const number = (n: number, digits = 6): string => new Intl.NumberFormat("de-DE", { maximumFractionDigits: digits, useGrouping: false }).format(n);

function numberValue(field: string, n: number, currency: string): string {
  if (/MilliCents$/.test(field)) return `${number(n / 100_000, 5)} ${currency === "EUR" ? "€" : currency}`;
  if (/Cents$/.test(field)) return formatCents(n, currency);
  if (/Milli$/.test(field)) return formatQuantity(n);
  if (/Permille$/.test(field)) return `${number(n / 10)} %`;
  if (/Bp$/.test(field)) return `${number(n / 100)} %`;
  if (/Micros$/.test(field)) return number(n / 1_000_000);
  if (field === "taxRate") return `${number(n)} %`;
  if (field === "minutes") return n < 60 ? `${n} Min.` : `${Math.trunc(n / 60)} Std. ${n % 60 === 0 ? "" : `${n % 60} Min.`}`.trim();
  return number(n);
}

/** Kennungen anderer Einträge, für die es einen Namen geben kann: Feld und das Ziel dazu. */
export const REFERENCE_FIELDS: Readonly<Record<string, string>> = {
  customerId: "CUSTOMER",
  invoiceId: "INVOICE",
  creditInvoiceId: "INVOICE",
  projectId: "PROJECT",
  costCenterId: "COST_CENTER",
  userId: "USER",
  createdBy: "USER",
  doneBy: "USER",
  submittedBy: "USER",
  voidedBy: "USER",
  incomingInvoiceId: "INCOMING_INVOICE",
  receiptId: "INCOMING_INVOICE",
  recurringInvoiceId: "RECURRING",
  supplierContactId: "CUSTOMER",
  categoryKey: "BOOKING_CATEGORY",
};

/** Name zu einer Kennung, `undefined` ohne Treffer. */
export type NameOf = (entity: string, id: string) => string | undefined;

export interface ValueContext {
  nameOf: NameOf;
  /** Währung des Belegs, soweit der Eintrag sie nennt. */
  currency?: string;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

function rightsValue(v: Record<string, unknown>): string {
  const parts = Object.entries(v).filter(([, level]) => level !== "NONE").map(([area, level]) => `${AREA_LABELS[area as Area]}: ${LEVEL_LABELS[level as Level] ?? String(level)}`);
  return parts.length > 0 ? parts.join(", ") : "Keine Rechte";
}

/** Ein Wert als Text. Zeilenumbrüche trennen die Einträge einer Liste (z. B. Positionen). */
export function changeValue(field: string, v: unknown, ctx: ValueContext): string {
  if (v === null || v === undefined || v === "") return "leer";
  if (typeof v === "boolean") return v ? "Ja" : "Nein";
  if (typeof v === "number") return numberValue(field, v, ctx.currency ?? "EUR");
  if (typeof v === "string") {
    const ref = REFERENCE_FIELDS[field];
    return (ref && ctx.nameOf(ref, v)) || textValue(field, v);
  }
  if (Array.isArray(v)) {
    if (v.length === 0) return "keine";
    return v.some(isRecord) ? v.map((x, i) => `${i + 1}. ${changeValue(field, x, ctx)}`).join("\n") : v.map((x) => changeValue(field, x, ctx)).join(", ");
  }
  const rec = v as Record<string, unknown>;
  const keys = Object.keys(rec);
  if (keys.length > 0 && keys.every((k) => k in AREA_LABELS)) return rightsValue(rec);
  const inner = { ...ctx, currency: typeof rec.currency === "string" ? rec.currency : ctx.currency };
  const parts = Object.entries(rec)
    .filter(([k, x]) => k !== "position" && x !== null && x !== "" && !(Array.isArray(x) && x.length === 0))
    .map(([k, x]) => `${changeFieldLabel(k) ?? k}: ${changeValue(k, x, inner)}`);
  return parts.length > 0 ? parts.join(", ") : "leer";
}
