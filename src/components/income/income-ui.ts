/** Einnahmen: Texte und Rechenregeln der Maske (rein, ohne React). Geld nur als Integer-Cent. */
import { z } from "zod";
import { formatCents } from "@/lib/money";
import { fromCents, toCents } from "@/lib/editor/parse";
import { netOfGross, taxOf } from "@/lib/tax-rate";
import { INCOME_KIND_SHORT, isIncomeKind, type IncomeKind, type IncomeState, type IncomeTaxScheme } from "@/domain/income/types";

/** Anzeigestatus auf die Kennungen des gemeinsamen Status-Badges. */
export const STATE_BADGE: Readonly<Record<IncomeState, string>> = {
  DRAFT: "UNCHECKED",
  DISCARDED: "DISCARDED",
  PAID: "PAID",
  PARTIAL: "PARTIALLY_PAID",
  OVERDUE: "OVERDUE",
  OPEN: "OPEN",
  SETTLED: "SETTLED",
};

export const TAB_LABEL = { all: "Alle", draft: "Zu prüfen", open: "Offen", overdue: "Überfällig", paid: "Bezahlt", discarded: "Verworfen" } as const;

export const kindShort = (kind: string): string => (isIncomeKind(kind) ? INCOME_KIND_SHORT[kind] : kind);

export const PAY_METHOD_LABEL: Readonly<Record<string, string>> = { TRANSFER: "Überweisung", CASH: "Bar", CARD: "Karte", SEPA: "Lastschrift", ONLINE: "Shop oder Zahlungsdienst" };

export function incomeTitle(i: { kind: string; number: string | null }): string {
  return i.number ? `${kindShort(i.kind)} ${i.number}` : kindShort(i.kind);
}

export interface KindHint {
  text: string;
  link?: { href: string; label: string };
}

/** Kurze Hilfe je Art; Links nur dorthin, wo der Vorgang sonst hingehoert. */
export const KIND_HINT: Readonly<Record<IncomeKind, KindHint>> = {
  INVOICE: { text: "Eine Rechnung, die du früher oder mit einem anderen Programm geschrieben hast. Deine Rechnungsnummern hier bleiben unberührt." },
  CREDIT_NOTE: { text: "Eine Korrektur oder ein Storno zu einer Rechnung aus einem anderen Programm. Trage die Beträge ohne Minus ein." },
  MARKETPLACE: { text: "Trage den vollen Verkaufspreis ein, nicht den ausgezahlten Betrag. Die Gebühren des Marktplatzes gehören als Beleg in den Eingang.", link: { href: "/eingang", label: "Zu den Belegen" } },
  REFUND: { text: "Zum Beispiel von Versicherung oder Behörde. Schickt dir ein Lieferant eine Gutschrift, lade sie bei den Belegen hoch.", link: { href: "/eingang", label: "Zu den Belegen" } },
  INTEREST: { text: "Guthabenzinsen von der Bank. Dafür fällt keine Umsatzsteuer an." },
  GRANT: { text: "Fördergeld, für das du keine Leistung erbringst. Bekommst du es für eine Leistung, wähle den passenden Steuerfall." },
  OTHER: { text: "Du verkaufst ein Gerät, Auto oder anderes Anlagegut deiner Firma? Buche das bei den Anlagen.", link: { href: "/buchhaltung/anlagen", label: "Zu den Anlagen" } },
};

/** Vorbelegter Steuerfall; `null` = bitte selbst waehlen. */
export function defaultScheme(kind: IncomeKind, smallBusiness: boolean): IncomeTaxScheme | null {
  if (kind === "REFUND" || kind === "INTEREST" || kind === "GRANT") return "NONE";
  if (kind === "OTHER") return null;
  return smallBusiness ? "KLEINUNTERNEHMER" : "REGULAR";
}

export const isSale = (kind: IncomeKind): boolean => kind === "INVOICE" || kind === "CREDIT_NOTE" || kind === "MARKETPLACE";

export interface AmountRow {
  rate: number;
  gross: string;
  net: string;
  tax: string;
}

export const emptyRow = (rate = 19): AmountRow => ({ rate, gross: "", net: "", tax: "" });

export function rowOf(l: { taxRate: number; netCents: number; taxCents: number }): AmountRow {
  return { rate: l.taxRate, gross: fromCents(l.netCents + l.taxCents), net: fromCents(l.netCents), tax: fromCents(l.taxCents) };
}

/** Ein Betrag geaendert: die uebrigen folgen. Unlesbares bleibt stehen und wird erst beim Speichern gemeldet. */
export function editRow(row: AmountRow, field: "gross" | "net" | "tax" | "rate", value: string): AmountRow {
  if (field === "rate") {
    const rate = Number(value);
    const gross = toCents(row.gross);
    return gross === null ? { ...row, rate } : fromGross(rate, gross, row.gross);
  }
  const next = { ...row, [field]: value };
  const cents = toCents(value);
  if (cents === null) return next;
  if (field === "gross") return fromGross(row.rate, cents, value);
  if (field === "net") {
    const tax = taxOf(cents, row.rate);
    return { ...next, tax: fromCents(tax), gross: fromCents(cents + tax) };
  }
  const net = toCents(row.net);
  return net === null ? next : { ...next, gross: fromCents(net + cents) };
}

function fromGross(rate: number, gross: number, text: string): AmountRow {
  const net = netOfGross(gross, rate);
  return { rate, gross: text, net: fromCents(net), tax: fromCents(gross - net) };
}

export const rowsGross = (rows: readonly AmountRow[]): number => rows.reduce((s, r) => s + (toCents(r.net) ?? 0) + (toCents(r.tax) ?? 0), 0);

/** Zeilen als Eingabe der Domain; null, wenn ein Betrag nicht lesbar ist. Leere Zeilen fallen weg. */
export function rowsToLines(rows: readonly AmountRow[], hasTax: boolean): { taxRate: number; netCents: number; taxCents: number }[] | null {
  const out: { taxRate: number; netCents: number; taxCents: number }[] = [];
  for (const r of rows) {
    if (!hasTax) {
      if (r.gross.trim() === "") continue;
      const cents = toCents(r.gross);
      if (cents === null || cents < 0) return null;
      out.push({ taxRate: 0, netCents: cents, taxCents: 0 });
      continue;
    }
    if (r.net.trim() === "" && r.tax.trim() === "" && r.gross.trim() === "") continue;
    const net = toCents(r.net);
    const tax = toCents(r.tax);
    if (net === null || tax === null || net < 0 || tax < 0) return null;
    out.push({ taxRate: r.rate, netCents: net, taxCents: tax });
  }
  return out;
}

export type IncomeUploadOutcome =
  | { kind: "accepted"; id: string; text: string }
  | { kind: "present"; id: string | null; text: string }
  | { kind: "rejected"; text: string };

const acceptedBody = z.object({ result: z.object({ id: z.string(), number: z.string().nullable(), buyerName: z.string().nullable(), grossCents: z.number() }) });
const errorBody = z.object({ error: z.string(), code: z.string().optional(), incomeId: z.string().nullish() });

/** Antwort von `POST /api/incomes` als Zeile der Ergebnisliste. */
export function readUploadReply(status: number, body: unknown): IncomeUploadOutcome {
  const ok = acceptedBody.safeParse(body);
  if (status === 201 && ok.success) {
    const r = ok.data.result;
    const parts = [r.number, r.buyerName, r.grossCents > 0 ? formatCents(r.grossCents) : null].filter((v): v is string => v !== null);
    return { kind: "accepted", id: r.id, text: parts.length > 0 ? parts.join(", ") : "Angaben bitte selbst eintragen" };
  }
  const err = errorBody.safeParse(body);
  if (status === 409 && err.success && err.data.code === "DUPLICATE_FILE") return { kind: "present", id: err.data.incomeId ?? null, text: "schon vorhanden" };
  return { kind: "rejected", text: err.success ? err.data.error : "Die Datei konnte nicht hochgeladen werden." };
}

export const checkAllLabel = (count: number): string => (count === 1 ? "1 Einnahme prüfen" : `${count} Einnahmen der Reihe nach prüfen`);
