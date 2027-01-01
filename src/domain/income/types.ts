/**
 * Einnahmen ohne eigene Rechnung: Arten, Status und Steuerfaelle (rein, auch fuer die Oberflaeche nutzbar).
 * Der eigene Nummernkreis bleibt unberuehrt; die fremde Rechnungsnummer ist nur gespeicherter Text.
 */
import { EU_COUNTRY_CODES, ZERO_TAX_SCHEMES, defaultCategoryForScheme } from "@/lib/tax";

export const INCOME_KINDS = ["INVOICE", "CREDIT_NOTE", "MARKETPLACE", "REFUND", "INTEREST", "GRANT", "OTHER"] as const;
export type IncomeKind = (typeof INCOME_KINDS)[number];

export const INCOME_STATUSES = ["DRAFT", "CONFIRMED", "DISCARDED"] as const;
export type IncomeStatus = (typeof INCOME_STATUSES)[number];

/** NONE = Ertrag ohne Umsatzsteuer (kein Umsatz im Sinne des UStG): Zinsen, echter Zuschuss, Erstattung. */
export const INCOME_TAX_SCHEMES = ["REGULAR", "KLEINUNTERNEHMER", "REVERSE_CHARGE", "IG_LIEFERUNG", "IG_LEISTUNG", "AUSFUHR", "NICHT_STEUERBAR", "NONE"] as const;
export type IncomeTaxScheme = (typeof INCOME_TAX_SCHEMES)[number];

/** ONLINE = ueber einen Shop oder Zahlungsdienst, kommt gesammelt aufs Konto. */
export const INCOME_PAYMENT_METHODS = ["TRANSFER", "CASH", "CARD", "SEPA", "ONLINE"] as const;
export type IncomePaymentMethod = (typeof INCOME_PAYMENT_METHODS)[number];

export const INCOME_ENTITY = "EXTERNAL_INCOME";

export const INCOME_KIND_LABEL: Readonly<Record<IncomeKind, string>> = {
  INVOICE: "Rechnung aus einem anderen Programm",
  CREDIT_NOTE: "Korrektur oder Storno einer solchen Rechnung",
  MARKETPLACE: "Verkauf über einen Onlineshop oder Marktplatz",
  REFUND: "Erstattung",
  INTEREST: "Zinsen",
  GRANT: "Zuschuss oder Förderung",
  OTHER: "Sonstige Einnahme",
};

export const INCOME_KIND_SHORT: Readonly<Record<IncomeKind, string>> = {
  INVOICE: "Rechnung",
  CREDIT_NOTE: "Korrektur",
  MARKETPLACE: "Marktplatz",
  REFUND: "Erstattung",
  INTEREST: "Zinsen",
  GRANT: "Zuschuss",
  OTHER: "Sonstiges",
};

export const INCOME_SCHEME_LABEL: Readonly<Record<IncomeTaxScheme, string>> = {
  REGULAR: "Mit Umsatzsteuer",
  KLEINUNTERNEHMER: "Kleinunternehmer (§ 19 UStG)",
  REVERSE_CHARGE: "Kunde schuldet die Steuer (§ 13b UStG)",
  IG_LIEFERUNG: "Ware an Firma im EU-Ausland",
  IG_LEISTUNG: "Dienstleistung an Firma im EU-Ausland",
  AUSFUHR: "Ware in ein Land außerhalb der EU",
  NICHT_STEUERBAR: "Dienstleistung an Firma außerhalb der EU",
  NONE: "Ohne Umsatzsteuer (kein Verkauf)",
};

/** Steuersaetze mit Umsatzsteuer in Prozent; andere Saetze gehen in „Buchungen klären“. */
export const INCOME_TAX_RATES = [19, 7, 0] as const;

export function isIncomeKind(v: string): v is IncomeKind {
  return (INCOME_KINDS as readonly string[]).includes(v);
}

/** Verkaeufe (Umsatz mit Steuerfall) gegen Ertraege, die auch ohne Umsatzsteuer moeglich sind. */
export function schemesFor(kind: IncomeKind): readonly IncomeTaxScheme[] {
  if (kind === "INTEREST") return ["NONE"];
  if (kind === "INVOICE" || kind === "CREDIT_NOTE" || kind === "MARKETPLACE") return INCOME_TAX_SCHEMES.filter((s) => s !== "NONE");
  return ["NONE", ...INCOME_TAX_SCHEMES.filter((s) => s !== "NONE")];
}

/** Zaehlt als Umsatz (Umsatzauswertung, § 19 UStG)? Ertraege ohne Leistungsaustausch nicht. */
export function countsAsRevenue(taxScheme: string | null): boolean {
  return taxScheme !== null && taxScheme !== "NONE";
}

/** Steuerkategorie (EN 16931) einer Zeile aus Steuerfall und Satz; NONE -> "O". */
export function categoryFor(scheme: IncomeTaxScheme, rate: number): string {
  if (scheme === "NONE") return "O";
  if (scheme === "REGULAR") return rate === 0 ? "Z" : "S";
  return defaultCategoryForScheme(scheme);
}

export function schemeHasTax(scheme: IncomeTaxScheme): boolean {
  return scheme !== "NONE" && !ZERO_TAX_SCHEMES.has(scheme);
}

/** Kategorie des Ertragskontos einer Einnahme ohne Umsatzsteuer. */
export function incomeCategoryKey(kind: string): "ZINSERTRAG" | "SONSTIGE_ERTRAEGE" {
  return kind === "INTEREST" ? "ZINSERTRAG" : "SONSTIGE_ERTRAEGE";
}

/** Steuerfall aus der Steuerkategorie einer E-Rechnung; null = nicht eindeutig (Bediener waehlt). */
export function schemeFromCategory(category: string | null, buyerCountry: string | null): IncomeTaxScheme | null {
  switch (category) {
    case "S":
    case "Z":
      return "REGULAR";
    case "K":
      return "IG_LIEFERUNG";
    case "G":
      return "AUSFUHR";
    case "O":
      return "NICHT_STEUERBAR";
    case "AE":
      if (buyerCountry === null) return null;
      return buyerCountry !== "DE" && EU_COUNTRY_CODES.has(buyerCountry) ? "IG_LEISTUNG" : "REVERSE_CHARGE";
    default:
      return null;
  }
}

/** Rechnungsnummer fuer den Vergleich: Grossbuchstaben und Ziffern, ohne Trenner. */
export function numberKeyOf(number: string | null | undefined): string | null {
  const t = (number ?? "").toUpperCase().replace(/[^\p{L}\p{N}]+/gu, "");
  return t === "" ? null : t.slice(0, 100);
}

/** Vorzeichen einer Einnahme in Summen: Korrekturen mindern. */
export function incomeSign(kind: string): 1 | -1 {
  return kind === "CREDIT_NOTE" ? -1 : 1;
}

export type IncomeState = "DRAFT" | "DISCARDED" | "PAID" | "PARTIAL" | "OVERDUE" | "OPEN" | "SETTLED";

/** Anzeigestatus; `today` und `dueDate` als Berliner Mitternacht. SETTLED = Korrektur (mindert den offenen Betrag des Originals). */
export function incomeState(row: { kind: string; status: string; openCents: number; settledCents: number; dueDate: Date | null }, today: Date): IncomeState {
  if (row.status === "DRAFT" || row.status === "DISCARDED") return row.status;
  if (row.kind === "CREDIT_NOTE") return "SETTLED";
  if (row.openCents <= 0) return "PAID";
  if (row.dueDate !== null && row.dueDate.getTime() < today.getTime()) return "OVERDUE";
  return row.settledCents > 0 ? "PARTIAL" : "OPEN";
}

export const INCOME_STATE_LABEL: Readonly<Record<IncomeState, string>> = {
  DRAFT: "Zu prüfen",
  DISCARDED: "Verworfen",
  PAID: "Bezahlt",
  PARTIAL: "Teilweise bezahlt",
  OVERDUE: "Überfällig",
  OPEN: "Offen",
  SETTLED: "Verrechnet",
};
