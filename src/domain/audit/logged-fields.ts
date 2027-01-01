/**
 * Welche Felder einer Tabelle ins Änderungsprotokoll gehören. Jedes Feld steht in genau einer Liste (test/unit/audit-tables.test.ts
 * vergleicht mit dem Datenbankschema):
 *  - `value`:   alter und neuer Wert stehen im Protokoll.
 *  - `changed`: nur die Tatsache der Änderung. Dafür sind Geheimnisse und persönliche Angaben ohne steuerliche Bedeutung.
 *  - `skip`:    Technik ohne Aussage (Kennungen, Zeitstempel, Stand eines Abrufs).
 * Ein Feld, das in keiner Liste steht, wird wie `changed` behandelt: im Zweifel nie ein Inhalt.
 */
import type { Prisma } from "@/generated/prisma/client";

export type AuditRow = Record<string, unknown>;

export interface AuditTable {
  model: Uncapitalize<Prisma.ModelName>;
  /** `ChangeLog.entity`; die Anzeige kennt sie aus src/domain/changelog-view/labels.ts. */
  entity: string;
  /** Lesbarer Name zum Zeitpunkt der Änderung, damit der Eintrag nach einer Löschung verständlich bleibt. */
  name: (row: AuditRow) => string | null;
  value: readonly string[];
  changed?: readonly string[];
  skip?: readonly string[];
  /** Kennung über Löschen und Neuanlegen hinweg; ohne Angabe die Id der Zeile. */
  key?: (row: AuditRow) => string;
  include?: Record<string, unknown>;
  /** Zusätzliche Werte aus mitgelesenen Zeilen, z. B. Positionen. */
  derive?: (row: AuditRow) => AuditRow;
}

const text = (v: unknown): string | null => (typeof v === "string" && v !== "" ? v : null);
const named = (field: string) => (row: AuditRow): string | null => text(row[field]);
const fixed = (name: string) => (): string => name;
const day = (v: unknown): string => (v instanceof Date ? v.toISOString().slice(0, 10) : String(v ?? ""));

const BASE = ["id", "orgId", "createdAt", "updatedAt"] as const;

const LINE_FIELDS = ["position", "description", "quantityMilli", "unit", "unitNetPriceCents", "unitNetPriceMilliCents", "taxRate", "taxCategory", "discountPermille", "discountCents", "billing"] as const;

export const AUDIT_TABLES = {
  ORGANIZATION: {
    model: "organization",
    entity: "ORGANIZATION",
    name: named("legalName"),
    value: ["legalName", "ownerName", "addressLine1", "addressLine2", "postalCode", "city", "country", "email", "phone", "website", "taxNumber", "vatId", "kuIdNr", "smallBusiness", "defaultTaxScheme", "electronicAddress", "electronicAddressScheme", "sepaCreditorId"],
    // Die Bankverbindung hat ihren eigenen Eintrag (src/domain/masterdata/bank-change.ts).
    skip: ["id", "createdAt", "updatedAt", "iban", "bic", "bankName", "accountHolder", "logoPath"],
  },
  CUSTOMER: {
    model: "customer",
    entity: "CUSTOMER",
    name: named("name"),
    value: ["type", "name", "customerNumber", "addressLine1", "addressLine2", "postalCode", "city", "countryCode", "vatId", "vatIdValidatedAt", "leitwegId", "peppolId", "peppolScheme", "legalRegistrationId", "defaultPaymentTermsDays", "defaultPaymentMethodId", "defaultCurrency", "defaultDiscountPermille", "eInvoicePreferred", "deliveryChannel", "onlinePaymentProvider", "orderReference", "deliveryTermsText", "paymentTermsText", "language", "isArchived", "datevAccount", "datevCreditorAccount"],
    changed: ["contactName", "email", "phone", "notes", "invoiceEmail", "invoiceCc", "quoteEmail", "customFieldsJson", "sepaMandateReference", "sepaMandateSignedAt", "sepaDebitIban", "sepaDebitAccountName"],
    skip: BASE,
  },
  CUSTOMER_ADDRESS: {
    model: "customerAddress",
    entity: "CUSTOMER_ADDRESS",
    name: (r) => text(r.label) ?? text(r.addressLine1),
    value: ["customerId", "type", "label", "addressLine1", "addressLine2", "postalCode", "city", "countryCode", "isDefault"],
    skip: BASE,
  },
  PRODUCT: {
    model: "product",
    entity: "PRODUCT",
    name: named("name"),
    value: ["name", "description", "articleNumber", "unit", "netPriceCents", "priceIncludesTax", "taxRate", "taxCategory", "differential", "ossCategory", "isArchived", "gtin", "trackStock", "minStockMilli"],
    skip: [...BASE, "defaultLocationId"],
  },
  PAYMENT_METHOD: {
    model: "paymentMethod",
    entity: "PAYMENT_METHOD",
    name: named("name"),
    value: ["code", "name", "description", "paymentTermsDays", "invoiceText", "bankAccountRef", "untdidCode", "onlineProvider", "isActive", "sortOrder"],
    // Bankverbindung: eigener Eintrag wie bei den Firmendaten.
    skip: [...BASE, "bankIban", "bankBic", "bankName", "isSystem"],
  },
  DUNNING_STAGE: {
    model: "dunningStage",
    entity: "DUNNING_STAGE",
    name: named("name"),
    value: ["order", "name", "daysAfterDue", "newDueDays", "feeCents", "calculateInterest", "includeB2BFlatFee", "autoSend", "channel", "postFallback", "enabled"],
    skip: [...BASE, "emailTemplateId", "documentTemplateId"],
  },
  DUNNING_SETTINGS: {
    model: "dunningSettings",
    entity: "DUNNING_SETTINGS",
    name: fixed("Mahnwesen"),
    value: ["autoCreate", "autoSend", "baseInterestRateBp", "baseRateValidFrom", "gracePeriodDays"],
    skip: BASE,
  },
  BASE_INTEREST_RATE: {
    model: "baseInterestRate",
    entity: "BASE_INTEREST_RATE",
    name: (r) => `Basiszins ab ${day(r.validFrom)}`,
    value: ["validFrom", "rateBp", "source"],
    skip: BASE,
  },
  EXCHANGE_RATE: {
    model: "exchangeRate",
    entity: "EXCHANGE_RATE",
    name: (r) => `${text(r.currency) ?? ""} ${day(r.rateDate)}`.trim(),
    value: ["source", "currency", "rateDate", "rateMicros", "origin", "note"],
    skip: ["id", "fetchedAt"],
  },
  TEXT_TEMPLATE: {
    model: "textTemplate",
    entity: "TEXT_TEMPLATE",
    name: named("name"),
    value: ["name", "docType", "position", "language", "body", "isDefault"],
    skip: BASE,
  },
  DOCUMENT_SETTINGS: {
    model: "documentSettings",
    entity: "DOCUMENT_SETTINGS",
    name: fixed("Dokumente und Steuer"),
    value: [
      "onQuoteAccept", "shareLinkDays", "storeAcceptIp", "autoFinalizeOnSend", "defaultCurrency", "quoteValidityDays", "shareLinkDefaultOn", "dnShowPrices", "dnShowArticleNumber", "dnShowDeliveryAddress", "invoiceDueDays",
      "showPaymentTermsText", "autoDeliveryDate", "refreshIssueDateOnFinalize", "offerLastDocument", "eInvoiceDefault", "defaultPaymentMethodId", "recurringInsertPeriodText", "recurringAutoFinalizeDefault", "recurringAutoSendDefault",
      "taxRatesJson", "fxRateSource", "ossCountMode", "ossWarnPercent", "viesCheckEnabled", "viesCheckOnFinalize", "kuWarnPercent", "kuBusinessStartYear", "kuExternalRevenueJson", "consumerDefaultNotice", "ossSince", "ossDefaultKind",
    ],
    skip: ["id", "orgId", "updatedAt"],
  },
  DATEV_SETTINGS: {
    model: "datevSettings",
    entity: "DATEV_SETTINGS",
    name: fixed("DATEV"),
    value: ["consultantNumber", "clientNumber", "accountLength", "chartOfAccounts", "fiscalYearStartMonth", "debtorMode", "collectiveDebtorAccount", "debtorRangeStart", "bankAccount", "cashAccount", "exportPayments", "exportPaymentsSince", "exportDebtors", "useGeneralReversal", "lockBatch", "dictationCode", "confirmedHash", "confirmedAt", "confirmedNote"],
    skip: BASE,
  },
  DATEV_MAPPING: {
    model: "datevAccountMapping",
    entity: "DATEV_MAPPING",
    name: (r) => `${text(r.kind) ?? ""} ${text(r.key) ?? ""}`.trim(),
    key: (r) => `${String(r.kind)}:${String(r.key)}`,
    value: ["kind", "key", "account", "buKey"],
    skip: BASE,
  },
  OSS_DECISION: {
    model: "ossInvoiceDecision",
    entity: "OSS_DECISION",
    name: fixed("Steuer einer EU-Rechnung"),
    key: (r) => String(r.invoiceId),
    value: ["invoiceId", "decision"],
    skip: ["id", "orgId", "createdBy", "createdAt"],
  },
  OSS_RETURN: {
    model: "ossReturn",
    entity: "OSS_RETURN",
    name: (r) => `OSS-Meldung ${String(r.quarter)}. Quartal ${String(r.year)}`,
    value: ["year", "quarter", "valuesJson", "valuesSha256", "submittedBy", "submittedAt"],
    skip: ["id", "orgId"],
  },
  RECURRING: {
    model: "recurringInvoice",
    entity: "RECURRING",
    name: named("title"),
    value: ["customerId", "title", "status", "interval", "intervalCount", "anchorDay", "billingTiming", "startDate", "endDate", "maxRuns", "taxScheme", "currency", "paymentTermsDays", "autoFinalize", "autoSend", "showPeriodText", "language", "collectiveBilling", "invoiceHeading", "nextRunDate"],
    changed: ["notes"],
    skip: [...BASE, "emailTemplateId", "lastRunAt", "issuedCount"],
    include: { lines: { orderBy: { position: "asc" } } },
    derive: (r) => ({ lines: (Array.isArray(r.lines) ? (r.lines as AuditRow[]) : []).map((l) => Object.fromEntries(LINE_FIELDS.map((f) => [f, l[f] ?? null]))) }),
  },
  RECURRING_USAGE: {
    model: "recurringUsage",
    entity: "RECURRING_USAGE",
    name: fixed("Verbrauch"),
    value: ["recurringInvoiceId", "recurringLineId", "usageDate", "periodStart", "periodEnd", "quantityMilli", "note", "source", "externalId", "invoiceId", "voidedAt", "voidedBy", "voidReason"],
    skip: ["id", "orgId", "createdAt", "createdBy", "billedAt"],
  },
  PAYMENT_RULE: {
    model: "paymentRule",
    entity: "PAYMENT_RULE",
    name: named("name"),
    value: ["name", "active", "trigger", "sourcesJson", "invoiceTagId", "delayMinutes", "actionsJson", "sortOrder", "archivedAt"],
    skip: BASE,
  },
  PAYMENT_PROVIDER_SETTINGS: {
    model: "paymentProviderSettings",
    entity: "PAYMENT_PROVIDER",
    name: fixed("Online-Zahlung"),
    value: ["defaultProvider", "showOnPdf", "showInMail", "showInPortal"],
    skip: BASE,
  },
  PAYMENT_PROVIDER: {
    model: "paymentProviderAccount",
    entity: "PAYMENT_PROVIDER",
    name: named("provider"),
    value: ["provider", "enabled", "mode", "allowedMethodsJson", "currenciesJson"],
    changed: ["apiKeyEnc", "webhookSecretEnc", "webhookPathId"],
    skip: [...BASE, "lastTestAt", "lastTestOk", "lastTestError"],
  },
  PLUGIN: {
    model: "pluginConnection",
    entity: "PLUGIN",
    name: named("pluginId"),
    value: ["pluginId", "enabled", "connectedAt", "fetchSince", "setupDoneAt"],
    // Angaben einer Erweiterung können geheim sein (z. B. eine Empfangsadresse), deshalb nur „geändert“.
    changed: ["configJson", "secretsEnc", "tokenEnc"],
    skip: [...BASE, "oauthStateHash", "oauthStateExpiresAt", "setupPublicKey", "syncedUntil", "lastRunAt", "lastRunOk", "lastRunError", "lastRunFetched"],
  },
  MCP_CONNECTION: {
    model: "mcpConnection",
    entity: "MCP_CONNECTION",
    name: named("clientName"),
    value: ["userId", "clientId", "clientName", "access", "irreversible", "revokedAt"],
    skip: ["id", "orgId", "createdAt", "lastUsedAt"],
  },
  API_SETTINGS: {
    model: "apiSettings",
    entity: "API_SETTINGS",
    name: fixed("API und KI-Zugang"),
    value: ["logRequests", "logBodies", "retentionDays", "maxRows", "mcpEnabled"],
    skip: ["id", "orgId", "updatedAt"],
  },
  API_KEY: {
    model: "apiKey",
    entity: "API_KEY",
    name: named("name"),
    value: ["name", "prefix", "scopesJson", "expiresAt", "revokedAt", "rightsJson", "allowedIpsJson", "replacesId"],
    skip: ["id", "orgId", "createdAt", "createdBy", "keyHash", "lastUsedAt", "lastUsedIp"],
  },
  BANK_FETCH_SETTINGS: {
    model: "bankFetchSettings",
    entity: "BANK_FETCH_SETTINGS",
    name: fixed("Kontoabruf"),
    value: ["autoHour", "firstFetchDays"],
    changed: ["productId"],
    skip: BASE,
  },
  BANK_CONNECTION: {
    model: "bankConnection",
    entity: "BANK_CONNECTION",
    name: named("label"),
    value: ["kind", "label", "bankCode", "url", "pinMode", "autoEnabled", "archivedAt"],
    changed: ["userId", "customerId", "secretEnc", "pinEnc"],
    skip: [...BASE, "credentialsChangedAt", "rejectedPinHmac", "tanMethodId", "tanMediaName", "bankingInfoJson", "state", "authFailures", "transientFailuresToday", "lastAttemptAt", "lastSuccessAt", "lastScaAt", "lastErrorCode", "nextAutoAt", "leaseUntil"],
  },
  BANK_CONNECTION_ACCOUNT: {
    model: "bankConnectionAccount",
    entity: "BANK_CONNECTION_ACCOUNT",
    name: (r) => text(r.iban) ?? text(r.productName) ?? text(r.accountNumber),
    value: ["connectionId", "iban", "accountNumber", "subAccount", "currency", "productName", "selected", "bankName"],
    skip: [...BASE, "camtSupported", "lastFetchedTo", "externalId", "consentUntil", "balanceCents", "balanceAt"],
  },
  INBOUND_MAIL_SETTINGS: {
    model: "inboundMailboxSettings",
    entity: "INBOUND_MAIL_SETTINGS",
    name: fixed("Belege aus dem Postfach"),
    value: ["enabled", "host", "port", "security", "username", "folder", "fetchSince", "allowedSenderDomainsJson"],
    changed: ["passwordEnc"],
    skip: [...BASE, "credentialsChangedAt", "lastTestAt", "lastTestOk", "lastTestError", "lastRunAt", "lastRunOk", "lastRunError", "lastRunFetched"],
  },
  INBOUND_MAIL: {
    model: "inboundMailAttachment",
    entity: "INBOUND_MAIL",
    name: named("fileName"),
    value: ["fileName", "mime", "size", "sha256", "status", "skipReason", "incomingInvoiceId", "duplicateOfIncomingId", "discardReason"],
    skip: [...BASE, "messageId", "partIndex", "stagingPath", "previewJson", "duplicateOfAttachmentId", "decidedAt", "decidedBy", "purgedAt"],
  },
  TIME_ENTRY: {
    model: "timeEntry",
    entity: "TIME_ENTRY",
    name: (r) => `${String(r.day)}, ${String(r.minutes)} Minuten`,
    value: ["customerId", "projectId", "day", "minutes", "startTime", "endTime", "activity", "rateCents", "billable", "invoiceId", "createdBy"],
    skip: BASE,
  },
  TRAVEL_ENTRY: {
    model: "travelEntry",
    entity: "TRAVEL_ENTRY",
    name: (r) => `${String(r.day)} ${text(r.fromPlace) ? `${text(r.fromPlace)} nach ` : ""}${text(r.toPlace) ?? ""}`.trim(),
    value: ["kind", "day", "startTime", "endDay", "endTime", "fromPlace", "toPlace", "purpose", "customerId", "projectId", "km", "roundTrip", "vehicle", "country", "fullDayCents", "partialDayCents", "mealsJson", "continuesBefore", "continuesAfter", "amountCents", "receiptId", "createdBy"],
    skip: BASE,
  },
  CUSTOMER_NOTE: {
    model: "customerNote",
    entity: "CUSTOMER_NOTE",
    name: fixed("Notiz am Kunden"),
    value: ["customerId", "day", "createdBy"],
    // Der Text ist wirklich löschbar: hier steht nur, dass es eine Änderung gab.
    changed: ["text", "remindOn"],
    skip: BASE,
  },
  SHOP: {
    model: "shopConnection",
    entity: "SHOP",
    name: named("name"),
    value: ["provider", "name", "status", "host", "configJson", "mode", "invoiceAction", "sendMail", "incomeGrouping", "autoBook", "recordPayments", "goodsKind", "syncProducts", "deductStock", "importFrom"],
    changed: ["secretsEnc"],
    skip: [...BASE, "testedAt", "tokenEnc", "syncedUntil", "productsAt", "lastRunAt", "lastRunOk", "lastRunError", "createdBy"],
  },
  EXTERNAL_ARCHIVE: {
    model: "externalArchive",
    entity: "EXTERNAL_ARCHIVE",
    name: named("bucket"),
    value: ["provider", "endpoint", "region", "bucket", "folder", "lockMode", "status"],
    changed: ["secretsEnc"],
    skip: [...BASE, "testedAt", "plannedAt", "logDay", "lastRunAt", "lastSuccessAt", "lastError", "createdBy"],
  },
  SHOP_ORDER: {
    model: "shopOrder",
    entity: "SHOP_ORDER",
    name: named("number"),
    value: ["externalId", "number", "orderedAt", "currency", "netCents", "taxCents", "grossCents", "state", "reasonCode", "invoiceId", "incomeId"],
    skip: [...BASE, "connectionId", "paidAt", "externalStatus", "buyerName", "buyerCountry", "paymentLabel", "paymentMethod", "transactionId", "feeCents", "dataJson", "contentHash", "reasonText", "attempts", "paymentAt", "processedAt"],
  },
  SHOP_REFUND: {
    model: "shopRefund",
    entity: "SHOP_REFUND",
    name: fixed("Erstattung aus dem Shop"),
    value: ["orderId", "externalId", "refundedAt", "grossCents", "state", "reasonCode", "creditInvoiceId", "incomeId"],
    skip: [...BASE, "dataJson", "reasonText", "processedAt"],
  },
  USER: {
    model: "user",
    entity: "USER",
    name: named("email"),
    value: ["email", "role", "blockedAt", "accessExpiresAt", "totpRequired", "totpEnabledAt", "auditFromYear", "auditToYear"],
    changed: ["passwordHash"],
    skip: ["id", "orgId", "createdAt", "failedLoginCount", "lockedUntil", "lastLoginAt", "passwordChangedAt", "totpSecretEnc", "totpLastStep", "sessionVersion"],
  },
  YEAR_END_CHECK: {
    model: "yearEndCheck",
    entity: "YEAR_END_CHECK",
    name: (r) => `Jahreswechsel ${String(r.year)}`,
    key: (r) => `${String(r.year)}:${String(r.key)}`,
    value: ["year", "key", "doneAt", "doneBy"],
    skip: ["id", "orgId"],
  },
} as const satisfies Record<string, AuditTable>;

export type AuditTableKey = keyof typeof AUDIT_TABLES;
