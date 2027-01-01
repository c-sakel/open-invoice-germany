/**
 * Anzeigemodell des Bankabgleichs: serialisierbare Zeilen fuer die Client-Komponenten und reine Hilfsfunktionen
 * (Beschriftungen, Auswahl fuer die Sammelbestaetigung). Keine Datenbankzugriffe, keine IBAN im Klartext.
 */
import { maskIban } from "@/lib/iban";
import type { BankMatchRow, BankTransactionRow } from "@/domain/bank/list";
import { providerPayoutHint, type Suggestion } from "@/domain/bank/match";
import type { RecordedNote } from "@/domain/bank/recorded";
import type { ReturnSuggestion } from "@/domain/bank/return";
import { PAYPAL_ACCOUNT_ID } from "@/domain/bank/csv/paypal";
import { formatCents, parseDecimalInput } from "@/lib/money";
import type { BankProposal, ProposalNote } from "@/domain/accounting/bank/proposal";
import { FX_DIFFERENCE_MAX_BP } from "@/domain/accounting/constants";
import { withinFxTolerance } from "@/domain/accounting/incoming/fx-amounts";
import { taxPlainLabel } from "@/components/incoming/incoming-booking-ui";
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
  /** Nur Beleg in Fremdwaehrung: Unterschied der Zahlung zum offenen Betrag und Originalbetrag. */
  fxDifferenceCents?: number;
  original?: { currency: string; grossCents: number };
  reasons: string[];
}

/** Wie ein Umsatz hereinkam: Datei, Bank direkt (FinTS), Kontodienst oder PayPal. */
export type BankOrigin = "UPLOAD" | "FINTS" | "ONLINE" | "PAYPAL";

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
  origin?: BankOrigin;
  /** REGULAR oder OWN_RETURN (Rueckgabe einer eigenen Zahlung: nie einer Kundenrechnung zuordenbar). */
  kind?: "REGULAR" | "OWN_RETURN";
  /** Nur bei eingeschalteter Buchhaltung. */
  debitSuggestions?: DebitSuggestionView[];
  ruleSuggestion?: RuleSuggestionView | null;
  learnedSuggestion?: LearnedBankSuggestionView | null;
  /** Mit Buchhaltung alle Zuordnungen, ohne sie nur die Verbindungen mit schon eingetragenen Zahlungen. */
  assignments?: BankAssignmentView[];
  /** Offener Umsatz, dessen Zahlung der Onlineshop oder ein Zahlungsanbieter schon eingetragen hat. */
  recorded?: RecordedNote | null;
  /** Der eine Vorschlag zum Uebernehmen (auch ohne Buchhaltung: Kundenrechnung). */
  proposal?: BankProposal | null;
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
  ORDER_NUMBER: "Bestellnummer im Verwendungszweck",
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
  ACCOUNT_WITHOUT_IBAN: `PayPal hat keine IBAN. Das Konto läuft hier unter der Kennung ${PAYPAL_ACCOUNT_ID}. Mit Buchhaltung: Trag sie einmal in den Einstellungen unter Geldkonten beim PayPal-Konto als IBAN ein, sonst wird nichts gebucht.`,
  IMPACT_UNKNOWN: "Die Datei nennt nicht, ob ein Vorgang das Guthaben ändert. Bitte prüfe die Umsätze. Am besten lädst du bei PayPal den Bericht mit der Spalte „Auswirkung auf Guthaben“ herunter.",
  DATE_ORDER_ASSUMED: "Tag und Monat sind in dieser Datei nicht eindeutig (z. B. 03/04). Wir lesen zuerst den Tag. Bitte prüfe die Daten unten.",
  UNKNOWN_ACCOUNT: "Das Konto der Datei ist bisher nicht bekannt. Bitte prüfen, ob es das richtige Geschäftskonto ist.",
  MULTIPLE_ACCOUNTS: "Die Datei enthält mehrere Konten.",
  NOTHING_NEW: "Die Datei enthält keine neuen Umsätze.",
  NON_EUR: "Die Datei enthält Umsätze in Fremdwährung. Sie werden nur mit Rechnungen in derselben Währung zugeordnet.",
  RETURNS: "Die Datei enthält Rückbuchungen. Sie werden als „Rückbuchung prüfen“ geführt und nie als Zahlung gebucht.",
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
  FX: "Betrag passt bis auf die Kursdifferenz",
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
  INCOME_PAYMENT: "Zahlung auf Einnahme",
  RECORDED: "Schon eingetragen",
};

export function assignTargetLabel(target: string): string {
  return Object.hasOwn(ASSIGN_TARGET_LABELS, target) ? ASSIGN_TARGET_LABELS[target]! : "Sonstige Zuordnung";
}

/** Arten einer Zeile im Zuordnungsdialog (Kundenrechnungen laufen ueber den eigenen Dialog „Rechnung zuordnen“). */
export const ASSIGN_LINE_KINDS = ["RECEIPT", "CATEGORY", "PRIVATE", "TAX", "TRANSFER", "CASH"] as const;
export type AssignLineKind = (typeof ASSIGN_LINE_KINDS)[number];

/** Antworten auf „Wofür war die Zahlung?“: Titel und ein erklaerender Satz je Richtung des Umsatzes. */
export const ASSIGN_KIND_TEXT: Record<AssignLineKind, { label: string; out: string; in: string }> = {
  RECEIPT: { label: "Beleg vorhanden", out: "Rechnung oder Quittung auswählen, hochladen oder fotografieren", in: "Gutschrift eines Lieferanten auswählen oder hochladen" },
  CATEGORY: { label: "Kategorie ohne Beleg", out: "Zum Beispiel Bankgebühren oder Versicherung", in: "Zum Beispiel Zinsen oder andere Einnahmen" },
  PRIVATE: { label: "Privat", out: "Privat ausgegeben oder entnommen", in: "Privates Geld eingezahlt" },
  TAX: { label: "Steuer", out: "Zahlung an das Finanzamt", in: "Erstattung vom Finanzamt" },
  TRANSFER: { label: "Zwischen eigenen Konten", out: "Geld auf ein anderes eigenes Konto überwiesen", in: "Geld von einem anderen eigenen Konto erhalten" },
  CASH: { label: "Barkasse", out: "Bargeld für die Kasse abgehoben", in: "Bargeld aus der Kasse eingezahlt" },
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
  /** Beleg in Fremdwaehrung: offener Euro-Betrag; weicht die Zahlung ab, ist der Unterschied auf Wunsch Kursdifferenz. */
  fxOpenCents?: number;
  fxSettled?: boolean;
  categoryKey?: string;
  taxCode?: string;
  counterpartTransactionId?: string;
  cashBookId?: string;
}

/** Kursdifferenz einer Belegzeile (offen minus Zahlung und Skonto); 0 = keine oder zu gross fuer eine Kursdifferenz. */
export function fxGapCents(d: AssignLineDraft): number {
  const paid = parseDecimalInput(d.amountInput, 2);
  if (d.fxOpenCents === undefined || paid === null) return 0;
  const settled = paid + (parseDecimalInput(d.skontoInput ?? "", 2) ?? 0);
  return withinFxTolerance(d.fxOpenCents, settled, FX_DIFFERENCE_MAX_BP) ? d.fxOpenCents - settled : 0;
}

/** Eine Entwurfszeile in die Eingabe der Domain; Betrag ueber `parseDecimalInput` (nie `parseFloat`). */
export function draftToLine(d: AssignLineDraft): { ok: true; line: BankAssignmentLineInput; cents: number } | { ok: false; error: string } {
  const cents = parseDecimalInput(d.amountInput, 2);
  if (cents === null || cents <= 0) return { ok: false, error: "Bitte einen Betrag größer 0 eingeben." };
  if (d.kind === "RECEIPT") {
    if (!d.incomingInvoiceId || !d.receiptTarget) return { ok: false, error: "Bitte einen Beleg wählen." };
    const fx = d.fxSettled && fxGapCents(d) !== 0 ? { fxSettled: true } : {};
    if (d.receiptTarget === "INCOMING_PAID") return { ok: true, cents, line: { target: "INCOMING_PAID", incomingInvoiceId: d.incomingInvoiceId, amountCents: cents, ...fx } };
    const skonto = d.skontoInput && d.skontoInput.trim() !== "" ? parseDecimalInput(d.skontoInput, 2) : 0;
    if (skonto === null || skonto < 0) return { ok: false, error: "Ungültiger Skonto-Betrag." };
    return { ok: true, cents, line: { target: "INCOMING_PAYMENT", incomingInvoiceId: d.incomingInvoiceId, amountCents: cents, skontoCents: skonto, ...fx } };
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
  NON_EUR: "Umsätze in fremder Währung (CSV nur in Euro)",
  NO_BALANCE_EFFECT: "Vorgänge ohne Auswirkung auf das Guthaben (z. B. Vormerkungen)",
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

/** Offen, teilweise zugeordnet: laesst sich zuordnen. */
export function isOpenRow(row: Pick<BankRowView, "status">): boolean {
  return row.status === "OPEN" || row.status === "PARTIAL";
}

/** Was gebucht wuerde, in einem Satzteil: „Kategorie Bürobedarf, 19 % Umsatzsteuer“, „Rechnung RE-123 von Muster GmbH“. */
export function proposalText(p: BankProposal, currency: string): string {
  if (p.kind === "INVOICE") {
    const numbers = p.invoices.map((i) => i.number).join(", ");
    const customers = [...new Set(p.invoices.flatMap((i) => i.customerName ?? []))];
    return `${p.invoices.length === 1 ? "Rechnung" : "Rechnungen"} ${numbers}${customers.length === 1 ? ` von ${customers[0]}` : ""}${p.invoices.some((i) => i.applySkonto) ? " mit Skonto-Abzug" : ""}`;
  }
  if (p.kind === "INCOME") {
    const numbers = p.incomes.flatMap((i) => (i.number === null ? [] : [i.number])).join(", ");
    return numbers === "" ? "Einnahme ohne Rechnungsnummer" : `${p.incomes.length === 1 ? "Hochgeladene Rechnung" : "Hochgeladene Rechnungen"} ${numbers}`;
  }
  if (p.kind === "CATEGORY") return `Kategorie ${withTax(p.categoryName, p.taxCode)}`;
  const number = p.number === null ? "" : ` ${p.number}`;
  return `Beleg${number} von ${p.supplierName ?? "unbekanntem Lieferanten"}${p.skontoCents > 0 ? ` mit ${formatCents(p.skontoCents, currency)} Skonto` : ""}${p.fxDifferenceCents ? ` mit ${formatCents(Math.abs(p.fxDifferenceCents), currency)} Kursdifferenz` : ""}`;
}

/** „Bankgebühren, ohne Vorsteuer“ */
export const withTax = (name: string, taxCode: string | null): string => (taxCode === null ? name : `${name}, ${taxPlainLabel(taxCode).replace(/^Ohne/, "ohne")}`);

/** Warum dieser Vorschlag, und bei ungebuchten Belegen womit der Beleg gebucht wird. */
export function proposalReason(p: BankProposal): string {
  if (p.kind === "INVOICE" || p.kind === "INCOME") return p.reasons.map(reasonLabel).join(", ");
  if (p.kind === "CATEGORY") return p.source === "RULE" ? `Regel „${p.ruleName}“` : (p.reason ?? "").replace(/^w/, "W");
  const reasons = p.reasons.map(incomingReasonLabel).join(", ");
  if (p.booked) return reasons;
  if (!p.acceptable) return `${reasons}. Der Beleg ist noch nicht gebucht`;
  return `${reasons}. Wird gebucht als ${p.categories.map((c) => withTax(c.name, c.taxCode)).join(" und ")}`;
}

export const PROPOSAL_NOTE_LABELS: Record<ProposalNote, string> = {
  RECEIPT_MISSING: "Beleg fehlt noch",
  MONTH_CLOSED: "Monat ist abgeschlossen",
};

/** Bezeichnung des Formats im Importergebnis; CAMT nennt seine Schemaversion. */
const CSV_FORMAT_LABELS: Record<string, string> = {
  "sparkasse-camt": "Sparkasse", "sparkasse-mt940": "Sparkasse", volksbank: "Volksbank", dkb: "DKB", ing: "ING", commerzbank: "Commerzbank", "deutsche-bank": "Deutsche Bank",
  n26: "N26", paypal: "PayPal", qonto: "Qonto", moneymoney: "MoneyMoney", manuell: "von Hand zugeordnet",
};
export function importFormatLabel(format: string, version: string): string {
  if (format !== "CSV") return `${format} ${version}`;
  return CSV_FORMAT_LABELS[version] ? `CSV (${CSV_FORMAT_LABELS[version]})` : "CSV";
}

/** Nur sichere, uebernehmbare Vorschlaege lassen sich gesammelt uebernehmen. */
export function selectable(row: BankRowView): boolean {
  return isOpenRow(row) && row.proposal?.level === "SURE" && row.proposal.acceptable;
}

/** Vorausgewaehlt nur, wenn danach nichts mehr zu tun bleibt. */
export function preselected(row: BankRowView): boolean {
  return selectable(row) && row.proposal!.notes.length === 0;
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

export function bankOrigin(raw: string): BankOrigin {
  return raw === "FINTS" || raw === "ONLINE" || raw === "PAYPAL" ? raw : "UPLOAD";
}

/** Beschriftung der Herkunft eines Umsatzes; Datei-Uploads bleiben unbeschriftet. */
export function originBadge(origin: BankRowView["origin"]): string | null {
  return origin === "FINTS" || origin === "ONLINE" ? "Kontoabruf" : origin === "PAYPAL" ? "PayPal" : null;
}

/** Name der Gegenseite; PayPal nennt bei eigenen Bewegungen (Abhebung, Umrechnung) keinen. */
export function counterpartyLabel(row: Pick<BankRowView, "counterpartyName" | "origin">): string {
  return row.counterpartyName ?? (row.origin === "PAYPAL" ? "PayPal" : "Unbekannt");
}
