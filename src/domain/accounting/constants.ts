/** Buchhaltungskern: feste Werte (Gruende fuer Buchungsaufgaben, Grenzen, Schalter). */

export const POSTING_REASON = {
  BLOCKED: [
    "MISSING_MAPPING",
    // Nur Altbestand: wird nicht mehr vergeben, der naechste Lauf bucht solche Aufgaben.
    "MAPPING_UNCONFIRMED",
    "UNKNOWN_ACCOUNT",
    "MISSING_TAX_ACCOUNT",
    "MANUAL_REQUIRED",
    "DEPENDENCY",
    "PRE_START_INVOICE",
    "FISCAL_YEAR_MISSING",
    "IST_CREDIT_AFTER_PAYMENT",
    "DIFFERENZ",
    "INTERNAL",
    "PERIOD_CLOSED",
    "MISSING_BANK_LINK",
    "OSS_NOT_SET",
    "OSS_RATE_CHECK",
  ],
  SKIPPED: ["BEFORE_START", "CREDIT_OFFSET", "FOLDED_SKONTO", "EMPTY", "DISMISSED"],
} as const;

export type PostingBlockedReason = (typeof POSTING_REASON.BLOCKED)[number];
export type PostingSkippedReason = (typeof POSTING_REASON.SKIPPED)[number];
export type PostingReason = PostingBlockedReason | PostingSkippedReason;

/**
 * Feste Grundtexte je Grundcode (sichtbar in Statuskarte, REST und MCP): keine Belegnummern, Kundennamen, Betraege
 * oder Fehlermeldungen. Gemeinsame Quelle fuer den Lauf (uebergangene Aufgaben) und die Listen (alle Gruende).
 */
export const POSTING_REASON_TEXT: Readonly<Record<PostingReason, string>> = {
  MISSING_MAPPING: "Kontenzuordnung fehlt",
  MAPPING_UNCONFIRMED: "Kontenzuordnung nicht bestätigt",
  UNKNOWN_ACCOUNT: "Ein Konto der Buchung fehlt im Kontenplan oder ist archiviert",
  MISSING_TAX_ACCOUNT: "Steuer- oder Skontokonto fehlt im Kontenplan",
  MANUAL_REQUIRED: "Nicht automatisch buchbar, von Hand buchen",
  DEPENDENCY: "Wartet auf die Buchung eines anderen Vorgangs",
  PRE_START_INVOICE: "Bezieht sich auf eine Rechnung vor dem Buchführungsbeginn, von Hand buchen",
  FISCAL_YEAR_MISSING: "Für das Buchungsjahr ist kein Geschäftsjahr angelegt",
  IST_CREDIT_AFTER_PAYMENT: "Gutschrift nach Umbuchung der Umsatzsteuer, von Hand klären",
  DIFFERENZ: "Differenzbesteuerung wird nicht automatisch gebucht, von Hand buchen",
  INTERNAL: "Interner Fehler beim Buchen, Details im Protokoll",
  PERIOD_CLOSED: "Monat geschlossen: wieder öffnen oder im nächsten offenen Monat buchen",
  MISSING_BANK_LINK: "Bankverbindung der Zahlung fehlt, von Hand zuordnen",
  OSS_NOT_SET: "Rechnung an einen Privatkunden in der EU mit dem Steuersatz seines Landes",
  OSS_RATE_CHECK: "Rechnung an einen Privatkunden in der EU mit deutschem Steuersatz: Stimmt das?",
  BEFORE_START: "Vor dem Buchführungsbeginn, wird nicht gebucht",
  CREDIT_OFFSET: "Verrechnung mit Gutschrift, bucht über die Gutschrift",
  FOLDED_SKONTO: "Skonto, gebucht mit der zugehörigen Zahlung",
  EMPTY: "Betrag 0, keine Buchung",
  DISMISSED: "Vom Bediener verworfen, wird nicht gebucht",
};

export const POSTING_REASON_FALLBACK_TEXT = "Buchung nicht möglich";

/** Fester Grundtext eines gespeicherten Grundcodes; unbekannte Codes erhalten den Ersatztext. */
export function postingReasonText(code: string): string {
  return Object.hasOwn(POSTING_REASON_TEXT, code) ? POSTING_REASON_TEXT[code as PostingReason] : POSTING_REASON_FALLBACK_TEXT;
}

/** Obergrenze je Betrag in Cent (int4 wie Invoice.grossTotalCents; 21.474.836,47 EUR). */
export const MAX_JOURNAL_CENTS = 2_147_483_647;

/** Buchungsaufgaben je Lauf. */
export const POSTING_BATCH = 500;

/** Umgebungsvariable, mit der der Betreiber das Einschalten sperrt ("0"). */
export const ACCOUNTING_ENABLE_ENV = "ACCOUNTING_ENABLE";

/** Je Lauf und Herkunft neu geprueft gesperrte Aufgaben (Budget gegen Dauerlauf). */
export const BLOCKED_BUDGET = { INVOICE: 50, PAYMENT: 50 } as const;
/** Dasselbe fuer Einnahmen ohne eigene Rechnung (eigenes Budget, damit sie Rechnungen und Zahlungen nicht verdraengen). */
export const INCOME_BLOCKED_BUDGET = { INCOME: 50, INCOME_PAYMENT: 50 } as const;

/** Wartezeiten in Minuten bis zur erneuten Pruefung einer gesperrten Aufgabe (je Versuch). */
export const RETRY_BACKOFF_MINUTES = [15, 60, 240, 1440] as const;

/** Frist in Tagen fuer die zeitnahe Erfassung (Kasse/Zahlungen). */
export const TIMELINESS_DAYS = 10;

/** Toleranz in Cent zwischen berechneter und angegebener Steuer. */
export const TAX_TOLERANCE_CENTS = 2;

/** Bank 2.0 und Kasse. */
/** Harte Obergrenze der Autobuchung je Umsatz in Cent (500 EUR); eine Regel darf sie nie ueberschreiten. */
export const AUTO_BOOK_HARD_MAX_CENTS = 50_000;

/** Skonto wird bis zu diesem Anteil (Basispunkte, 3 %) des Rechnungsbetrags vorgeschlagen. */
export const SKONTO_SUGGEST_MAX_BP = 300;

/**
 * Belege in Fremdwährung: Abweichung zwischen offenem und gezahltem Euro-Betrag (Basispunkte), bis zu der eine Zahlung
 * vorgeschlagen (10 %) bzw. der Unterschied als Kursdifferenz gebucht wird (20 %; mehr ist eher ein falscher Kurs oder Beleg).
 */
export const FX_SUGGEST_MAX_BP = 1_000;
export const FX_DIFFERENCE_MAX_BP = 2_000;

/** Belegvorschlaege: Tage Abstand zwischen Rechnungs- und Buchungsdatum. */
export const RECEIPT_SUGGEST_DAYS = 30;

/** Hinweis auf fehlende Belege nach so vielen Tagen. */
export const RECEIPT_MISSING_NOTIFY_DAYS = 7;

/** Frist in Tagen fuer die zeitnahe Erfassung von Bankumsaetzen. */
export const BANK_TIMELINESS_DAYS = 10;

/** Kasse: Ein Kassenbuch mit Eintraegen in den letzten so vielen Tagen gilt als in Benutzung. */
export const CASH_ACTIVE_DAYS = 30;

/** Kasse: Ein letzter Eintrag, der mehr als so viele Tage zurueckliegt, ist nicht tagesaktuell. */
export const CASH_CURRENT_DAYS = 1;

/** Saldenarten aus Kontoauszuegen (OPBD Anfang, CLBD Schluss, ITBD Zwischen, CLAV verfuegbar, PRCD Vortag, ITAV Zwischen verfuegbar). */
export const BALANCE_CODES = ["OPBD", "CLBD", "ITBD", "CLAV", "PRCD", "ITAV"] as const;
export type BalanceCode = (typeof BALANCE_CODES)[number];

/**
 * Auswertung (Anlagen, EÜR, USt-VA, ZM). Die Beträge gelten auch 2027 (geprüft 2026-12-30: § 6 EStG, § 18 UStG und § 19 UStG auf
 * gesetze-im-internet.de; Vorbehalt zum Jahressteuergesetz 2026 siehe COMPLIANCE.md Abschnitt 29).
 */
/** Geringwertiges Wirtschaftsgut: Anschaffungskosten netto bis 800 EUR (§ 6 Abs. 2 S. 1 EStG), Sofortabschreibung im Anschaffungsjahr. */
export const GWG_MAX_NET_CENTS = 80_000;

/** GWG-Verzeichnis: ab Anschaffungskosten netto über 250 EUR (§ 6 Abs. 2 S. 4 EStG). */
export const GWG_REGISTER_MIN_CENTS = 25_000;

/** Sammelposten: Anschaffungskosten netto über 250 EUR (ausschließlich) bis 1.000 EUR (§ 6 Abs. 2a EStG). */
export const POOL_MIN_EXCL_CENTS = 25_000;
export const POOL_MAX_NET_CENTS = 100_000;

/** Sammelposten: gleichmäßige Auflösung über fünf Wirtschaftsjahre (§ 6 Abs. 2a EStG). */
export const POOL_YEARS = 5;

/** 10-Tage-Regel für regelmäßig wiederkehrende Einnahmen und Ausgaben: 22.12. bis 10.01. (§ 11 Abs. 1 S. 2, Abs. 2 S. 2 EStG). */
export const TEN_DAY_WINDOW = { startMonth: 12, startDay: 22, endMonth: 1, endDay: 10 } as const;

/** Umsatzsteuer-Voranmeldung: 10. Tag nach Ablauf des Voranmeldungszeitraums (§ 18 Abs. 1 UStG). */
export const VAT_DUE_DAY = 10;

/** Zusammenfassende Meldung: 25. Tag nach Ablauf des Meldezeitraums (§ 18a Abs. 1 UStG). */
export const ZM_DUE_DAY = 25;

/** Quartalsmeldung der ZM nur bis 50.000 EUR Lieferungen im Quartal (§ 18a Abs. 1 S. 2 UStG). */
export const ZM_QUARTER_LIMIT_CENTS = 5_000_000;

/** Höchstzahl der Zeilen einer ZM-Datei. */
export const ZM_MAX_LINES = 1_500;

/** Sondervorauszahlung: ein Elftel der Summe der Vorauszahlungen des Vorjahres (§ 47 Abs. 1 UStDV). */
export const SVZ_DIVISOR = 11;

/** Hinweis auf eine fällige Meldung so viele Tage vor dem Fälligkeitstag. */
export const REPORT_NOTIFY_DAYS = 7;
