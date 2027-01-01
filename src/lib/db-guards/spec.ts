/**
 * Manipulationsschutz in der Datenbank: EINE Beschreibung, aus der `sql.ts` die Trigger fuer SQLite und PostgreSQL baut.
 *
 * Der Prisma-Guard (`src/lib/db.ts`) prueft die Aufrufe der Anwendung; die Trigger halten festgeschriebene Daten auch dann
 * fest, wenn jemand direkt per SQL, ueber `dbInternal` oder verschachtelt schreibt. Gesperrt ist je Tabelle alles, was hier
 * nicht ausdruecklich als aenderbar steht: eine spaeter ergaenzte Spalte ist damit von selbst geschuetzt (die Spaltenliste
 * kommt beim Einrichten aus der Datenbank).
 *
 * Neue Tabelle mit Nachweisen: hier eintragen. Aendert ein Fachdienst eine Spalte nach dem Festschreiben, gehoert sie mit
 * kurzer Begruendung in `free`, `once` oder `clearable`.
 */

/** Zeile ist gesperrt, sobald eine der Bedingungen zutrifft. */
export type LockCondition = { column: string; not: string } | { column: string; is: string } | { column: string; filled: true };

export interface RowGuardSpec {
  table: string;
  /** Ab wann Aendern gesperrt ist; fehlt die Angabe, ab dem Anlegen. */
  lockedWhen?: readonly LockCondition[];
  /** Aendern: false = frei, sonst nur die genannten Spalten. */
  update: false | UpdateRule;
  /** Loeschen: immer verboten, nur solange gesperrt (Entwuerfe loeschbar) oder frei. */
  delete: "never" | "unlocked" | "free";
  /** Klartext in der Fehlermeldung. */
  label: string;
}

export interface UpdateRule {
  /** Jederzeit aenderbar (Status, technische Felder, interne Zuordnung). */
  free?: readonly string[];
  /** Nur einmal setzbar: leer -> Wert. */
  once?: readonly string[];
  /** Nur leerbar: Wert -> leer (Fremdschluessel mit SET NULL, Aufbewahrungsfristen). */
  clearable?: readonly string[];
  /** Diese Werte darf die Spalte einer gesperrten Zeile nie annehmen. */
  forbiddenValues?: Readonly<Record<string, readonly string[]>>;
  /** Hat die Spalte einen dieser Werte, bleibt sie dabei. */
  finalValues?: Readonly<Record<string, readonly string[]>>;
}

/** Positionen und aehnliche Zeilen: gesperrt, solange der Beleg (Elternzeile) gesperrt ist; auch Anlegen und Umhaengen. */
export interface ChildGuardSpec {
  table: string;
  parentTable: string;
  parentKey: string;
  lockedWhen: LockCondition;
  free?: readonly string[];
  label: string;
}

const appendOnly = (table: string, label: string, rule: UpdateRule = {}): RowGuardSpec => ({ table, update: rule, delete: "never", label });
const noDelete = (table: string, label: string): RowGuardSpec => ({ table, update: false, delete: "never", label });

const NOT_DRAFT: LockCondition = { column: "status", not: "DRAFT" };

export const ROW_GUARDS: readonly RowGuardSpec[] = [
  // ── Protokoll ────────────────────────────────────────────────────────────────
  appendOnly("ChangeLog", "Änderungsprotokoll"),
  appendOnly("ChainVerification", "Prüfung des Änderungsprotokolls"),
  appendOnly("ActivityLog", "Verlauf"),
  appendOnly("DocumentRelation", "Belegverknüpfung"),
  // Lauf der Archivpruefung: bis zum Ende fortschreibbar, danach Nachweis.
  { table: "ArchiveCheckRun", lockedWhen: [{ column: "finishedAt", filled: true }], update: {}, delete: "never", label: "Archivprüfung" },

  // ── Belege ───────────────────────────────────────────────────────────────────
  {
    table: "Invoice",
    lockedWhen: [NOT_DRAFT, { column: "number", filled: true }],
    update: {
      // Zahlungsstand, Mahnstopp, Kostenstelle und Projekt aendern sich nach der Festschreibung, der Beleg nicht.
      free: ["status", "paidAmountCents", "costCenterId", "projectId", "dunningState", "dunningPausedUntil", "dunningStateNote", "updatedAt"],
      // Nummer folgt in derselben Transaktion auf den Statuswechsel (finalize.ts); xmlHash setzt das Belegarchiv.
      once: ["number", "xmlHash", "pdfPath", "reversedByInvoiceId"],
      clearable: ["contactPersonId", "billingAddressId", "shippingAddressId", "paymentMethodId", "recurringInvoiceId"],
      forbiddenValues: { status: ["DRAFT"] },
      finalValues: { status: ["CANCELLED"] },
    },
    delete: "unlocked",
    label: "Festgeschriebene Rechnung",
  },
  appendOnly("FinalInvoiceDeduction", "Abzug der Schlussrechnung"),
  appendOnly("ArchivedDocument", "Archivierter Beleg"),
  appendOnly("Payment", "Zahlung"),
  {
    table: "Dunning",
    update: {
      // Versandzeitpunkt erst nach dem Versand bekannt; ein stornierter Postauftrag setzt ihn zurueck.
      free: ["sentAt"],
      // Archiv (dunning/archive.ts) und einmaliges Nachtragen bei Altmahnungen (dunning/snapshot.ts).
      once: ["pdfPath", "pdfSha256", "sellerSnapshotJson", "buyerSnapshotJson", "snapshotSource", "invoiceNumber", "invoiceDueDate"],
      clearable: ["stageId"],
    },
    delete: "never",
    label: "Mahnung",
  },
  {
    table: "Quote",
    lockedWhen: [NOT_DRAFT],
    update: {
      free: ["status", "sentAt", "decidedAt", "decisionNote", "convertedToInvoiceId", "archivedAt", "projectId", "updatedAt"],
      clearable: ["contactPersonId", "billingAddressId"],
      forbiddenValues: { status: ["DRAFT"] },
    },
    delete: "unlocked",
    label: "Ausgegebenes Angebot",
  },
  {
    table: "DeliveryNote",
    lockedWhen: [NOT_DRAFT],
    update: {
      free: ["status", "sentAt", "deliveredAt", "archivedAt", "updatedAt"],
      clearable: ["contactPersonId", "shippingAddressId"],
      forbiddenValues: { status: ["DRAFT"] },
    },
    delete: "unlocked",
    label: "Ausgegebener Lieferschein",
  },
  appendOnly("LayoutDesignVersion", "Version eines Layouts"),
  noDelete("LayoutDesign", "Layout"),
  appendOnly("RecurringUsage", "Verbrauchssatz", {
    once: ["voidedAt", "voidedBy", "voidReason"],
    // Abrechnung: Wird der Entwurf geloescht, leert der Fremdschluessel das Feld und der Verbrauch kommt auf die naechste Rechnung.
    free: ["invoiceId", "billedAt"],
    clearable: ["recurringLineId"],
  }),
  appendOnly("EmailLog", "Versandprotokoll", { free: ["status", "providerId", "error", "sentAt", "warningsJson"] }),
  appendOnly("PostalJobEvent", "Postversand-Ereignis"),
  appendOnly("PostalJob", "Postauftrag", {
    free: ["status", "providerJobId", "priceCents", "vatCents", "providerAddress", "trackingCode", "trackingStatus", "error", "submittedAt", "lastPolledAt", "finishedAt"],
  }),

  // ── Eingang und Einnahmen ────────────────────────────────────────────────────
  {
    table: "IncomingInvoice",
    update: {
      free: [
        "status", "validationStatus", "supplierContactId", "internalNote", "manualJson", "dueAt", "docType", "costCenterId", "projectId",
        "checkedAt", "checkedBy", "approvedAt", "approvedBy", "rejectedAt", "rejectedBy", "rejectReason", "paidMarkedAt", "paidNote",
        // Buchung und Kurs setzt der Buchungsdienst; die Buchung selbst steht unveraenderlich im Journal.
        "bookedEntryId", "bookedAt", "bookedBy", "bookingMode", "fxCurrency", "fxRateMicros", "fxRateDate", "fxRateSource", "updatedAt",
      ],
    },
    delete: "never",
    label: "Eingangsrechnung",
  },
  appendOnly("IncomingInvoiceValidation", "Prüfergebnis"),
  appendOnly("IncomingExtraction", "Auslesung"),
  appendOnly("IncomingPayment", "Eingangszahlung"),
  appendOnly("InboundMailMessage", "Postfach-Protokoll", { clearable: ["subject"] }),
  appendOnly("InboundMailAttachment", "Postfach-Anlage", {
    free: ["status", "decidedAt", "decidedBy", "discardReason", "incomingInvoiceId", "duplicateOfIncomingId", "purgedAt", "updatedAt"],
    clearable: ["stagingPath"],
  }),
  {
    table: "ExternalIncome",
    lockedWhen: [{ column: "status", is: "CONFIRMED" }],
    // "Buchung aufheben" (income/save.ts) setzt den Status zurueck und storniert im Journal; erst danach ist der Inhalt aenderbar.
    update: { free: ["status", "confirmedAt", "confirmedBy", "costCenterId", "updatedAt"] },
    delete: "never",
    label: "Gebuchte Einnahme",
  },
  appendOnly("ExternalIncomePayment", "Zahlung einer Einnahme"),

  // ── Buchhaltung ──────────────────────────────────────────────────────────────
  appendOnly("JournalEntry", "Journalbuchung"),
  appendOnly("JournalLine", "Buchungszeile"),
  appendOnly("JournalExportItem", "Übergabe einer Buchung"),
  appendOnly("DatevExport", "DATEV-Export"),
  appendOnly("DatevExportItem", "DATEV-Exportzeile"),
  appendOnly("AssetEvent", "Anlagenereignis"),
  appendOnly("TaxReportSnapshot", "Festgehaltene Meldung"),
  appendOnly("EuerYearDecision", "Jahreszuordnung"),
  // Aufheben der Markierung (oss/returns.ts) loescht die Zeile und steht im Verlauf; geaendert wird sie nie.
  { table: "OssReturn", update: {}, delete: "free", label: "Abgegebene OSS-Meldung" },
  noDelete("FixedAsset", "Anlagegut"),
  noDelete("PostingTask", "Buchungsaufgabe"),
  noDelete("AccountingPeriod", "Buchungsperiode"),
  noDelete("LedgerAccount", "Konto"),
  noDelete("BookingCategory", "Kategorie"),
  noDelete("FiscalYear", "Geschäftsjahr"),

  // ── Bank und Kasse ───────────────────────────────────────────────────────────
  appendOnly("BankStatementImport", "Kontoauszug-Import"),
  appendOnly("BankStatementBalance", "Kontosaldo"),
  appendOnly("BankTransaction", "Bankumsatz", { free: ["status", "allocatedCents", "ignoredReason", "ignoredBy", "ignoredAt", "updatedAt"] }),
  appendOnly("BankMatch", "Bankzuordnung"),
  // Ohne Buchhaltung entstandene Verbindungen bekommen ihre Buchung spaeter genau einmal (bank/recorded.ts).
  appendOnly("BankAssignment", "Bankzuordnung", { once: ["journalEntryId", "reason"] }),
  appendOnly("BankRuleHit", "Regeltreffer"),
  appendOnly("BankFetchRun", "Kontoabruf"),
  appendOnly("CashEntry", "Kassenbucheintrag"),
  appendOnly("CashCount", "Kassensturz"),
  noDelete("CashBook", "Kassenbuch"),

  // ── Online-Zahlung ───────────────────────────────────────────────────────────
  appendOnly("PaymentProviderEvent", "Anbieter-Ereignis"),
  appendOnly("PaymentProviderAttempt", "Bezahlvorgang", {
    free: ["status", "expiresAt", "error", "lastCheckedAt", "updatedAt"],
    once: ["providerObjectId", "providerPaymentRef", "paypalRef", "checkoutUrl"],
  }),
  appendOnly("InvoicePayLink", "Bezahllink", { free: ["status", "disabledAt", "disabledReason", "liveIssued"] }),
  appendOnly("PaymentRuleRun", "Regel-Lauf", {
    free: ["stepsJson", "status", "attempts", "nextAttemptAt", "lockedUntil", "lastError", "skipReason", "mailSentAt", "finishedAt"],
  }),

  // ── Kontrollen und Verfahrensdokumentation ───────────────────────────────────
  appendOnly("ProcedureDocVersion", "Freigegebene Verfahrensdokumentation"),
  noDelete("ProcedureDocDraft", "Arbeitsstand der Verfahrensdokumentation"),
  appendOnly("ControlReport", "Kontrollbericht"),
  appendOnly("ControlReportAck", "Bestätigung eines Kontrollberichts"),
  appendOnly("NumberGapExplanation", "Erklärung einer Nummernlücke"),
  appendOnly("RetentionHold", "Verlängerung der Aufbewahrung"),
  appendOnly("RestoreTestEntry", "Probe der Rücksicherung"),
  noDelete("ExternalArchive", "Zweites Archiv"),
  // Welche Datei mit welcher Pruefsumme wohin gehoert, steht fest; veraenderlich ist nur der Stand der Uebertragung und die laengere Sperre.
  appendOnly("ExternalArchiveCopy", "Kopie im zweiten Archiv", { free: ["status", "versionId", "attempts", "error", "storedAt", "checkedAt", "readAt", "lockUntil"], once: ["sizeBytes"] }),
  // Die Datei wird nach der Frist entfernt; Zeitraum, Ersteller und Pruefsumme des fertigen Pakets bleiben.
  {
    table: "AuditExportPackage",
    lockedWhen: [{ column: "sha256", filled: true }],
    update: { free: ["status", "step", "doneCount", "totalCount", "error", "heartbeatAt", "filePath", "expiresAt", "removedAt"], once: ["finishedAt", "sizeKb", "invoices"] },
    delete: "never",
    label: "Paket für die Prüfung",
  },

  // ── Weitere Nachweise ────────────────────────────────────────────────────────
  appendOnly("StockMovement", "Lagerbewegung"),
  appendOnly("VatIdCheck", "Prüfung einer USt-IdNr."),
  // Abrufe im Kundenportal: Loeschen nur durch die Aufbewahrungsfrist (scheduler/cleanup.ts).
  { table: "CustomerPortalEvent", update: {}, delete: "free", label: "Portal-Abruf" },
];

export const CHILD_GUARDS: readonly ChildGuardSpec[] = [
  { table: "InvoiceLine", parentTable: "Invoice", parentKey: "invoiceId", lockedWhen: NOT_DRAFT, label: "Position einer festgeschriebenen Rechnung" },
  { table: "QuoteLine", parentTable: "Quote", parentKey: "quoteId", lockedWhen: NOT_DRAFT, label: "Position eines ausgegebenen Angebots" },
  {
    table: "DeliveryNoteLine",
    parentTable: "DeliveryNote",
    parentKey: "deliveryNoteId",
    lockedWhen: NOT_DRAFT,
    // Nur der technische Verweis auf die Quellposition (delivery-note/source-lines.ts), kein Inhalt.
    free: ["sourceLineId"],
    label: "Position eines ausgegebenen Lieferscheins",
  },
  { table: "ExternalIncomeLine", parentTable: "ExternalIncome", parentKey: "incomeId", lockedWhen: { column: "status", is: "CONFIRMED" }, label: "Zeile einer gebuchten Einnahme" },
  { table: "IncomingAllocation", parentTable: "IncomingInvoice", parentKey: "incomingInvoiceId", lockedWhen: { column: "bookedEntryId", filled: true }, label: "Kontierung einer gebuchten Eingangsrechnung" },
];

/** Alle Tabellen mit Schutz (fuer Migrationen und Pruefungen). */
export const GUARDED_TABLES: readonly string[] = [...ROW_GUARDS.map((g) => g.table), ...CHILD_GUARDS.map((g) => g.table)];
