/**
 * Anzeigemodell des Bankabgleichs: serialisierbare Zeilen fuer die Client-Komponenten und reine Hilfsfunktionen
 * (Beschriftungen, Auswahl fuer die Sammelbestaetigung). Keine Datenbankzugriffe, keine IBAN im Klartext.
 */
import { maskIban } from "@/lib/iban";
import type { BankMatchRow, BankTransactionRow } from "@/domain/bank/list";
import { providerPayoutHint, type Suggestion } from "@/domain/bank/match";
import type { ReturnSuggestion } from "@/domain/bank/return";
import { parseDecimalInput } from "@/lib/money";
import type { BankAssignmentLineInput } from "@/schemas/bank-accounting";

export type BankActionResult<T> = { ok: true; data: T } | { ok: false; error: string };

export interface BankMatchView {
  id: string;
  invoiceId: string;
  invoiceNumber: string | null;
  paymentId: string | null;
  amountCents: number;
  kind: string;
  refMatchId: string | null;
  reason: string | null;
  /** Zuordnung wurde per Gegenbuchung zurueckgenommen (ein UNDO-Eintrag verweist darauf). */
  undone: boolean;
}

export interface BankSuggestionView {
  allocations: Array<{ invoiceId: string; number: string; amountCents: number; applySkonto: boolean }>;
  confidence: "SICHER" | "MOEGLICH";
  reasons: string[];
  restCents: number;
}

/** Zuordnung (ASSIGN) eines Umsatzes fuer die Liste mit Ruecknahme. */
export interface BankAssignmentView {
  id: string;
  target: string;
  amountCents: number;
  categoryKey: string | null;
  categoryName: string | null;
  taxCode: string | null;
  incomingInvoiceId: string | null;
  counterpartTransactionId: string | null;
  text: string | null;
  /** Wurde per Gegenbuchung zurueckgenommen. */
  undone: boolean;
  createdAt: string;
}

/** Beleg-Vorschlag fuer einen Umsatz (Eingangsrechnung, ggf. mit Skonto). */
export interface DebitSuggestionView {
  incomingInvoiceId: string;
  target: "INCOMING_PAYMENT" | "INCOMING_PAID";
  number: string | null;
  supplierName: string | null;
  paymentCents: number;
  skontoCents: number;
  openCents: number;
  reasons: string[];
}

/** Vorschlag einer Buchungsregel (Kategorie); die Zuordnung bestaetigt immer ein Mensch. */
export interface RuleSuggestionView {
  ruleId: string;
  ruleName: string;
  categoryKey: string;
  categoryName: string;
  taxCode: string | null;
  autoBook: boolean;
}

/** Vorschlag aus frueheren Zuordnungen derselben Gegenkonto-IBAN (ohne passende Regel). */
export interface LearnedBankSuggestionView {
  categoryKey: string;
  categoryName: string;
  categoryDirection: string;
  taxCode: string | null;
  reason: string;
}

export interface BankRowView {
  id: string;
  bookingDate: string;
  amountCents: number;
  currency: string;
  direction: "CRDT" | "DBIT";
  counterpartyName: string | null;
  /** Immer maskiert. */
  counterpartyIban: string | null;
  remittance: string;
  endToEndId: string | null;
  returnReason: string | null;
  status: string;
  allocatedCents: number;
  ignoredReason: string | null;
  matches: BankMatchView[];
  suggestions: BankSuggestionView[];
  returnSuggestions: ReturnSuggestion[];
  /** Auszahlung eines Zahlungsanbieters: keine Rechnungsvorschlaege. */
  payoutHint: string | null;
  /** Herkunft des Imports: Datei-Upload oder Kontoabruf (nur gesetzt, wenn bekannt). */
  origin?: "UPLOAD" | "FINTS";
  /** REGULAR oder OWN_RETURN (Rueckgabe einer eigenen Zahlung: nie einer Kundenrechnung zuordenbar). */
  kind?: "REGULAR" | "OWN_RETURN";
  /** Nur bei eingeschalteter Buchhaltung. */
  debitSuggestions?: DebitSuggestionView[];
  ruleSuggestion?: RuleSuggestionView | null;
  learnedSuggestion?: LearnedBankSuggestionView | null;
  assignments?: BankAssignmentView[];
}

export function toBankRowView(
  row: BankTransactionRow,
  matches: BankMatchRow[],
  suggestions: Suggestion[],
  returnSuggestions: ReturnSuggestion[],
): BankRowView {
  // Zurueckgenommen = Zahlung vollstaendig durch UNDO-/Rueckbuchungs-Eintraege neutralisiert (auch Teil-Stornierungen zaehlen anteilig).
  const reversedBy = new Map<string, number>();
  for (const m of matches) {
    if ((m.kind === "UNDO" || m.kind === "REVERSAL") && m.refMatchId) reversedBy.set(m.refMatchId, (reversedBy.get(m.refMatchId) ?? 0) + m.amountCents);
  }
  return {
    id: row.id,
    bookingDate: row.bookingDate.toISOString(),
    amountCents: row.amountCents,
    currency: row.currency,
    direction: row.direction === "DBIT" ? "DBIT" : "CRDT",
    counterpartyName: row.counterpartyName,
    counterpartyIban: row.counterpartyIban ? maskIban(row.counterpartyIban) : null,
    remittance: row.remittance,
    endToEndId: row.endToEndId,
    returnReason: row.returnReason,
    status: row.status,
    allocatedCents: row.allocatedCents,
    ignoredReason: row.ignoredReason,
    matches: matches.map((m) => ({
      id: m.id,
      invoiceId: m.invoiceId,
      invoiceNumber: m.invoice.number,
      paymentId: m.paymentId,
      amountCents: m.amountCents,
      kind: m.kind,
      refMatchId: m.refMatchId,
      reason: m.reason,
      undone: m.kind === "PAYMENT" && (reversedBy.get(m.id) ?? 0) >= m.amountCents,
    })),
    suggestions: suggestions.map((s) => ({ allocations: s.allocations, confidence: s.confidence, reasons: s.reasons, restCents: s.restCents })),
    returnSuggestions,
    payoutHint: row.direction === "CRDT" ? providerPayoutHint(row) : null,
  };
}

export const REASON_LABELS: Record<string, string> = {
  NUMBER: "Rechnungsnummer im Verwendungszweck",
  NUMBER_DIGITS: "Rechnungsnummer (Ziffern) im Verwendungszweck",
  AMOUNT: "Betrag passt",
  SKONTO: "Skonto",
  IBAN_HINT: "Bekanntes Gegenkonto",
  MANDATE_IBAN: "Konto des Lastschrift-Mandats",
  NAME: "Name passt",
  SPLIT: "Sammelzahlung mehrerer Rechnungen",
};

export const RETURN_REASON_LABELS: Record<ReturnSuggestion["reason"], string> = {
  SAME_E2E: "gleiche Ende-zu-Ende-Referenz",
  NUMBER: "Rechnungsnummer im Verwendungszweck",
};

export const IMPORT_WARNING_LABELS: Record<string, string> = {
  UNKNOWN_ACCOUNT: "Das Konto der Datei ist bisher nicht bekannt. Bitte prüfen, ob es das richtige Geschäftskonto ist.",
  MULTIPLE_ACCOUNTS: "Die Datei enthält mehrere Konten.",
  NOTHING_NEW: "Die Datei enthält keine neuen Umsätze.",
  NON_EUR: "Die Datei enthält Umsätze in Fremdwährung. Sie werden nur mit Rechnungen in derselben Währung zugeordnet.",
  RETURNS: "Die Datei enthält Rückbuchungen. Sie werden als „Rückbuchung – prüfen“ geführt und nie als Zahlung gebucht.",
  BATCH_MERGED: "Mindestens eine Sammelbuchung wurde als ein Umsatz mit dem gebuchten Betrag übernommen, weil ihre Einzelposten zusammen einen anderen Betrag ergeben (z. B. Entgelt, fremde Währung oder fehlende Vorzeichen). Die Verwendungszwecke stehen gemeinsam an diesem Umsatz (gekürzt auf 500 Zeichen).",
  DOUBTFUL_SKIPPED: "Umsätze mit gleichem Tag, Betrag und Zweck wie ein vorhandener wurden als bereits bekannt übersprungen, obwohl die Gegenpartei keine sichere Aussage zulässt. Bitte die Liste unten prüfen.",
  DOUBTFUL_IMPORTED: "Neue Umsätze ähneln einem vorhandenen (mögliche Dublette). Bitte die Liste unten prüfen.",
  BALANCE_OUT_OF_RANGE: "Die Datei enthält Kontosalden außerhalb des zulässigen Bereichs. Diese Salden wurden verworfen und fehlen im Saldo-Abgleich.",
};

/** Hinweis, wenn ein Bankkonto kein Geldkonto hat (Zahlungen warten unter „Buchungen klären“). */
export const MISSING_BANK_LINK_TEXT =
  "Für dieses Bankkonto ist kein Geldkonto hinterlegt. Zahlungen und Zuordnungen dieses Kontos werden nicht gebucht (Bankverbindung der Zahlung fehlt), bis in den Einstellungen unter Geldkonten die IBAN eingetragen ist.";

/** Fester Hinweis der Buchhaltungsseiten. */
export const BANK_DISCLAIMER = "Vorerfassung, verbindlich ist die Buchführung der Kanzlei.";

export const INCOMING_REASON_LABELS: Record<string, string> = {
  NUMBER: "Belegnummer im Verwendungszweck",
  IBAN: "Bekanntes Konto des Lieferanten",
  AMOUNT: "Betrag passt",
  SKONTO: "Betrag passt mit Skonto",
  NAME: "Name passt",
  DATE_FAR: "Belegdatum weit entfernt",
};

export function incomingReasonLabel(code: string): string {
  return Object.hasOwn(INCOMING_REASON_LABELS, code) ? INCOMING_REASON_LABELS[code]! : "Weiterer Hinweis";
}

export const ASSIGN_TARGET_LABELS: Record<string, string> = {
  INCOMING_PAYMENT: "Zahlung auf Beleg",
  INCOMING_PAID: "Beleg bezahlt gebucht",
  CATEGORY: "Kategorie",
  CASH: "Kasse",
};

export function assignTargetLabel(target: string): string {
  return Object.hasOwn(ASSIGN_TARGET_LABELS, target) ? ASSIGN_TARGET_LABELS[target]! : "Sonstige Zuordnung";
}

/** Arten einer Zeile im Zuordnungsdialog (Rechnungen laufen ueber „Rechnung zuordnen“). */
export const ASSIGN_LINE_KINDS = ["RECEIPT", "CATEGORY", "PRIVATE", "TAX", "TRANSFER", "CASH"] as const;
export type AssignLineKind = (typeof ASSIGN_LINE_KINDS)[number];

export const ASSIGN_LINE_KIND_LABELS: Record<AssignLineKind, string> = {
  RECEIPT: "Beleg (Eingangsrechnung)",
  CATEGORY: "Kategorie",
  PRIVATE: "Privat",
  TAX: "Steuer",
  TRANSFER: "Umbuchung (Gegenumsatz)",
  CASH: "Kasse",
};

/** Kategorie-Richtungen je Zeilenart (Kategorie: Einnahme/Ausgabe/Anlagenkauf, sonst die gleichnamige Richtung). */
export function categoryDirectionsFor(kind: AssignLineKind): readonly string[] {
  if (kind === "CATEGORY") return ["INCOME", "EXPENSE", "ASSET"];
  if (kind === "PRIVATE") return ["PRIVATE"];
  if (kind === "TAX") return ["TAX"];
  if (kind === "TRANSFER") return ["TRANSFER"];
  return [];
}

/** Zeilenart zur Richtung einer Kategorie (Umkehrung von `categoryDirectionsFor`). */
export function assignKindForDirection(direction: string): AssignLineKind {
  return ASSIGN_LINE_KINDS.find((k) => categoryDirectionsFor(k).includes(direction)) ?? "CATEGORY";
}

/** Zeilen, die fuer einen Umsatz in Frage kommen (Rueckgabe eigener Zahlung: nur Umbuchung/Kategorie der Art Umbuchung). */
export function assignKindsFor(row: Pick<BankRowView, "kind">): AssignLineKind[] {
  return row.kind === "OWN_RETURN" ? ["TRANSFER"] : [...ASSIGN_LINE_KINDS];
}

export interface AssignLineDraft {
  key: string;
  kind: AssignLineKind;
  amountInput: string;
  incomingInvoiceId?: string;
  receiptTarget?: "INCOMING_PAYMENT" | "INCOMING_PAID";
  skontoInput?: string;
  categoryKey?: string;
  taxCode?: string;
  counterpartTransactionId?: string;
  cashBookId?: string;
}

/** Eine Entwurfszeile in die Eingabe der Domain; Betrag ueber `parseDecimalInput` (nie `parseFloat`). */
export function draftToLine(d: AssignLineDraft): { ok: true; line: BankAssignmentLineInput; cents: number } | { ok: false; error: string } {
  const cents = parseDecimalInput(d.amountInput, 2);
  if (cents === null || cents <= 0) return { ok: false, error: "Bitte einen Betrag größer 0 eingeben." };
  if (d.kind === "RECEIPT") {
    if (!d.incomingInvoiceId || !d.receiptTarget) return { ok: false, error: "Bitte einen Beleg wählen." };
    if (d.receiptTarget === "INCOMING_PAID") return { ok: true, cents, line: { target: "INCOMING_PAID", incomingInvoiceId: d.incomingInvoiceId, amountCents: cents } };
    const skonto = d.skontoInput && d.skontoInput.trim() !== "" ? parseDecimalInput(d.skontoInput, 2) : 0;
    if (skonto === null || skonto < 0) return { ok: false, error: "Ungültiger Skonto-Betrag." };
    return { ok: true, cents, line: { target: "INCOMING_PAYMENT", incomingInvoiceId: d.incomingInvoiceId, amountCents: cents, skontoCents: skonto } };
  }
  if (d.kind === "CASH") {
    if (!d.cashBookId) return { ok: false, error: "Bitte ein Kassenbuch wählen." };
    return { ok: true, cents, line: { target: "CASH", cashBookId: d.cashBookId, amountCents: cents } };
  }
  if (!d.categoryKey) return { ok: false, error: "Bitte eine Kategorie wählen." };
  return {
    ok: true,
    cents,
    line: {
      target: "CATEGORY",
      categoryKey: d.categoryKey,
      amountCents: cents,
      ...(d.taxCode ? { taxCode: d.taxCode as Extract<BankAssignmentLineInput, { target: "CATEGORY" }>["taxCode"] } : {}),
      ...(d.kind === "TRANSFER" && d.counterpartTransactionId ? { counterpartTransactionId: d.counterpartTransactionId } : {}),
    },
  };
}

/** Rest nach den Zeilen (kann negativ sein = Ueberzuordnung); ungueltige Betraege zaehlen 0. */
export function restAfter(rest: number, drafts: readonly AssignLineDraft[]): number {
  return rest - drafts.reduce((s, d) => s + Math.max(0, parseDecimalInput(d.amountInput, 2) ?? 0), 0);
}

export const SKIPPED_REASON_LABELS: Record<string, string> = {
  NOT_BOOKED: "nicht gebuchte Umsätze",
  OUTGOING: "Belastungen (werden nicht gespeichert)",
  RETURN_OF_OUTGOING: "Rückbuchungen zu eigenen Belastungen",
  ZERO_AMOUNT: "Umsätze ohne Betrag",
};

export function skippedReasonLabel(code: string): string {
  return SKIPPED_REASON_LABELS[code] ?? code;
}

export function reasonLabel(code: string): string {
  return REASON_LABELS[code] ?? code;
}

/** Offener Betrag des Umsatzes (nie negativ). */
export function restCents(row: Pick<BankRowView, "amountCents" | "allocatedCents">): number {
  return Math.max(0, row.amountCents - row.allocatedCents);
}

/** Der eine eindeutige Vorschlag (genau ein SICHER-Vorschlag, ohne Skonto-Abzug) eines offenen Umsatzes, sonst `null`. */
function uniqueSure(row: BankRowView): BankSuggestionView | null {
  if (row.status !== "OPEN" || row.direction !== "CRDT") return null;
  const sure = row.suggestions.filter((s) => s.confidence === "SICHER");
  if (sure.length !== 1) return null;
  return sure[0]!.allocations.some((a) => a.applySkonto) ? null : sure[0]!;
}

/** Umsaetze der Seite fuer die Sammelbestaetigung. Rueckbuchungen (RETURN) und Skonto-Faelle sind nie dabei. */
export function bulkEligibleIds(rows: BankRowView[]): string[] {
  return rows.filter((r) => uniqueSure(r) !== null).map((r) => r.id);
}

/** Eindeutige Vorschlaege, die nur mit Skonto-Abzug passen; sie muessen einzeln bestaetigt werden. */
export function skontoOnlyCount(rows: BankRowView[]): number {
  return rows.filter((r) => {
    if (r.status !== "OPEN" || r.direction !== "CRDT") return false;
    const sure = r.suggestions.filter((s) => s.confidence === "SICHER");
    return sure.length === 1 && sure[0]!.allocations.some((a) => a.applySkonto);
  }).length;
}

/** Summe der Zuordnungszeilen ueberschreitet den freien Betrag (Hinweis im Dialog; der Server prueft erneut). */
export function exceedsRest(allocationCents: number[], rest: number): boolean {
  return allocationCents.reduce((s, c) => s + c, 0) > rest;
}

/** Hinweise nach einer Gegenbuchung: Rueckgabegebuehr (wird nie gebucht) und Teil-Gegenbuchung. */
export function describeReturnResult(r: { feeCents: number; partial: boolean }, currency: string, formatter: (cents: number, currency: string) => string): string[] {
  const out = ["Gegenbuchung gebucht."];
  if (r.partial) out.push("Nur ein Teil der Zahlung wurde gegengebucht: Die Rückbuchung war kleiner als der Rest der Zahlung.");
  if (r.feeCents > 0) out.push(`Rückgabegebühr der Bank: ${formatter(r.feeCents, currency)} (wird nicht gebucht).`);
  return out;
}

/** Beschriftung der Herkunft eines Umsatzes; Datei-Uploads bleiben unbeschriftet. */
export function originBadge(origin: BankRowView["origin"]): string | null {
  return origin === "FINTS" ? "Kontoabruf" : null;
}
