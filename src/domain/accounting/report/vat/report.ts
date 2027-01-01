/**
 * Werte der Umsatzsteuer-Voranmeldung je Voranmeldungszeitraum (Lesen, Vorerfassung).
 *
 * Grundlage ist allein das Journal: Summe der Kennzahl-Zeilen (`vatKz`) aller Buchungen mit Buchungsdatum im Zeitraum
 * (Berliner Kalendertage). Soll und Ist unterscheiden sich nur im Journal (bei Ist traegt erst die Umbuchung nach Zahlung
 * die Kennzahl), nicht hier.
 *
 * Je Kennzahl-Zeile (Steuerschluessel bestimmt die Rolle der Kennzahl):
 * - Kennzahl der Bemessungsgrundlage: Bemessungsgrundlage += `vatBaseCents` (vorzeichenbehaftet). Steht die Zeile auf
 *   einem Umsatzsteuerkonto (`VAT_OUT_*`), ist ihr Betrag die Steuer (Haben +, Soll −).
 * - Kennzahl der Steuer (§ 13b: 47, 85): Steuer += Betrag (Haben +, Soll −).
 * - Vorsteuer-Kennzahl (66, 61, 62, 67): Vorsteuer += Betrag (Soll +, Haben −).
 *
 * Formularwerte (USt 1 A des Formularjahrs): Bemessungsgrundlagen in vollen Euro (Cent abgeschnitten; Rundungsrichtung
 * amtlich nicht belegt, daher gekennzeichnet, Cent daneben), Steuer in Cent. Zeilen 37, 45, 48, 49 (Kz 39), 50 (Kz 83)
 * nach den Rechenregeln der Formulartabelle. Kz 39 (Sondervorauszahlung) nur bei monatlicher Voranmeldung mit
 * Dauerfristverlaengerung im Dezember. Zeile 23 (Kz 48) wird nicht ausgewiesen (Journalzeilen nach § 19 UStG tragen keine
 * Kennzahl; fester Hinweis bei Kleinunternehmer-Zeilen im Zeitraum).
 *
 * Summen nur in JavaScript (BigInt), nie in der Datenbank; Zeilen werden in Id-Bloecken gelesen. Kennzahlen, die die
 * Formulartabelle nicht kennt, werden nie geraten, sondern als Klaerposten gefuehrt.
 */
import { readTransaction } from "@/lib/db-read";
import { incomeRefs } from "@/domain/income/refs";
import type { Prisma } from "@/generated/prisma/client";
import { berlinMidnight, berlinParts } from "@/lib/berlin-time";
import { chunkIds } from "@/lib/id-filter";
import { vatPeriodQuerySchema } from "@/schemas/accounting-report";
import { AccountingError } from "../../errors";
import { readFiscalYearVat, type FiscalVatPeriod } from "../../fiscal-year";
import { taxCodeByValue } from "../../tax-code/codes";
import { LANDESFEIERTAGE_HINWEIS, periodMonths, periodRange, vatReturnDue, type ReportPeriod } from "../deadlines";
import { ustvaForms } from "../forms";
import { ROUNDING } from "../forms/sources";
import type { UstvaFormLine, UstvaLineKind } from "../forms/types";

import { REPORT_DISCLAIMER, REPORT_PARTIAL_WARNING, REPORT_TX_OPTIONS } from "../common";
import { valuesSha256 } from "../canonical";

/** Kopftexte und Lese-Transaktion aus der gemeinsamen Quelle der Berichte (`report/common.ts`). */
export { REPORT_DISCLAIMER, REPORT_PARTIAL_WARNING, REPORT_TX_OPTIONS };

export const VAT_NOTICE_CODES = [
  "IST_TIMING_UNRESOLVED",
  "KU_NOT_REPORTED",
  "DELIVERY_PERIOD_DIFFERS",
  "INVOICE_AFTER_FOLLOWING_MONTH",
  "SPECIAL_PREPAYMENT_MISSING",
  "PERIOD_BEFORE_START",
  "PERIOD_NOT_ENDED",
  "FORM_YEAR_MISSING",
  "FORM_UNVERIFIED",
  "ROUNDING_UNVERIFIED",
] as const;
export type VatNoticeCode = (typeof VAT_NOTICE_CODES)[number];

/** Feste Hinweistexte (keine Betraege, Namen oder Nummern); FORM_UNVERIFIED: Text je Formularjahr (`unverifiedNote`). */
export const VAT_NOTICE_TEXT: Readonly<Record<Exclude<VatNoticeCode, "FORM_UNVERIFIED">, string>> = {
  IST_TIMING_UNRESOLVED:
    "Ist-Versteuerung: Kz 45 und Kz 60 vorläufig nach Rechnungsdatum gemeldet; der Meldezeitpunkt ist mit der Kanzlei zu klären.",
  KU_NOT_REPORTED: "Umsätze nach § 19 UStG (Zeile 23, Kz 48) nicht ausgewiesen",
  DELIVERY_PERIOD_DIFFERS:
    "Ausführung der sonstigen Leistung liegt in einem anderen Voranmeldungszeitraum; Kz 21 ist im Zeitraum der Ausführung zu melden (§ 18b Satz 3 UStG).",
  INVOICE_AFTER_FOLLOWING_MONTH:
    "Rechnung nach Ende des auf die Lieferung folgenden Monats ausgestellt; Kz 41 ist spätestens im Voranmeldungszeitraum zu melden, in dem dieser Folgemonat endet (§ 18b Satz 2 UStG).",
  SPECIAL_PREPAYMENT_MISSING: "Die festgesetzte Sondervorauszahlung ist nicht erfasst; Zeile 49 (Kz 39) bleibt leer.",
  PERIOD_BEFORE_START: "Der Zeitraum beginnt vor dem Buchführungsbeginn; Buchungen davor fehlen.",
  PERIOD_NOT_ENDED: "Der Zeitraum ist noch nicht beendet; die Werte können sich ändern.",
  FORM_YEAR_MISSING: "Für das gewählte Formularjahr liegt keine Formulartabelle vor; Werte nur je Kennzahl.",
  ROUNDING_UNVERIFIED: "Bemessungsgrundlagen in vollen Euro (Cent abgeschnitten); die Rundungsrichtung ist amtlich nicht belegt.",
};

export interface VatNotice {
  code: VatNoticeCode;
  text: string;
  /**
   * Nur DELIVERY_PERIOD_DIFFERS (Kz 21) und INVOICE_AFTER_FOLLOWING_MONTH (Kz 41): Kennzahl, Rechnungsnummer (intern) und
   * Zeitraum, in dem zu melden ist (`JJJJ-MM` bzw. `JJJJ-Qn`): Kz 21 Zeitraum der Ausfuehrung, Kz 41 spaetester Zeitraum.
   */
  kz?: number;
  invoiceNumber?: string;
  targetPeriod?: string;
}

export const VAT_CLARIFY_CODES = ["KZ_NOT_IN_FORM", "BASE_MISSING", "KZ_ROLE_UNKNOWN"] as const;
export type VatClarifyCode = (typeof VAT_CLARIFY_CODES)[number];

export const VAT_CLARIFY_TEXT: Readonly<Record<VatClarifyCode, string>> = {
  KZ_NOT_IN_FORM: "Kennzahl nicht in der Formulartabelle, Buchung prüfen",
  BASE_MISSING: "Kennzahl der Bemessungsgrundlage ohne Bemessungsgrundlage, Buchung prüfen",
  KZ_ROLE_UNKNOWN: "Kennzahl passt nicht zum Steuerschlüssel, Buchung prüfen",
};

export interface VatClarification {
  code: VatClarifyCode;
  text: string;
  kz: number;
  journalEntryId: string;
}

export interface VatKzTotal {
  kz: number;
  /** Summe der Bemessungsgrundlagen (Cent, vorzeichenbehaftet). */
  baseCents: number;
  /** Summe der Steuer bzw. Vorsteuer (Cent, vorzeichenbehaftet). */
  taxCents: number;
}

export interface VatReturnLine {
  line: number;
  kind: UstvaLineKind;
  kz: number | null;
  taxKz: number | null;
  text: string;
  heading: string | null;
  /** Bemessungsgrundlage in Cent (null: Zeile ohne Bemessungsgrundlage). */
  baseCents: number | null;
  /** Formularwert der Bemessungsgrundlage in vollen Euro (Cent abgeschnitten). */
  baseEuro: number | null;
  /** Steuer, Vorsteuer oder berechneter Wert in Cent (null: Zeile ohne Steuerbetrag). */
  taxCents: number | null;
  /** true: Zeile wird bewusst nicht befuellt (Zeile 23, Kz 48). */
  notReported: boolean;
  note: string | null;
  verified: boolean;
}

export interface VatReturnReport {
  year: number;
  period: ReportPeriod;
  formYear: number;
  vatPeriod: Exclude<FiscalVatPeriod, "NONE">;
  permanentExtension: boolean;
  taxation: "SOLL" | "IST";
  /** Geschaeftsjahr PARTIAL: Warnkopf, nicht zur Abgabe. */
  partial: boolean;
  header: { disclaimer: string; partialWarning: string | null };
  /** Zeitraum als Berliner Kalendertage (`to` einschliesslich). */
  from: string;
  to: string;
  /** Faelligkeit (Kalendertag `JJJJ-MM-TT`, § 108 Abs. 3 AO; Landesfeiertage siehe Hinweis). */
  due: string;
  dueNote: string;
  /** Summen je Kennzahl (aufsteigend). */
  kz: VatKzTotal[];
  /** Formularzeilen des Formularjahrs; leer, wenn die Formulartabelle fehlt. */
  lines: VatReturnLine[];
  /** Zeile 49 (Kz 39) in Cent; null ohne Formulartabelle. */
  kz39Cents: number | null;
  /** Zeile 50 (Kz 83) in Cent; null ohne Formulartabelle. */
  kz83Cents: number | null;
  rounding: { base: typeof ROUNDING.vatBase; verified: boolean; note: string };
  notices: VatNotice[];
  clarifications: VatClarification[];
  /** true, solange es keinen Klaerposten gibt. */
  complete: boolean;
  /** Kanonische Werte (Schluessel nach Zeile und Kennzahl, Cent) und ihr SHA-256. */
  values: Record<string, number>;
  valuesSha256: string;
}

export interface GetVatReturnInput {
  year: number;
  period: string;
  formYear?: number;
  now?: Date;
}

/** Kennzahl-Zeile aus dem Journal (Lesesicht). */
export interface VatKzLineInput {
  entryId: string;
  vatKz: string;
  side: string;
  amountCents: number;
  vatBaseCents: number | null;
  taxCode: string | null;
  systemKey: string | null;
}

interface Acc {
  base: bigint;
  tax: bigint;
}

function signed(side: string, amount: number, positiveSide: "D" | "C"): bigint {
  return side === positiveSide ? BigInt(amount) : -BigInt(amount);
}

/** BigInt-Summe als Zahl; ausserhalb des sicheren Bereichs -> VALIDATION (nie still ungenau). */
export function toNumber(v: bigint): number {
  if (v > BigInt(Number.MAX_SAFE_INTEGER) || v < -BigInt(Number.MAX_SAFE_INTEGER)) throw new AccountingError("VALIDATION");
  return Number(v);
}

type KzRole = "BASE" | "TAX" | "INPUT";

/** Rolle einer Kennzahl: aus dem Steuerschluessel der Zeile, ohne Schluessel aus der Formulartabelle; sonst null. */
function roleOf(kz: number, taxCode: string | null, formLine: UstvaFormLine | null): KzRole | null {
  const code = taxCode === null ? null : taxCodeByValue(taxCode);
  if (code !== null) {
    if (code.vatKzInput === kz) return "INPUT";
    if (code.vatKzTax === kz) return "TAX";
    if (code.vatKzBase === kz) return "BASE";
    return null;
  }
  if (formLine === null) return null;
  if (formLine.kind === "INPUT" && formLine.kz === kz) return "INPUT";
  if (formLine.taxKz === kz) return "TAX";
  if (formLine.kz === kz && (formLine.kind === "BASE" || formLine.kind === "BASE_TAX")) return "BASE";
  return null;
}

/**
 * Summen je Kennzahl aus Kennzahl-Zeilen (rein). `lineByKz` ist die Formulartabelle (null: keine). Kennzahlen ohne
 * Formularzeile, ohne erkennbare Rolle oder Bemessungsgrundlage ohne Betrag werden Klaerposten (die Summe je Kennzahl
 * enthaelt die Zeile trotzdem, soweit die Rolle bekannt ist).
 */
export function sumVatKzLines(
  lines: readonly VatKzLineInput[],
  lineByKz: ((kz: number) => UstvaFormLine | null) | null,
): { totals: Map<number, Acc>; clarifications: VatClarification[] } {
  const totals = new Map<number, Acc>();
  const clarifications: VatClarification[] = [];
  const clarify = (code: VatClarifyCode, kz: number, entryId: string) => {
    if (!clarifications.some((c) => c.code === code && c.kz === kz && c.journalEntryId === entryId)) {
      clarifications.push({ code, text: VAT_CLARIFY_TEXT[code], kz, journalEntryId: entryId });
    }
  };
  for (const l of lines) {
    if (!/^\d{1,3}$/.test(l.vatKz)) {
      clarify("KZ_ROLE_UNKNOWN", -1, l.entryId);
      continue;
    }
    const kz = Number(l.vatKz);
    const formLine = lineByKz === null ? null : lineByKz(kz);
    // Kz 48 wird nie befuellt (Zeile 23 nicht ausgewiesen); jede andere Kennzahl ohne Formularzeile ist ein Klaerposten.
    if (lineByKz !== null && (formLine === null || kz === 48)) clarify("KZ_NOT_IN_FORM", kz, l.entryId);
    const role = roleOf(kz, l.taxCode, formLine);
    if (role === null) {
      clarify("KZ_ROLE_UNKNOWN", kz, l.entryId);
      continue;
    }
    const acc = totals.get(kz) ?? { base: BigInt(0), tax: BigInt(0) };
    if (role === "INPUT") {
      acc.tax += signed(l.side, l.amountCents, "D");
    } else if (role === "TAX") {
      acc.tax += signed(l.side, l.amountCents, "C");
    } else {
      if (l.vatBaseCents === null) clarify("BASE_MISSING", kz, l.entryId);
      else acc.base += BigInt(l.vatBaseCents);
      const key = l.systemKey;
      if (key !== null && key.startsWith("VAT_OUT_") && !key.startsWith("VAT_OUT_NOT_DUE_")) acc.tax += signed(l.side, l.amountCents, "C");
    }
    totals.set(kz, acc);
  }
  return { totals, clarifications };
}

/** Ganze Euro einer Cent-Summe, Cent abgeschnitten (Richtung 0), siehe ROUNDING. */
export function truncateToEuro(cents: number): number {
  const e = BigInt(cents) / BigInt(100);
  return e === BigInt(0) ? 0 : toNumber(e);
}

interface FormEval {
  lines: VatReturnLine[];
  kz39: bigint;
  kz83: bigint;
}

/** Formularzeilen samt Rechenregeln (rein). `specialPrepayment` = Wert fuer Zeile 49 (0, wenn nicht anzurechnen). */
export function evaluateUstvaForm(formLines: readonly UstvaFormLine[], totals: ReadonlyMap<number, Acc>, specialPrepayment: bigint): FormEval {
  const get = (kz: number | null): Acc => (kz === null ? { base: BigInt(0), tax: BigInt(0) } : (totals.get(kz) ?? { base: BigInt(0), tax: BigInt(0) }));
  const value = new Map<number, bigint>();
  const out: VatReturnLine[] = [];
  const sorted = [...formLines].sort((a, b) => a.line - b.line);
  const valueOf = (n: number): bigint => value.get(n) ?? BigInt(0);
  for (const f of sorted) {
    let base: bigint | null = null;
    let tax: bigint | null = null;
    const notReported = f.kz === 48;
    if (f.kind === "BASE_TAX") {
      base = get(f.kz).base;
      tax = get(f.kz).tax + (f.taxKz === null ? BigInt(0) : get(f.taxKz).tax);
    } else if (f.kind === "BASE") {
      base = notReported ? null : get(f.kz).base;
    } else if (f.kind === "INPUT") {
      tax = get(f.kz).tax;
    } else {
      const rule = f.rule;
      if (!rule) throw new AccountingError("VALIDATION");
      switch (rule.op) {
        case "SUM_TAX_OF_LINES":
        case "SUM_OF_LINES":
          tax = rule.lines.reduce((s, n) => s + valueOf(n), BigInt(0));
          break;
        case "LINE_MINUS_LINES":
          tax = valueOf(rule.from) - rule.minus.reduce((s, n) => s + valueOf(n), BigInt(0));
          break;
        case "DEDUCT_SPECIAL_PREPAYMENT":
          tax = specialPrepayment;
          break;
        default:
          throw new AccountingError("VALIDATION");
      }
    }
    if (tax !== null) value.set(f.line, tax);
    out.push({
      line: f.line,
      kind: f.kind,
      kz: f.kz,
      taxKz: f.taxKz,
      text: f.text,
      heading: f.heading ?? null,
      baseCents: base === null ? null : toNumber(base),
      baseEuro: base === null ? null : truncateToEuro(toNumber(base)),
      taxCents: tax === null ? null : toNumber(tax),
      notReported,
      note: f.note ?? null,
      verified: f.verified,
    });
  }
  const kz39Line = sorted.find((f) => f.kz === 39);
  const kz83Line = sorted.find((f) => f.kz === 83);
  return {
    lines: out,
    kz39: kz39Line ? valueOf(kz39Line.line) : BigInt(0),
    kz83: kz83Line ? valueOf(kz83Line.line) : BigInt(0),
  };
}

/** Kanonische Werte: Schluessel nach Zeile und Kennzahl (Kennzahlen im Vordruck nicht eindeutig), Betraege in Cent. */
export function canonicalVatValues(lines: readonly VatReturnLine[], totals: readonly VatKzTotal[] | null): Record<string, number> {
  const v: Record<string, number> = {};
  if (lines.length === 0 && totals) {
    for (const t of totals) {
      v[`Kz${t.kz}.Bemessung`] = t.baseCents;
      v[`Kz${t.kz}.Steuer`] = t.taxCents;
    }
    return v;
  }
  for (const l of lines) {
    const z = `Z${l.line}`;
    if (l.kind === "BASE_TAX") {
      v[`${z}.Kz${l.kz}`] = l.baseCents ?? 0;
      v[l.taxKz === null ? `${z}.Steuer` : `${z}.Kz${l.taxKz}`] = l.taxCents ?? 0;
    } else if (l.kind === "BASE") {
      if (!l.notReported) v[`${z}.Kz${l.kz}`] = l.baseCents ?? 0;
    } else {
      v[l.kz === null ? z : `${z}.Kz${l.kz}`] = l.taxCents ?? 0;
    }
  }
  return v;
}

/** SHA-256 der kanonischen Werte (sortierte Schluessel, JSON) — gemeinsame Definition in `report/canonical.ts`. */
export { valuesSha256 };

function isoDay(d: Date): string {
  return d.toISOString().slice(0, 10);
}

function berlinIsoDay(d: Date): string {
  const p = berlinParts(d);
  return `${p.year}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")}`;
}

/** Zeitraumschluessel eines Zeitpunkts (Berliner Kalender) fuer die Zeitraumart. */
export function periodKeyOf(d: Date, vatPeriod: "MONTH" | "QUARTER"): { year: number; period: ReportPeriod } {
  const p = berlinParts(d);
  return { year: p.year, period: vatPeriod === "MONTH" ? String(p.month).padStart(2, "0") : `Q${Math.ceil(p.month / 3)}` };
}

function assertPeriodFits(period: string, vatPeriod: "MONTH" | "QUARTER"): void {
  const isQuarter = period.startsWith("Q");
  if ((vatPeriod === "QUARTER") !== isQuarter) throw new AccountingError("VALIDATION");
}

type Tx = Prisma.TransactionClient;


export interface VatPeriodData {
  lines: VatKzLineInput[];
  /** Buchungen mit Kleinunternehmer-Zeilen (UST0_KU) im Zeitraum. */
  hasSmallBusinessLines: boolean;
  /**
   * Kz-21/41-Zeilen der Ursprungsbuchung einer Rechnung (Herkunft INVOICE, keine Gegenbuchung, Basis > 0) mit Buchungsdatum.
   * Minderungen (Gutschrift, Skonto, Storno) zaehlen im Zeitraum ihrer Buchung und erhalten keinen Hinweis.
   */
  invoiceKzLines: { invoiceId: string; kz: number; bookingDate: Date }[];
}

/** Liest die Kennzahl-Zeilen aller Buchungen mit Buchungsdatum in [from, to) (Id-Bloecke, Org-Filter in jeder Abfrage). */
export async function loadVatPeriodData(tx: Tx, orgId: string, from: Date, to: Date): Promise<VatPeriodData> {
  const entries = await tx.journalEntry.findMany({
    where: { orgId, bookingDate: { gte: from, lt: to } },
    select: { id: true, origin: true, originId: true, reversesEntryId: true, bookingDate: true },
  });
  const byId = new Map(entries.map((e) => [e.id, e]));
  const lines: VatKzLineInput[] = [];
  const invoiceKzLines: { invoiceId: string; kz: number; bookingDate: Date }[] = [];
  let hasSmallBusinessLines = false;
  for (const chunk of chunkIds(entries.map((e) => e.id))) {
    const rows = await tx.journalLine.findMany({
      where: { orgId, entryId: { in: chunk }, OR: [{ vatKz: { not: null } }, { taxCode: "UST0_KU" }] },
      select: {
        entryId: true,
        vatKz: true,
        side: true,
        amountCents: true,
        vatBaseCents: true,
        taxCode: true,
        ledgerAccount: { select: { systemKey: true } },
      },
      orderBy: [{ entryId: "asc" }, { lineNo: "asc" }],
    });
    for (const r of rows) {
      if (r.taxCode === "UST0_KU") hasSmallBusinessLines = true;
      if (r.vatKz === null) continue;
      lines.push({
        entryId: r.entryId,
        vatKz: r.vatKz,
        side: r.side,
        amountCents: r.amountCents,
        vatBaseCents: r.vatBaseCents,
        taxCode: r.taxCode,
        systemKey: r.ledgerAccount.systemKey,
      });
      const e = byId.get(r.entryId);
      const original = e !== undefined && (e.origin === "INVOICE" || e.origin === "INCOME") && e.originId !== null && e.reversesEntryId === null && (r.vatBaseCents ?? 0) > 0;
      if (original && (r.vatKz === "21" || r.vatKz === "41")) invoiceKzLines.push({ invoiceId: e.originId as string, kz: Number(r.vatKz), bookingDate: e.bookingDate });
    }
  }
  return { lines, hasSmallBusinessLines, invoiceKzLines };
}

const monthIndex = (d: Date): number => {
  const p = berlinParts(d);
  return p.year * 12 + (p.month - 1);
};

/**
 * Hinweise zum Meldezeitpunkt je Rechnung (§ 18b UStG): Kz 21 im Zeitraum der Ausfuehrung (Satz 3) -> Hinweis, wenn die
 * Ausfuehrung in einem anderen Zeitraum liegt; Kz 41 im Zeitraum der Rechnung, spaetestens im Zeitraum, in dem der auf die
 * Lieferung folgende Monat endet (Satz 2) -> Hinweis nur, wenn die Rechnung nach dem Ende dieses Folgemonats gebucht ist.
 */
async function deliveryNotices(
  tx: Tx,
  orgId: string,
  invoiceKzLines: readonly { invoiceId: string; kz: number; bookingDate: Date }[],
  year: number,
  period: ReportPeriod,
  vatPeriod: "MONTH" | "QUARTER",
): Promise<VatNotice[]> {
  const ids = [...new Set(invoiceKzLines.map((l) => l.invoiceId))];
  const invoices = new Map<string, { number: string | null; deliveryDate: Date | null; deliveryEnd: Date | null }>();
  for (const chunk of chunkIds(ids)) {
    const rows = await tx.invoice.findMany({ where: { orgId, id: { in: chunk } }, select: { id: true, number: true, deliveryDate: true, deliveryEnd: true } });
    for (const r of rows) invoices.set(r.id, r);
  }
  for (const [id, r] of await incomeRefs(tx, orgId, ids.filter((id) => !invoices.has(id)))) invoices.set(id, { number: r.label, deliveryDate: r.deliveryDate, deliveryEnd: r.deliveryEnd });
  const out: VatNotice[] = [];
  const seen = new Set<string>();
  for (const l of invoiceKzLines) {
    const inv = invoices.get(l.invoiceId);
    const delivered = inv ? (inv.deliveryEnd ?? inv.deliveryDate) : null;
    if (!inv || !delivered) continue;
    const key = `${l.invoiceId}:${l.kz}`;
    if (seen.has(key)) continue;
    if (l.kz === 41) {
      if (monthIndex(l.bookingDate) <= monthIndex(delivered) + 1) continue;
      const d = berlinParts(delivered);
      const target = periodKeyOf(berlinMidnight(d.year, d.month + 1, 1), vatPeriod);
      seen.add(key);
      out.push({
        code: "INVOICE_AFTER_FOLLOWING_MONTH",
        text: VAT_NOTICE_TEXT.INVOICE_AFTER_FOLLOWING_MONTH,
        kz: 41,
        invoiceNumber: inv.number ?? "",
        targetPeriod: `${target.year}-${target.period}`,
      });
    } else {
      const at = periodKeyOf(delivered, vatPeriod);
      if (at.year === year && at.period === period) continue;
      seen.add(key);
      out.push({
        code: "DELIVERY_PERIOD_DIFFERS",
        text: VAT_NOTICE_TEXT.DELIVERY_PERIOD_DIFFERS,
        kz: l.kz,
        invoiceNumber: inv.number ?? "",
        targetPeriod: `${at.year}-${at.period}`,
      });
    }
  }
  return out.sort((a, b) => (a.invoiceNumber ?? "").localeCompare(b.invoiceNumber ?? "") || (a.kz ?? 0) - (b.kz ?? 0));
}

function notice(code: keyof typeof VAT_NOTICE_TEXT): VatNotice {
  return { code, text: VAT_NOTICE_TEXT[code] };
}

/** Eingerichtet und eingeschaltet, sonst NOT_SET_UP / NOT_ENABLED. */
export async function assertReportEnabled(tx: Pick<Tx, "accountingSettings">, orgId: string): Promise<{ bookkeepingStart: Date | null }> {
  const s = await tx.accountingSettings.findUnique({ where: { orgId }, select: { enabled: true, setupCompletedAt: true, bookkeepingStart: true } });
  if (!s || s.setupCompletedAt === null) throw new AccountingError("NOT_SET_UP");
  if (!s.enabled) throw new AccountingError("NOT_ENABLED");
  return { bookkeepingStart: s.bookkeepingStart };
}

/**
 * Werte der Umsatzsteuer-Voranmeldung eines Zeitraums. Zeitraumart aus dem Geschaeftsjahr (sonst Einstellung der
 * Firma); keine Voranmeldung (NONE) oder unpassender Zeitraumschluessel -> VALIDATION. Liest in einer Lese-Transaktion
 * ohne Sperre.
 */
export async function getVatReturn(orgId: string, input: GetVatReturnInput): Promise<VatReturnReport> {
  return readTransaction(async (tx) => (await vatReturnWithinTx(tx, orgId, input)).report, REPORT_TX_OPTIONS);
}

/**
 * Wie `getVatReturn`, aber in der Transaktion des Aufrufers (Meldung markieren rechnet unter Org-Sperre neu).
 * `sourceEntryIds`: Buchungen mit Kennzahl-Zeilen im Zeitraum (Grundlage des Quell-Hashes).
 */
export async function vatReturnWithinTx(tx: Tx, orgId: string, input: GetVatReturnInput): Promise<{ report: VatReturnReport; sourceEntryIds: string[] }> {
  const parsed = vatPeriodQuerySchema.safeParse({ year: input.year, period: input.period, formYear: input.formYear });
  if (!parsed.success) throw new AccountingError("VALIDATION");
  const { year, period } = parsed.data;
  const formYear = parsed.data.formYear ?? year;
  const now = input.now ?? new Date();
  if (!(now instanceof Date) || Number.isNaN(now.getTime())) throw new AccountingError("VALIDATION");

  const { bookkeepingStart } = await assertReportEnabled(tx, orgId);
  const fy = await tx.fiscalYear.findUnique({ where: { orgId_year: { orgId, year } }, select: { taxation: true, completeness: true } });
  if (!fy) throw new AccountingError("FISCAL_YEAR_MISSING");
  const vat = await readFiscalYearVat(tx, orgId, year);
  if (vat.vatPeriod === "NONE") throw new AccountingError("VALIDATION");
  const vatPeriod = vat.vatPeriod;
  assertPeriodFits(period, vatPeriod);
  const taxation = fy.taxation === "IST" ? "IST" : "SOLL";
  const partial = fy.completeness === "PARTIAL";

  const { from, to } = periodRange(year, period);
  const data = await loadVatPeriodData(tx, orgId, from, to);
  const form = ustvaForms(formYear);
  const { totals, clarifications } = sumVatKzLines(data.lines, form ? form.ustva.lineByKz : null);

  const kzTotals: VatKzTotal[] = [...totals.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([kz, a]) => ({ kz, baseCents: toNumber(a.base), taxCents: toNumber(a.tax) }));

  const { lastMonth } = periodMonths(period);
  const prepaymentApplies = vatPeriod === "MONTH" && vat.permanentExtension && lastMonth === 12;
  const notices: VatNotice[] = [];
  let lines: VatReturnLine[] = [];
  let kz39: number | null = null;
  let kz83: number | null = null;
  if (form) {
    const ev = evaluateUstvaForm(form.ustva.lines, totals, prepaymentApplies ? BigInt(vat.specialPrepaymentCents ?? 0) : BigInt(0));
    lines = ev.lines;
    kz39 = toNumber(ev.kz39);
    kz83 = toNumber(ev.kz83);
    if (form.unverifiedNote !== null) notices.push({ code: "FORM_UNVERIFIED", text: form.unverifiedNote });
    notices.push(notice("ROUNDING_UNVERIFIED"));
  } else {
    notices.push(notice("FORM_YEAR_MISSING"));
  }
  if (prepaymentApplies && vat.specialPrepaymentCents === null) notices.push(notice("SPECIAL_PREPAYMENT_MISSING"));
  const nonZero = (kz: number) => {
    const t = totals.get(kz);
    return t !== undefined && (t.base !== BigInt(0) || t.tax !== BigInt(0));
  };
  if (taxation === "IST" && (nonZero(45) || nonZero(60))) notices.push(notice("IST_TIMING_UNRESOLVED"));
  if (data.hasSmallBusinessLines) notices.push(notice("KU_NOT_REPORTED"));
  if (bookkeepingStart !== null && bookkeepingStart.getTime() > from.getTime()) notices.push(notice("PERIOD_BEFORE_START"));
  if (now.getTime() < to.getTime()) notices.push(notice("PERIOD_NOT_ENDED"));
  notices.push(...(await deliveryNotices(tx, orgId, data.invoiceKzLines, year, period, vatPeriod)));

  const values = canonicalVatValues(lines, kzTotals);
  const report: VatReturnReport = {
    year,
    period,
    formYear,
    vatPeriod,
    permanentExtension: vat.permanentExtension,
    taxation,
    partial,
    header: { disclaimer: REPORT_DISCLAIMER, partialWarning: partial ? REPORT_PARTIAL_WARNING : null },
    from: berlinIsoDay(from),
    to: berlinIsoDay(new Date(to.getTime() - 1)),
    due: isoDay(vatReturnDue(year, period, vat.permanentExtension)),
    dueNote: LANDESFEIERTAGE_HINWEIS,
    kz: kzTotals,
    lines,
    kz39Cents: kz39,
    kz83Cents: kz83,
    rounding: { base: ROUNDING.vatBase, verified: ROUNDING.verified, note: ROUNDING.note },
    notices,
    clarifications,
    complete: clarifications.length === 0,
    values,
    valuesSha256: valuesSha256(values),
  };
  return { report, sourceEntryIds: [...new Set(data.lines.map((l) => l.entryId))] };
}

/** Kalenderjahr als Berliner Tagesgrenzen: `from` einschliesslich, `to` ausschliesslich (Jahresauswertungen). */
export function yearRange(year: number): { from: Date; to: Date } {
  return { from: berlinMidnight(year, 1, 1), to: berlinMidnight(year + 1, 1, 1) };
}
