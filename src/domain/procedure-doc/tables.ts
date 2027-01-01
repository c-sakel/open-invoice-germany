/**
 * Verzeichnis der Datenbanktabellen fuer die technische Systemdokumentation. Namen und Felder kommen aus dem erzeugten
 * Datenbankmodell, sind also immer vollstaendig und aktuell; hier steht nur, was eine Tabelle enthaelt. Neue Tabelle: eine Zeile
 * ergaenzen (test/unit/procedure-doc.test.ts zaehlt auf, was fehlt).
 */
import { Prisma } from "@/generated/prisma/client";

const TABLE_GROUPS: readonly { group: string; tables: Readonly<Record<string, string>> }[] = [
  {
    group: "Firma und Einstellungen",
    tables: {
      Organization: "Stammdaten der eigenen Firma",
      DocumentSettings: "Standardwerte für Belege, Steuersätze, Wechselkursquelle",
      BrandingSettings: "Briefpapier: Logo, Farben, Fußzeile",
      PrintSettings: "Was auf gedruckten Belegen steht",
      LayoutDesign: "Eigene Beleggestaltung, Kopf",
      LayoutDesignVersion: "Eigene Beleggestaltung, unveränderliche Fassungen",
      NumberRange: "Nummernkreise mit letztem Zählerstand",
      PaymentMethod: "Zahlungsarten",
      TextTemplate: "Einleitungs- und Schlusstexte",
      EmailTemplate: "Mailtexte",
      DocumentTemplate: "Gespeicherte Belegvorlagen",
      CustomFieldDefinition: "Eigene Kundenfelder",
      Tag: "Schlagworte",
      DocumentTag: "Zuordnung von Schlagworten zu Belegen",
      CostCenter: "Kostenstellen",
      ExchangeRate: "Umrechnungskurse mit Quelle und Tag",
      BaseInterestRate: "Basiszinssätze für Verzugszinsen",
      SystemMarker: "Merker für einmalige Arbeiten des Programms",
    },
  },
  {
    group: "Kunden, Artikel, Projekte",
    tables: {
      Customer: "Kunden und Lieferanten",
      CustomerAddress: "Weitere Anschriften",
      ContactPerson: "Ansprechpartner",
      CustomerNote: "Notizen zum Kunden",
      VatIdCheck: "Ergebnisse der USt-IdNr.-Prüfung",
      Product: "Artikel und Leistungen",
      StorageLocation: "Lagerorte",
      StockMovement: "Zu- und Abgänge im Lager, unveränderlich",
      Project: "Projekte",
      TimeEntry: "Erfasste Zeiten",
      TimeTimer: "Laufende Stoppuhr",
      UserTask: "Aufgaben und Erinnerungen",
      TravelEntry: "Fahrten und Reisen mit Pauschalen",
    },
  },
  {
    group: "Ausgangsbelege",
    tables: {
      Quote: "Angebote, Auftragsbestätigungen, Proforma-Rechnungen",
      QuoteLine: "Positionen dazu",
      QuoteShareLink: "Links zum Annehmen von Angeboten",
      DeliveryNote: "Lieferscheine",
      DeliveryNoteLine: "Positionen dazu",
      Invoice: "Rechnungen, Stornorechnungen, Gutschriften",
      InvoiceLine: "Positionen dazu",
      FinalInvoiceDeduction: "Abgezogene Abschläge einer Schlussrechnung",
      Payment: "Zahlungen zu Rechnungen",
      ArchivedDocument: "Verzeichnis der archivierten Dateien mit Prüfsumme",
      DocumentRelation: "Verknüpfungen zwischen Belegen",
      DocumentAttachment: "Anhänge an Belegen",
      RecurringInvoice: "Wiederkehrende Rechnungen",
      RecurringInvoiceLine: "Positionen dazu",
      RecurringUsage: "Erfasster Verbrauch",
      InvoiceAutoSend: "Automatischer Versand, Stand je Rechnung",
      Dunning: "Mahnungen",
      DunningStage: "Mahnstufen",
      DunningSettings: "Einstellungen zum Mahnwesen",
      OssInvoiceDecision: "Entscheidungen zum Steuersatz im EU-Verkauf",
      OssReturn: "Festgehaltene Werte der OSS-Meldungen",
    },
  },
  {
    group: "Eingangsbelege und andere Einnahmen",
    tables: {
      IncomingInvoice: "Eingangsbelege mit Prüfsumme der Originaldatei",
      IncomingInvoiceValidation: "Prüfergebnis der E-Rechnung",
      IncomingExtraction: "Ausgelesene Vorschläge",
      IncomingAllocation: "Kontierung eines Belegs",
      IncomingPayment: "Zahlungen zu Eingangsbelegen",
      IncomingSupplierRule: "Gemerkte Kontierung je Lieferant",
      ExtractionSettings: "Einstellungen zum Auslesen",
      InboundMailboxSettings: "Einstellungen des Rechnungs-Postfachs",
      InboundMailMessage: "Protokoll der abgerufenen Mails",
      InboundMailAttachment: "Anhänge und Entscheidung dazu",
      ExternalIncome: "Einnahmen ohne eigene Rechnung",
      ExternalIncomeLine: "Beträge und Steuer dazu",
      ExternalIncomePayment: "Zahlungen dazu",
      RecurringExpense: "Regelmäßige Ausgaben",
      RecurringExpenseOccurrence: "Einzelne Termine dazu",
      PluginConnection: "Verbundene Plugins",
      PluginDocument: "Über Plugins übernommene Belege",
    },
  },
  {
    group: "Bank, Kasse, Zahlungen",
    tables: {
      BankStatementImport: "Eingelesene Kontoauszüge",
      BankStatementBalance: "Anfangs- und Endbestände der Auszüge",
      BankTransaction: "Kontoumsätze",
      BankMatch: "Zuordnung von Umsätzen zu Rechnungen",
      BankAssignment: "Zuordnung von Umsätzen zu Konten und Belegen",
      BankCounterpartyHint: "Gemerkte Zuordnung je Gegenkonto",
      BankRule: "Bankregeln",
      BankRuleHit: "Protokoll der Regeltreffer",
      BankFetchSettings: "Einstellungen zum Kontoabruf",
      BankConnection: "Bankzugänge, Zugangsdaten verschlüsselt",
      BankConnectionAccount: "Konten je Bankzugang",
      BankFetchRun: "Protokoll der Abrufe",
      CashBook: "Kassenbücher",
      CashEntry: "Einzelne Bewegungen in bar",
      CashCount: "Zählprotokolle",
      PaymentOrder: "Überweisungsdateien",
      PaymentOrderItem: "Einzelne Überweisungen dazu",
      PaymentRule: "Aktionen nach Zahlungseingang",
      PaymentRuleRun: "Protokoll dazu",
      PaymentProviderSettings: "Einstellungen zur Online-Zahlung",
      PaymentProviderAccount: "Konten bei Zahlungsanbietern, Zugangsdaten verschlüsselt",
      InvoicePayLink: "Zahlungslinks",
      PaymentProviderAttempt: "Bezahlvorgänge",
      PaymentProviderEvent: "Meldungen der Zahlungsanbieter, unveränderlich",
      CashForecastSettings: "Einstellungen zur Geldvorschau",
    },
  },
  {
    group: "Buchführung und Steuern",
    tables: {
      AccountingSettings: "Kontenrahmen, Beginn, Meldezeiträume",
      FiscalYear: "Geschäftsjahre mit Versteuerungsart",
      AccountingPeriod: "Monate: offen, abgeschlossen, übergeben",
      LedgerAccount: "Kontenplan",
      BookingCategory: "Kategorien und ihre Konten",
      JournalEntry: "Journal, Kopf der Buchung, unveränderlich",
      JournalLine: "Journal, Soll- und Habenzeilen, unveränderlich",
      PostingTask: "Warteschlange der Buchungen",
      JournalExportItem: "An das Steuerbüro übergebene Buchungen",
      FixedAsset: "Anlagenverzeichnis",
      AssetEvent: "Abschreibungen, Zu- und Abgänge",
      TaxReportSnapshot: "Festgehaltene Werte gemeldeter Zeiträume",
      EuerYearDecision: "Entscheidungen zur EÜR je Jahr",
      YearEndCheck: "Checkliste zum Jahreswechsel",
      DatevSettings: "Einstellungen zur DATEV-Datei",
      DatevAccountMapping: "Kontenzuordnung für DATEV",
      DatevExport: "Protokoll der erzeugten DATEV-Dateien",
      DatevExportItem: "Enthaltene Belege dazu",
      AdvisorReportSettings: "Versand der Auswertungen an das Steuerbüro",
      FinancePlanLine: "Plan-Zahlen",
      ProcedureDocDraft: "Verfahrensdokumentation, Arbeitsstand",
      ProcedureDocVersion: "Verfahrensdokumentation, freigegebene Fassungen",
      ArchiveCheckRun: "Prüfungen des Belegarchivs",
      ExternalArchive: "Zweites Archiv in einem S3-Speicher, Zugangsdaten verschlüsselt",
      ExternalArchiveCopy: "Verzeichnis der dort abgelegten Dateien mit Prüfsumme und Sperrfrist",
      AuditExportPackage: "Pakete für die Betriebsprüfung",
      ControlReport: "Kontrollberichte",
      ControlReportAck: "Bestätigungen zu Kontrollberichten",
      ControlState: "Letzter Stand der Kontrollen, Zwischenspeicher",
      NumberGapExplanation: "Erklärungen zu Lücken in den Nummernkreisen",
      RetentionHold: "Verlängerte Aufbewahrung je Jahr",
      RestoreTestEntry: "Eingetragene Proben der Rücksicherung",
    },
  },
  {
    group: "Onlineshops",
    tables: {
      ShopConnection: "Verbundene Shops, Zugangsdaten verschlüsselt",
      ShopOrder: "Übernommene Bestellungen",
      ShopRefund: "Erstattungen",
      ShopRun: "Protokoll der Abrufe",
    },
  },
  {
    group: "Versand und Kundenportal",
    tables: {
      MailSettings: "Mailserver, Kennwort verschlüsselt",
      EmailLog: "Protokoll der verschickten Mails",
      PostalSettings: "Einstellungen zum Postversand",
      PostalJob: "Briefaufträge",
      PostalJobEvent: "Verlauf je Brief, unveränderlich",
      CustomerPortalSettings: "Einstellungen zum Kundenportal",
      CustomerPortalLink: "Persönliche Links, nur als Prüfsumme",
      CustomerPortalEvent: "Protokoll der Abrufe",
    },
  },
  {
    group: "Benutzer und Anmeldung",
    tables: {
      User: "Benutzerkonten, Kennwort nur als Prüfwert",
      UserAccess: "Rechte je Bereich",
      UserInvitation: "Einladungen",
      UserSession: "Angemeldete Geräte",
      UserPasskey: "Passkeys",
      PasskeyChallenge: "Laufende Passkey-Anmeldungen",
      RecoveryCode: "Wiederherstellungscodes, nur als Prüfwert",
      PasswordResetToken: "Zurücksetzen des Kennworts, nur als Prüfwert",
    },
  },
  {
    group: "Protokolle und Schnittstellen",
    tables: {
      ChangeLog: "Änderungsprotokoll mit Hash-Kette, unveränderlich",
      ChainVerification: "Ergebnisse der Kettenprüfung",
      ActivityLog: "Verlauf für die Anzeige am Beleg",
      SchedulerRun: "Protokoll der automatischen Aufgaben",
      SchedulerLock: "Sperre gegen doppelte Läufe",
      Notification: "Benachrichtigungen",
      NotificationSettings: "Einstellungen dazu",
      ApiKey: "Schlüssel der API, nur als Prüfwert",
      ApiSettings: "Einstellungen zu API und KI-Assistent",
      ApiRequestLog: "Protokoll der API-Anfragen",
      ApiIdempotency: "Schutz vor doppelten API-Aufträgen",
      McpConnection: "Verbundene KI-Assistenten",
      McpAuthCode: "Laufende Anmeldungen dazu",
      McpToken: "Zugangsmerkmale dazu, nur als Prüfwert",
      WebhookEndpoint: "Ziele für Meldungen an andere Programme",
      WebhookDelivery: "Protokoll der Meldungen",
    },
  },
];

export interface TableInfo {
  group: string;
  name: string;
  text: string;
  fields: readonly string[];
}

const fieldsOf = (model: string): readonly string[] => {
  const e = (Prisma as unknown as Record<string, unknown>)[`${model}ScalarFieldEnum`];
  return typeof e === "object" && e !== null ? Object.keys(e) : [];
};

/** Alle Tabellen des laufenden Programms, nach Gruppen; eine ohne Beschreibung steht am Ende, statt zu fehlen. */
export function tableInfos(): TableInfo[] {
  const models = new Set<string>(Object.keys(Prisma.ModelName));
  const known = TABLE_GROUPS.flatMap((g) => Object.entries(g.tables).filter(([name]) => models.has(name)).map(([name, text]) => ({ group: g.group, name, text, fields: fieldsOf(name) })));
  const described = new Set(known.map((t) => t.name));
  const rest = [...models].filter((m) => !described.has(m)).map((name) => ({ group: "Weitere Tabellen", name, text: "", fields: fieldsOf(name) }));
  return [...known, ...rest];
}

/** Namen aus dem Verzeichnis, die es im Datenbankmodell nicht gibt (nur fuer den Test). */
export const unknownTables = (): string[] => TABLE_GROUPS.flatMap((g) => Object.keys(g.tables)).filter((n) => !Object.hasOwn(Prisma.ModelName, n));
