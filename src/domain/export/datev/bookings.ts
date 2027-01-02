/**
 * DATEV-Adapter der Ausgangsseite (rein, ohne Datenbank): der gemeinsame Buchungskern
 * (`@/domain/accounting/posting/outgoing`) liefert je Beleg und Zahlung einen Buchungsplan; hier entstehen daraus
 * Buchungszeilen mit fertigen Zellen des Buchungsstapels. DATEV-spezifisch bleiben Betragsbereich, Feld 40
 * (USt-IdNr.), Generalumkehr/Seite, Fremdwaehrungsangabe, Skonto-Darstellbarkeit und Formelzeichen-Warnungen.
 * Was sich nicht eindeutig abbilden laesst, wird als MANUAL gemeldet (nie geraten); fehlende Konten sind Fehler
 * (DatevIssue), die den ganzen Lauf verhindern. Geld ausschliesslich in Integer-Cent.
 */
import {
  mappedRounding,
  planOutgoingDocument,
  planOutgoingPayments,
  type DocInput,
  type MappingLookup,
  type OutgoingManual,
  type PaymentInput,
  type PostingContext,
} from "@/domain/accounting/posting/outgoing";
import type { DatevConfigSettings } from "./confirm-hash";
import { amount, belegfeld, ddmm, ddmmyyyy, startsWithFormula, text, type CellValue } from "./format";

export { docItemKey, mappingLookup, paymentItemKey } from "@/domain/accounting/posting/outgoing";
export type { DocInput, MappingLookup, PaymentInput } from "@/domain/accounting/posting/outgoing";

export interface BookingContext {
  settings: DatevConfigSettings;
  mapping: MappingLookup;
  debtorOf(customerId: string): number | null;
}

export interface BookingLine {
  account: number;
  counterAccount: number;
  side: "S" | "H";
  /** Generalumkehr (Feld 118 = "1"). */
  reversal: boolean;
  /** Betrag, immer positiv. */
  cents: number;
  buKey: string | null;
  /** Fertige Zellen des Buchungsstapels (Feldnummer -> Wert), direkt fuer `dataLine`. */
  cells: ReadonlyMap<number, CellValue>;
}

/** Wirkung der Zeile auf den Saldo des Personenkontos (Soll +, Haben -, Generalumkehr dreht das Vorzeichen). */
export function debtorDelta(line: BookingLine): number {
  const v = line.side === "S" ? line.cents : -line.cents;
  return line.reversal ? -v : v;
}

export type DatevIssueCode = "MISSING_MAPPING" | "MISSING_TRANSIT" | "MISSING_BANK" | "MISSING_BANK_LINK" | "MISSING_DEBTOR" | "AMOUNT_OUT_OF_RANGE";

export interface DatevIssue {
  code: DatevIssueCode;
  message: string;
  key?: string;
  documents?: string[];
}

export type ItemResult =
  | { key: string; status: "EXPORTED"; month: string; lines: BookingLine[]; amountCents: number; warning?: string; coveredKeys?: string[] }
  | { key: string; status: "MANUAL"; month: string; reason: string; amountCents: number; currency: string }
  | { key: string; status: "EMPTY"; month: string };

const MAX_CENTS = 999_999_999_999;

/** 123456 -> "1.234,56" (Fremdwaehrungsangabe in der Zusatzinformation). */
function formatAmountDe(cents: number): string {
  const neg = cents < 0;
  const abs = Math.abs(cents);
  const euro = String(Math.floor(abs / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  return `${neg ? "-" : ""}${euro},${String(abs % 100).padStart(2, "0")}`;
}

function formatRate(micros: number): string {
  return `${Math.floor(micros / 1_000_000)},${String(micros % 1_000_000).padStart(6, "0")}`;
}

function buildCells(c: {
  amountCents: number;
  side: "S" | "H";
  account: number;
  counterAccount: number;
  buKey: string | null;
  date: Date;
  belegfeld1: string;
  belegfeld2?: string;
  skontoCents?: number;
  bookingText: string;
  info: [string, string][];
  /** Feld 37 (KOST1); leer = ohne Kostenstelle. */
  kost1?: string | null;
  euVatId?: string;
  extra?: [string, string];
  lockBatch: boolean;
  dueDate?: Date | null;
  reversal: boolean;
}): Map<number, CellValue> {
  const m = new Map<number, CellValue>();
  m.set(1, amount(c.amountCents));
  m.set(2, c.side);
  m.set(7, c.account);
  m.set(8, c.counterAccount);
  if (c.buKey !== null) m.set(9, c.buKey);
  m.set(10, ddmm(c.date));
  m.set(11, c.belegfeld1);
  if (c.belegfeld2) m.set(12, c.belegfeld2);
  if (c.skontoCents !== undefined) m.set(13, amount(c.skontoCents));
  m.set(14, text(c.bookingText, 60));
  const infos = c.info.filter(([, v]) => v !== "").slice(0, 5);
  infos.forEach(([art, inhalt], i) => {
    m.set(21 + i * 2, text(art, 20));
    m.set(22 + i * 2, text(inhalt, 210));
  });
  if (c.kost1) m.set(37, c.kost1);
  if (c.euVatId) m.set(40, c.euVatId);
  if (c.extra) {
    m.set(48, text(c.extra[0], 20));
    m.set(49, text(c.extra[1], 210));
  }
  m.set(114, c.lockBatch ? 1 : 0);
  if (c.dueDate) m.set(117, ddmmyyyy(c.dueDate));
  if (c.reversal) m.set(118, "1");
  return m;
}

function postingContext(ctx: BookingContext): PostingContext {
  return { mapping: ctx.mapping, bank: ctx.settings.bankAccount, cash: ctx.settings.cashAccount, debtorOf: (customerId) => ctx.debtorOf(customerId), bankByIban: null, rounding: mappedRounding(ctx.mapping) };
}

function manualItem(m: OutgoingManual): ItemResult {
  return { key: m.key, status: "MANUAL", month: m.month, reason: m.reason, amountCents: m.amountCents, currency: m.currency };
}

const outOfRange = (cents: number): boolean => Math.abs(cents) > MAX_CENTS;

function amountIssue(number: string): DatevIssue {
  return { code: "AMOUNT_OUT_OF_RANGE", message: `Betrag überschreitet den DATEV-Bereich (${number})`, documents: [number] };
}

export function bookDocument(doc: DocInput, ctx: BookingContext): ItemResult | DatevIssue[] {
  const plan = planOutgoingDocument(doc, postingContext(ctx));
  switch (plan.kind) {
    case "MANUAL":
      return manualItem(plan);
    case "EMPTY":
      return { key: plan.key, status: "EMPTY", month: plan.month };
    case "ISSUES": {
      const issues: DatevIssue[] = [...plan.issues];
      if (plan.amountsEur.some(outOfRange)) issues.push(amountIssue(doc.number));
      return issues;
    }
    case "BOOK":
      break;
  }
  if ([...plan.groups.map((g) => g.grossEur), ...plan.deductions.map((d) => d.grossEur)].some(outOfRange)) return [amountIssue(doc.number)];

  const { key, month, debtor, info, totalEur } = plan;
  const manual = (reason: string): ItemResult => ({ key, status: "MANUAL", month, reason, amountCents: totalEur, currency: "EUR" });
  const belegfeld2 = plan.belegfeld2 ? belegfeld(plan.belegfeld2) : undefined;

  let warning: string | undefined;
  let euVatId: string | undefined;
  if (plan.ig) {
    if (plan.ig.vatId === null) warning = "Keine USt-IdNr. des Käufers für die innergemeinschaftliche Buchung";
    else {
      if (plan.ig.problem) return manual(`USt-IdNr. des Käufers nicht übernehmbar (${plan.ig.problem}) — von Hand buchen`);
      if (plan.ig.vatId.length > 15) return manual("USt-IdNr. des Käufers länger als 15 Zeichen (DATEV-Feld 40) — von Hand buchen");
      euVatId = plan.ig.vatId;
    }
  }

  const lines: BookingLine[] = [];
  for (const g of plan.groups) {
    const negative = g.grossEur < 0;
    const cents = Math.abs(g.grossEur);
    const reversal = negative && ctx.settings.useGeneralReversal;
    const side: "S" | "H" = negative && !ctx.settings.useGeneralReversal ? "H" : "S";
    const extra: [string, string] | undefined =
      doc.currency !== "EUR"
        ? [
            "Fremdwaehrung",
            `${doc.currency} ${formatAmountDe(g.grossDoc)}; Kurs ${formatRate(doc.fxRateMicros ?? 0)}${doc.fxRateSource ? `; ${doc.fxRateSource}` : ""}`,
          ]
        : undefined;
    lines.push({
      account: debtor,
      counterAccount: g.account,
      side,
      reversal,
      cents,
      buKey: g.buKey,
      cells: buildCells({
        amountCents: cents,
        side,
        account: debtor,
        counterAccount: g.account,
        buKey: g.buKey,
        date: doc.issueDate,
        belegfeld1: belegfeld(doc.number),
        belegfeld2,
        bookingText: plan.bookingText,
        info,
        kost1: doc.kost1,
        euVatId,
        extra,
        lockBatch: ctx.settings.lockBatch,
        dueDate: doc.dueDate,
        reversal,
      }),
    });
  }
  if (plan.rounding) {
    const { account: counterAccount, buKey } = plan.rounding;
    const cents = Math.abs(plan.rounding.cents);
    // Gutschrift/Storno wie die Erloeszeilen: Generalumkehr spiegelt die Seite der Rechnung, sonst dreht die Seite.
    const credit = doc.type === "CREDIT_NOTE";
    const reversal = credit && ctx.settings.useGeneralReversal;
    const side: "S" | "H" = plan.rounding.cents > 0 !== reversal ? "S" : "H";
    lines.push({
      account: debtor,
      counterAccount,
      side,
      reversal,
      cents,
      buKey,
      cells: buildCells({
        amountCents: cents,
        side,
        account: debtor,
        counterAccount,
        buKey,
        date: doc.issueDate,
        belegfeld1: belegfeld(doc.number),
        belegfeld2,
        bookingText: text(`Rundung ${doc.number} ${doc.buyerName}`, 60),
        info,
        lockBatch: ctx.settings.lockBatch,
        dueDate: doc.dueDate,
        reversal,
      }),
    });
  }
  for (const d of plan.deductions) {
    const cents = Math.abs(d.grossEur);
    const side: "S" | "H" = d.grossEur > 0 ? "H" : "S";
    lines.push({
      account: debtor,
      counterAccount: d.account,
      side,
      reversal: false,
      cents,
      buKey: d.buKey,
      cells: buildCells({
        amountCents: cents,
        side,
        account: debtor,
        counterAccount: d.account,
        buKey: d.buKey,
        date: doc.issueDate,
        belegfeld1: belegfeld(doc.number),
        bookingText: text(`Abzug Anzahlung ${doc.number} ${doc.buyerName}`, 60),
        info,
        kost1: doc.kost1,
        lockBatch: ctx.settings.lockBatch,
        dueDate: doc.dueDate,
        reversal: false,
      }),
    });
  }
  const result: ItemResult = { key, status: "EXPORTED", month, lines, amountCents: totalEur + (plan.rounding?.cents ?? 0) };
  if (plan.formulaName) {
    warning = `${warning ? `${warning}; ` : ""}Kundenname beginnt mit einem Formelzeichen, Apostroph vorangestellt`;
  }
  if (warning) result.warning = warning;
  return result;
}

/**
 * Zahlungen zu Buchungszeilen. Skonto-Zahlungen werden in das Skontofeld der Basiszahlung gefaltet,
 * Verrechnungen mit Gutschriften gar nicht gebucht (die Gutschrift bucht bereits auf das Personenkonto).
 * Ergebnis in Eingabereihenfolge der buchenden Zahlungen.
 */
export function bookPayments(payments: PaymentInput[], ctx: BookingContext): (ItemResult | DatevIssue[])[] {
  const out: (ItemResult | DatevIssue[])[] = [];
  // Der Kern liefert genau einen Plan je Zahlung in Eingabereihenfolge (Zuordnung ueber den Index).
  const plans = planOutgoingPayments(payments, postingContext(ctx));
  if (plans.length !== payments.length) throw new Error("Buchungskern: Anzahl der Zahlungspläne passt nicht zu den Zahlungen");
  plans.forEach((plan, i) => {
    const p = payments[i];
    switch (plan.kind) {
      case "SKIP":
        return;
      case "MANUAL":
        out.push(manualItem(plan));
        return;
      case "EMPTY":
        out.push({ key: plan.key, status: "EMPTY", month: plan.month });
        return;
      case "ISSUES": {
        const issues: DatevIssue[] = [...plan.issues];
        if (outOfRange(p.amountCents)) issues.push(amountIssue(p.invoiceNumber));
        out.push(issues);
        return;
      }
      case "BOOK":
        break;
    }
    let skontoCents: number | undefined;
    let warning: string | undefined;
    if (plan.skonto) {
      if (plan.skonto.cents >= 100) skontoCents = plan.skonto.cents;
      else warning = "Skonto unter 1,00 EUR ist im DATEV-Format nicht darstellbar; Restbetrag von Hand ausgleichen";
    }
    const { cents, debtor, money, reversal } = plan;
    if (outOfRange(cents)) {
      out.push([amountIssue(p.invoiceNumber)]);
      return;
    }
    const useGu = reversal && ctx.settings.useGeneralReversal;
    const side: "S" | "H" = reversal && !ctx.settings.useGeneralReversal ? "S" : "H";
    if (startsWithFormula(plan.ref)) warning = `${warning ? `${warning}; ` : ""}Zahlungsreferenz beginnt mit einem Formelzeichen, Apostroph vorangestellt`;
    const info: [string, string][] = [["Zahlungsquelle", plan.source], ["Referenz", plan.ref]];
    const line: BookingLine = {
      account: debtor,
      counterAccount: money.account,
      side,
      reversal: useGu,
      cents,
      buKey: money.buKey,
      cells: buildCells({
        amountCents: cents,
        side,
        account: debtor,
        counterAccount: money.account,
        buKey: money.buKey,
        date: p.paidAt,
        belegfeld1: belegfeld(p.invoiceNumber),
        skontoCents,
        bookingText: `${reversal ? "Gegenbuchung Zahlung" : "Zahlung"} ${p.invoiceNumber} ${p.buyerName}`,
        info,
        // Nur der Skonto wird auf ein Erloeskonto gebucht; die Zahlung selbst gehoert zu keiner Kostenstelle.
        kost1: skontoCents === undefined ? null : p.kost1,
        lockBatch: ctx.settings.lockBatch,
        reversal: useGu,
      }),
    };
    const item: ItemResult = { key: plan.key, status: "EXPORTED", month: plan.month, lines: [line], amountCents: cents, coveredKeys: plan.coveredKeys };
    if (warning) item.warning = warning;
    out.push(item);
  });
  return out;
}
