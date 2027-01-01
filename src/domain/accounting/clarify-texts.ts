/**
 * "Buchungen klären": Grundtext, Hinweis und erlaubte Klär-Aktionen je Grundcode (rein, ohne Datenbank).
 * Grundtexte kommen ausschließlich aus `POSTING_REASON_TEXT`; Hinweise sind feste Sätze ohne Belegdaten, Beträge oder Nummern.
 * Gemeinsame Quelle für Liste, Aktionen, REST, MCP und Oberfläche.
 */
import { POSTING_REASON, POSTING_REASON_FALLBACK_TEXT, POSTING_REASON_TEXT, type PostingBlockedReason } from "./constants";

export const CLARIFY_ACTIONS = [
  "RETRY",
  "ADD_ACCOUNT",
  "BOOK_NEXT_OPEN_MONTH",
  "RESOLVE_MANUALLY",
  "PREVIEW_IST_CREDIT",
  "CONFIRM_IST_CREDIT",
  "DISMISS",
  "SET_OSS",
  "DECIDE_OSS",
] as const;
export type ClarifyAction = (typeof CLARIFY_ACTIONS)[number];

export const CLARIFY_ACTION_LABEL: Readonly<Record<ClarifyAction, string>> = {
  RETRY: "Erneut versuchen",
  ADD_ACCOUNT: "Konto nachtragen",
  BOOK_NEXT_OPEN_MONTH: "Im nächsten offenen Monat buchen",
  RESOLVE_MANUALLY: "Von Hand buchen",
  PREVIEW_IST_CREDIT: "Buchung der Gutschrift ansehen",
  CONFIRM_IST_CREDIT: "Buchung der Gutschrift bestätigen",
  DISMISS: "Erledigen ohne Buchung",
  SET_OSS: "One-Stop-Shop einstellen",
  DECIDE_OSS: "Steuer bestätigen",
};

/** Gründe, bei denen von Hand gebucht oder ohne Buchung erledigt werden darf. */
export const MANUAL_RESOLVE_REASONS = ["MANUAL_REQUIRED", "DIFFERENZ", "PRE_START_INVOICE", "IST_CREDIT_AFTER_PAYMENT", "OSS_NOT_SET"] as const satisfies readonly PostingBlockedReason[];

/** Gründe, bei denen ohne Buchung erledigt werden darf (zusätzlich DEPENDENCY, sobald der andere Vorgang erledigt ist). */
export const DISMISS_REASONS = [...MANUAL_RESOLVE_REASONS, "DEPENDENCY"] as const satisfies readonly PostingBlockedReason[];

/** Gründe, die ein nachgetragenes Konto auflöst (alle betroffenen Aufgaben werden wieder offen). */
export const ADD_ACCOUNT_RELEASE_REASONS = ["MISSING_MAPPING", "UNKNOWN_ACCOUNT", "MISSING_TAX_ACCOUNT", "FISCAL_YEAR_MISSING"] as const satisfies readonly PostingBlockedReason[];

export interface ClarifyGuide {
  /** Fester Grundtext (aus `POSTING_REASON_TEXT`). */
  text: string;
  /** Fester Hinweis, was zu tun ist. */
  hint: string;
  actions: readonly ClarifyAction[];
}

const GUIDE: Readonly<Record<PostingBlockedReason, { hint: string; actions: readonly ClarifyAction[] }>> = {
  MISSING_MAPPING: {
    hint: "Steht oben eine Frage zu Rechnungen ohne Umsatzsteuer, beantworte sie. Sonst die Zuordnung unter „Einstellungen, DATEV“ ergänzen; danach bucht das Programm von selbst.",
    actions: ["ADD_ACCOUNT", "RETRY"],
  },
  MAPPING_UNCONFIRMED: {
    hint: "Der nächste Lauf bucht diesen Vorgang von selbst. „Erneut versuchen“ geht auch sofort.",
    actions: ["RETRY"],
  },
  UNKNOWN_ACCOUNT: {
    hint: "Das fehlende oder archivierte Konto nachtragen bzw. wieder aktivieren, dann erneut versuchen.",
    actions: ["ADD_ACCOUNT", "RETRY"],
  },
  MISSING_TAX_ACCOUNT: {
    hint: "Das fehlende Steuer- oder Skontokonto nachtragen, dann erneut versuchen.",
    actions: ["ADD_ACCOUNT", "RETRY"],
  },
  MANUAL_REQUIRED: {
    hint: "Der Vorgang lässt sich nicht automatisch buchen: von Hand buchen oder mit Begründung ohne Buchung erledigen.",
    actions: ["RESOLVE_MANUALLY", "DISMISS", "RETRY"],
  },
  DEPENDENCY: {
    hint: "Zuerst den anderen Vorgang buchen; danach wird dieser automatisch wieder offen. Wurde der andere Vorgang ohne Buchung erledigt, lässt sich auch dieser mit Begründung erledigen.",
    actions: ["RETRY", "DISMISS"],
  },
  PRE_START_INVOICE: {
    hint: "Die Rechnung liegt vor dem Buchführungsbeginn: von Hand buchen oder mit Begründung ohne Buchung erledigen.",
    actions: ["RESOLVE_MANUALLY", "DISMISS", "RETRY"],
  },
  FISCAL_YEAR_MISSING: {
    hint: "Das neue Geschäftsjahr legt das Programm von selbst an, mit den Einstellungen des Vorjahrs. „Erneut versuchen“ geht auch sofort.",
    actions: ["RETRY"],
  },
  IST_CREDIT_AFTER_PAYMENT: {
    hint: "Die vorgeschlagene Aufteilung der Umsatzsteuer ansehen und bestätigen, oder von Hand buchen bzw. mit Begründung ohne Buchung erledigen.",
    actions: ["PREVIEW_IST_CREDIT", "CONFIRM_IST_CREDIT", "RESOLVE_MANUALLY", "DISMISS", "RETRY"],
  },
  DIFFERENZ: {
    hint: "Differenzbesteuerung bucht das Programm nicht automatisch: von Hand buchen oder mit Begründung ohne Buchung erledigen.",
    actions: ["RESOLVE_MANUALLY", "DISMISS", "RETRY"],
  },
  INTERNAL: {
    hint: "Details stehen im Protokoll. Erneut versuchen; bleibt der Fehler, den Betreiber informieren.",
    actions: ["RETRY"],
  },
  PERIOD_CLOSED: {
    hint: "Den Monat wieder öffnen oder den Vorgang im nächsten offenen Monat buchen.",
    actions: ["BOOK_NEXT_OPEN_MONTH", "RETRY"],
  },
  MISSING_BANK_LINK: {
    hint: "In den Einstellungen unter Geldkonten dem Bankkonto der Zahlung ein Geldkonto zuordnen (IBAN eintragen), dann erneut versuchen.",
    actions: ["RETRY"],
  },
  OSS_NOT_SET: {
    hint: "Diese Steuer gehört in die Meldung für den One-Stop-Shop (OSS). Nimmst du daran teil, trage ein, seit wann. Danach bucht das Programm die Rechnung von selbst. Liegt die Leistung vor deinem Beginn, prüfe die Rechnung mit deiner Steuerberatung.",
    actions: ["SET_OSS", "RESOLVE_MANUALLY", "DISMISS", "RETRY"],
  },
  OSS_RATE_CHECK: {
    hint: "Du nutzt den One-Stop-Shop, und in diesem Land gilt normalerweise ein anderer Steuersatz. Deutsche Steuer ist richtig, wenn deine Leistung in Deutschland besteuert wird, zum Beispiel bei einer Beratung oder wenn der Kunde die Ware abholt. Ist der Satz falsch, storniere die Rechnung und schreibe sie neu. Bestätige hier trotzdem die deutsche Steuer, dann werden Rechnung und Storno gebucht.",
    actions: ["DECIDE_OSS", "RETRY"],
  },
};

const BLOCKED_SET: ReadonlySet<string> = new Set(POSTING_REASON.BLOCKED);

export function isBlockedReason(code: string): code is PostingBlockedReason {
  return BLOCKED_SET.has(code);
}

/** Grundtext, Hinweis und Aktionen eines Grundcodes; unbekannte Codes erhalten Ersatztext und nur "erneut versuchen". */
export function clarifyGuide(code: string): ClarifyGuide {
  if (!isBlockedReason(code)) return { text: POSTING_REASON_FALLBACK_TEXT, hint: "Erneut versuchen; bleibt der Fehler, den Betreiber informieren.", actions: ["RETRY"] };
  return { text: POSTING_REASON_TEXT[code], ...GUIDE[code] };
}

/** Erlaubte Aktionen einer offenen Aufgabe: gesperrt je Grund, offen (PENDING, ohne Grund) ohne Aktion. */
export function clarifyActionsFor(status: string, code: string | null): readonly ClarifyAction[] {
  if (status !== "BLOCKED" || code === null) return [];
  return clarifyGuide(code).actions;
}
