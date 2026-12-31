/**
 * Buchungsregel Zahlung zu einem Eingangsbeleg -> Journal (rein, ohne Datenbank). Fehler als `AccountingError`.
 *
 * - Zahlung: Soll Verbindlichkeiten (Betrag + Skonto, Lieferant als Snapshot), Haben Geldkonto (Betrag). Alle Zeilen
 *   gleichen die Belegbuchung aus (`settlesEntryId`), auch Geld- und Skontozeilen (Zahlungsverteilung der EÜR).
 * - Erhaltenes Skonto mindert anteilig Aufwand und Vorsteuer der Belegbuchung (Anschaffungskostenminderung, § 17 UStG):
 *   Gewicht je Kontierungszeile = ihr zahlungswirksamer Beitrag, Verteilung per `allocateProportional`, Steueranteil je Zeile
 *   `mulDivRoundHalfUp(Anteil, Steuer, Brutto)` -> Haben Aufwand netto, Haben Vorsteuer (Kz 66). § 13b/ig. Erwerb: Steuer und
 *   Vorsteuer je Paar um `mulDivRoundHalfUp(Nettoanteil, Satz, 10000)` gemindert (Soll Umsatzsteuer mit negativer
 *   Bemessungsgrundlage, Haben Vorsteuer).
 * - Beleg in Fremdwährung, mit einem anderen Euro-Betrag vollständig bezahlt: Der Unterschied steht als Kursdifferenz auf einem
 *   eigenen Konto (Ertrag/Aufwand); Aufwand und Steuer der Belegbuchung bleiben unverändert (UStAE 16.4).
 * - Kumulativ exakt: Verteilt wird stets das gesamte Skonto des Belegs (bisher gebucht + dieses); gebucht wird der
 *   Unterschied zum bereits Gebuchten (aus den ausgleichenden Zeilen der Belegbuchung, Gegenbuchungen verrechnet). Nach
 *   mehreren Skonti entspricht die Summe exakt einer einmaligen Verteilung des Gesamtskontos.
 * - EUSt-Zeile oder Gutschrift mit Skonto -> `SKONTO_NOT_ALLOWED`. Gutschrift (Erstattung vom Lieferanten): Seiten getauscht.
 *   Storno einer Zahlung = Generalumkehr im Journal-Dienst (kein eigener Plan).
 *
 * Die Belegbuchung wird über die Zeilenreihenfolge aus `incoming.ts` ausgewertet (Aufwandszeile, danach ihre Steuerzeilen,
 * am Ende die Gegenzeile).
 */
import { allocateProportional } from "@/lib/pricing/allocate";
import { mulDivRoundHalfUp } from "@/lib/money";
import { AccountingError } from "@/domain/accounting/errors";
import { MAX_JOURNAL_CENTS } from "@/domain/accounting/constants";
import { taxCodeByValue, type TaxCode } from "@/domain/accounting/tax-code/codes";
import type { JournalEntryDraft, JournalLineDraft } from "@/domain/accounting/journal/draft";
import type { JournalSide } from "@/schemas/accounting";
import { berlinDay, compact, creditSigned, debitSigned, flipLine, journalText, signedLine } from "./journal-common";
import { fxDifferenceLine, isSelfAssessed } from "./incoming";

/** Zeile einer gespeicherten Buchung (Ausschnitt). */
export interface IncomingBookedLine {
  accountNumber: number;
  side: JournalSide;
  amountCents: number;
  taxCode: string | null;
  vatKz: string | null;
  vatBaseCents: number | null;
  categoryKey: string | null;
  deductibleBasisPoints?: number;
  customerId?: string | null;
}

/** Belegbuchung im Journal: Zeilen in `lineNo`-Reihenfolge und alle Zeilen anderer Buchungen mit `settlesEntryId` = `entryId`. */
export interface IncomingBookingRef {
  entryId: string;
  /** Buchungstext der Belegbuchung („<Lieferant> <Belegnr.>“). */
  text: string;
  lines: readonly IncomingBookedLine[];
  /** Zahlungen, Skonti und deren Gegenbuchungen (heben sich auf). */
  settling: readonly IncomingBookedLine[];
}

export interface IncomingPaymentRef {
  id: string;
  amountCents: number;
  skontoCents: number;
  paidAt: Date;
  moneyAccountNumber: number;
  /** Beleg in Fremdwährung: Rest nach Betrag und Skonto (> 0 weniger gezahlt als offen, < 0 mehr) und sein Konto. */
  fxDifference?: { cents: number; accountNumber: number };
}

export interface PlanIncomingPaymentInput {
  booking: IncomingBookingRef;
  payment: IncomingPaymentRef;
  /** Belegtyp des Eingangsbelegs (CREDIT_NOTE = Erstattung vom Lieferanten). */
  docType: string;
  /** Konto Verbindlichkeiten (`PAYABLES`); die Gegenzeile der Belegbuchung muss darauf stehen (offen gebucht). */
  payablesAccount: number;
}

function fail(code: "VALIDATION" | "SKONTO_NOT_ALLOWED" | "OVERPAYMENT"): never {
  throw new AccountingError(code);
}

function isCents(v: unknown): v is number {
  return typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= MAX_JOURNAL_CENTS;
}

/** Kontierungszeile der Belegbuchung (gleiche Aufwandszeile zusammengefasst), Werte in Richtung Rechnung. */
interface BookedGroup {
  code: TaxCode;
  /** Aufwandszeile; null bei reiner Steuerzeile (EUSt). */
  expense: { accountNumber: number; categoryKey: string; deductibleBasisPoints: number | undefined; baseKz: boolean } | null;
  expenseCents: number;
  /** Vorsteuer (zahlungswirksam: 19/7 %, EUSt). */
  inputAccount: number | null;
  inputCents: number;
  /** § 13b/ig. Erwerb: Konten des Paars und Steuer. */
  pairOut: number | null;
  pairIn: number | null;
  /** Kennzahl der Soll-Seite des Paars (null: Kleinunternehmer ohne Vorsteuerabzug). */
  pairInKz: string | null;
  pairCents: number;
}

interface ParsedBooking {
  groups: BookedGroup[];
  counter: IncomingBookedLine;
}

function sameOrSet(current: number | null, next: number): number {
  if (current !== null && current !== next) fail("VALIDATION");
  return next;
}

/**
 * Belegbuchung auswerten. `dir` = +1 für Rechnungen (Aufwand im Soll), −1 für Gutschriften. Gleiche Aufwandszeilen
 * (Konto, Kategorie, Steuerschlüssel) werden zusammengefasst; Ausgleichszeilen werden über denselben Schlüssel zugeordnet.
 */
function parseBooking(booking: IncomingBookingRef, dir: 1 | -1): ParsedBooking {
  const groups = new Map<string, BookedGroup>();
  const counters: IncomingBookedLine[] = [];
  let current: BookedGroup | null = null;
  for (const l of booking.lines) {
    if (!isCents(l.amountCents) || l.amountCents === 0) fail("VALIDATION");
    if (l.taxCode === null) {
      if (l.categoryKey !== null) fail("VALIDATION");
      counters.push(l);
      current = null;
      continue;
    }
    const code = taxCodeByValue(l.taxCode);
    if (code === null || code.side !== "IN") fail("VALIDATION");
    const v = debitSigned(l) * dir;
    if (l.categoryKey !== null) {
      const key = `${l.accountNumber}|${l.categoryKey}|${code.code}`;
      let g = groups.get(key);
      if (!g) {
        g = {
          code,
          expense: { accountNumber: l.accountNumber, categoryKey: l.categoryKey, deductibleBasisPoints: l.deductibleBasisPoints, baseKz: l.vatKz !== null },
          expenseCents: 0,
          inputAccount: null,
          inputCents: 0,
          pairOut: null,
          pairIn: null,
          pairInKz: null,
          pairCents: 0,
        };
        groups.set(key, g);
      }
      g.expenseCents += v;
      current = g;
      continue;
    }
    // Steuerzeile: gehört zur vorangehenden Aufwandszeile mit gleichem Schlüssel, sonst reine Steuerzeile (nur EUSt).
    let g: BookedGroup | null = current !== null && current.code.code === code.code ? current : null;
    if (g === null) {
      if (!code.directAmount) fail("VALIDATION");
      const key = `-|-|${code.code}`;
      g = groups.get(key) ?? null;
      if (g === null) {
        g = { code, expense: null, expenseCents: 0, inputAccount: null, inputCents: 0, pairOut: null, pairIn: null, pairInKz: null, pairCents: 0 };
        groups.set(key, g);
      }
      current = g;
    }
    const isInput = code.vatKzInput !== null && l.vatKz === String(code.vatKzInput);
    if (isSelfAssessed(code)) {
      if (l.vatKz !== kzText(code.vatKzBase)) {
        g.pairIn = sameOrSet(g.pairIn, l.accountNumber);
        g.pairInKz = l.vatKz;
      } else {
        g.pairOut = sameOrSet(g.pairOut, l.accountNumber);
        g.pairCents -= v; // Umsatzsteuer steht im Haben
      }
    } else {
      if (!isInput) fail("VALIDATION");
      g.inputAccount = sameOrSet(g.inputAccount, l.accountNumber);
      g.inputCents += v;
    }
  }
  if (counters.length !== 1) fail("VALIDATION");
  const out = [...groups.values()];
  for (const g of out) {
    if (g.expenseCents < 0 || g.inputCents < 0 || g.pairCents < 0) fail("VALIDATION");
    if (isSelfAssessed(g.code) && g.pairCents !== 0 && (g.pairOut === null || g.pairIn === null)) fail("VALIDATION");
  }
  return { groups: out, counter: counters[0] };
}

/** Zahlungswirksamer Beitrag einer Gruppe (Gewicht der Skontoverteilung). */
function weightOf(g: BookedGroup): number {
  return g.expenseCents + g.inputCents;
}

interface InputBucket {
  account: number;
  code: TaxCode;
  target: number;
  prior: number;
}

interface PairBucket {
  out: number;
  in: number;
  inKz: string | null;
  code: TaxCode;
  members: BookedGroup[];
  target: number;
  prior: number;
  targetBase: number;
  priorBase: number;
}

function kzText(n: number | null): string | null {
  return n === null ? null : String(n);
}

function isExpenseOf(l: IncomingBookedLine, g: BookedGroup): boolean {
  return g.expense !== null && l.categoryKey === g.expense.categoryKey && l.accountNumber === g.expense.accountNumber && l.taxCode === g.code.code;
}

/** Gruppe mit eigenem Paar (§ 13b/ig. Erwerb mit Steuerzeilen)? */
function hasPair(g: BookedGroup): boolean {
  return isSelfAssessed(g.code) && g.pairOut !== null && g.pairIn !== null;
}

/**
 * Skontozeilen (Richtung Rechnung: Haben Aufwand/Vorsteuer, Paar Soll Umsatzsteuer / Haben Vorsteuer), kumulativ:
 * Ziel = Verteilung des gesamten Skontos (bisher + dieses), gebucht wird Ziel − bisher Gebuchtes je Gruppe bzw. Konto.
 */
function skontoLines(parsed: ParsedBooking, settling: readonly IncomingBookedLine[], skontoCents: number, settles: string): JournalLineDraft[] {
  const { groups } = parsed;
  const priorExpense = groups.map((g) => settling.filter((l) => isExpenseOf(l, g)).reduce((s, l) => s + creditSigned(l), 0));

  const inputBuckets = new Map<string, InputBucket>();
  const pairBuckets = new Map<string, PairBucket>();
  const inputBucketOf = new Map<BookedGroup, InputBucket>();
  const pairBucketOf = new Map<BookedGroup, PairBucket>();
  for (const g of groups) {
    if (g.inputAccount !== null) {
      const inputAccount = g.inputAccount;
      const k = `${inputAccount}|${g.code.code}`;
      let b = inputBuckets.get(k);
      if (!b) {
        const prior = settling
          .filter((l) => l.categoryKey === null && l.accountNumber === inputAccount && l.taxCode === g.code.code)
          .reduce((s, l) => s + creditSigned(l), 0);
        b = { account: inputAccount, code: g.code, target: 0, prior };
        inputBuckets.set(k, b);
      }
      inputBucketOf.set(g, b);
    }
    if (hasPair(g) && g.pairOut !== null && g.pairIn !== null) {
      const out = g.pairOut;
      const inAccount = g.pairIn;
      const k = `${out}|${inAccount}|${g.code.code}`;
      let b = pairBuckets.get(k);
      if (!b) {
        const prior = settling.filter((l) => l.categoryKey === null && l.accountNumber === out && l.taxCode === g.code.code).reduce((s, l) => s + debitSigned(l), 0);
        const priorIn = settling.filter((l) => l.categoryKey === null && l.accountNumber === inAccount && l.taxCode === g.code.code).reduce((s, l) => s + creditSigned(l), 0);
        if (priorIn !== prior) fail("VALIDATION");
        b = { out, in: inAccount, inKz: g.pairInKz, code: g.code, members: [], target: 0, prior, targetBase: 0, priorBase: 0 };
        pairBuckets.set(k, b);
      }
      b.members.push(g);
      pairBucketOf.set(g, b);
    }
  }
  // Bisher geminderte Bemessungsgrundlage je Paar: an der Umsatzsteuerzeile oder (Steuer gerundet 0) an einer Aufwandszeile des Paars.
  for (const b of pairBuckets.values()) {
    const baseKz = kzText(b.code.vatKzBase);
    b.priorBase = -settling
      .filter((l) => l.taxCode === b.code.code && l.vatKz === baseKz && (l.accountNumber === b.out || b.members.some((m) => isExpenseOf(l, m))))
      .reduce((s, l) => s + (l.vatBaseCents ?? 0), 0);
  }

  const priorTotal = priorExpense.reduce((s, v) => s + v, 0) + [...inputBuckets.values()].reduce((s, b) => s + b.prior, 0);
  const weights = groups.map(weightOf);
  const totalWeight = weights.reduce((s, w) => s + w, 0);
  const cumulative = priorTotal + skontoCents;
  if (priorTotal < 0 || cumulative > totalWeight) fail("OVERPAYMENT");
  const shares = allocateProportional(cumulative, weights);

  const lines: (JournalLineDraft | null)[] = [];
  const expenseLineAt = new Map<BookedGroup, number>();
  groups.forEach((g, i) => {
    const share = shares[i];
    const w = weights[i];
    const tax = g.inputCents === 0 || w === 0 ? 0 : mulDivRoundHalfUp(share, g.inputCents, w);
    const ib = inputBucketOf.get(g);
    if (ib) ib.target += tax;
    const pb = pairBucketOf.get(g);
    if (pb) {
      pb.target += mulDivRoundHalfUp(share, g.code.rateBasisPoints, 10000);
      pb.targetBase += share;
    }
    if (g.expense === null) return;
    const delta = share - tax - priorExpense[i];
    // Aufwandszeile mit eigener Basis-Kz (§ 13b/ig. Erwerb ohne Steuerzeilen): Minderung der Basis an derselben Zeile.
    const ownBase = g.expense.baseKz && !pb && g.code.vatKzBase !== null;
    const line = signedLine(delta, true, {
      accountNumber: g.expense.accountNumber,
      taxCode: g.code.code,
      categoryKey: g.expense.categoryKey,
      deductibleBasisPoints: g.expense.deductibleBasisPoints,
      vatKz: ownBase ? kzText(g.code.vatKzBase) : null,
      vatBaseCents: ownBase ? -delta : null,
      settlesEntryId: settles,
    });
    if (line !== null) expenseLineAt.set(g, lines.length);
    lines.push(line);
  });
  for (const b of inputBuckets.values()) {
    lines.push(signedLine(b.target - b.prior, true, { accountNumber: b.account, taxCode: b.code.code, vatKz: kzText(b.code.vatKzInput), settlesEntryId: settles }));
  }
  for (const b of pairBuckets.values()) {
    const delta = b.target - b.prior;
    const baseDelta = b.targetBase - b.priorBase;
    const baseKz = kzText(b.code.vatKzBase);
    if (delta !== 0) {
      lines.push(
        signedLine(delta, false, { accountNumber: b.out, taxCode: b.code.code, vatKz: baseKz, vatBaseCents: -baseDelta, settlesEntryId: settles }),
        signedLine(delta, true, { accountNumber: b.in, taxCode: b.code.code, vatKz: b.inKz, settlesEntryId: settles }),
      );
      continue;
    }
    if (baseDelta === 0) continue;
    // Steuer gerundet 0: die Minderung der Bemessungsgrundlage trägt die erste Aufwandszeile des Paars (sonst später).
    for (const m of b.members) {
      const idx = expenseLineAt.get(m);
      const target = idx === undefined ? null : lines[idx];
      if (idx === undefined || target === null) continue;
      lines[idx] = { ...target, vatKz: baseKz, vatBaseCents: -baseDelta };
      break;
    }
  }
  return compact(lines);
}

/** Buchungstext der Zahlung. */
export function incomingPaymentText(bookingText: string, creditNote: boolean): string {
  return journalText(`${creditNote ? "Erstattung" : "Zahlung"} ${bookingText}`);
}

/** Journal-Entwurf einer Zahlung zu einem gebuchten Eingangsbeleg (Herkunft INCOMING_PAYMENT, `originId` = Zahlungs-Id). */
export function planIncomingPayment(input: PlanIncomingPaymentInput): JournalEntryDraft {
  const { booking, payment, docType } = input;
  if (!isCents(payment.amountCents) || !isCents(payment.skontoCents)) fail("VALIDATION");
  if (payment.amountCents + payment.skontoCents === 0) fail("VALIDATION");
  if (!Number.isInteger(payment.moneyAccountNumber) || payment.moneyAccountNumber < 1) fail("VALIDATION");
  if (!(payment.paidAt instanceof Date) || Number.isNaN(payment.paidAt.getTime())) fail("VALIDATION");
  const creditNote = docType === "CREDIT_NOTE";
  const parsed = parseBooking(booking, creditNote ? -1 : 1);
  const settles = booking.entryId;
  const counter = parsed.counter;
  // Nur offen gebuchte Belege (Gegenzeile Verbindlichkeiten) bekommen Zahlungen; sofort bezahlt -> keine zweite Geldbuchung.
  if (counter.accountNumber !== input.payablesAccount) fail("VALIDATION");
  // Offen = Gegenzeile − bisher ausgeglichen (Zahlungen + Skonti, Gegenbuchungen verrechnet), in Richtung Rechnung.
  const counterSigned = creditSigned(counter) * (creditNote ? -1 : 1);
  const settled = booking.settling.filter((l) => l.accountNumber === counter.accountNumber).reduce((s, l) => s + debitSigned(l), 0) * (creditNote ? -1 : 1);
  const open = counterSigned - settled;
  const fx = payment.fxDifference !== undefined && payment.fxDifference.cents !== 0 ? payment.fxDifference : null;
  const settledNow = payment.amountCents + payment.skontoCents + (fx?.cents ?? 0);
  // Die Kursdifferenz gleicht den Beleg immer vollständig aus.
  if (fx !== null && (!Number.isInteger(fx.cents) || payment.amountCents === 0 || settledNow !== open)) fail("VALIDATION");
  if (settledNow > open) fail("OVERPAYMENT");

  if (payment.skontoCents > 0) {
    if (creditNote) fail("SKONTO_NOT_ALLOWED");
    if (parsed.groups.some((g) => g.code.directAmount)) fail("SKONTO_NOT_ALLOWED");
  }
  let lines: JournalLineDraft[] = compact([
    signedLine(settledNow, false, {
      accountNumber: counter.accountNumber,
      customerId: counter.customerId ?? null,
      settlesEntryId: settles,
    }),
    signedLine(payment.amountCents, true, { accountNumber: payment.moneyAccountNumber, settlesEntryId: settles }),
  ]);
  if (fx !== null) lines.push({ ...fxDifferenceLine(fx.cents, fx.accountNumber), settlesEntryId: settles });
  if (payment.skontoCents > 0) lines = [...lines, ...skontoLines(parsed, booking.settling, payment.skontoCents, settles)];
  if (creditNote) lines = lines.map(flipLine);
  const day = berlinDay(payment.paidAt);
  return {
    origin: "INCOMING_PAYMENT",
    originId: payment.id,
    documentDate: day,
    bookingDate: day,
    text: incomingPaymentText(booking.text, creditNote),
    lines,
  };
}
