/**
 * Zusammenfassende Meldung (ZM, § 18a UStG): Werte je Meldezeitraum aus dem Journal.
 *
 * Quelle sind die Journalzeilen mit Kennzahl 41 (ig. Lieferung -> Art "L") und 21 (§ 18b-Leistung -> Art "S"), Betrag =
 * vorzeichenbehaftete Bemessungsgrundlage (`vatBaseCents`). Zeitraum der Ursprungsbuchung einer Rechnung (§ 18a Abs. 8 UStG):
 * L im Monat des frueheren Datums von Rechnungsdatum und Ende des auf die Lieferung (`deliveryEnd ?? deliveryDate`) folgenden
 * Monats; S im Monat der Ausfuehrung (`deliveryEnd ?? deliveryDate`, fehlt beides: Rechnungsdatum + Hinweis
 * `SERVICE_DATE_MISSING`). Minderungen (Gutschrift, Skonto, Storno, Gegenbuchung) zaehlen im Zeitraum ihrer Buchung
 * (§ 18a Abs. 7 Satz 2 UStG i. V. m. § 17 UStG sinngemaess). Gelesen wird ein Fenster von +-2 Jahren um den Zeitraum; der Betrag je USt-IdNr. und Art wird erst nach der
 * Summe in Cent auf volle Euro gekuerzt (Rundungsrichtung amtlich nicht belegt, `ROUNDING.zm`).
 * Die USt-IdNr. kommt aus dem Kunden-Snapshot der Rechnung (Herkunft INVOICE/TAX_TRANSFER, bei einer Zahlung ueber die
 * Zahlung, sonst ueber `settlesEntryId`); fehlt sie oder ist sie ungueltig, entsteht ein Klaerposten und die Zeile bleibt aus
 * den Werten heraus. Nichts wird geraten. Rechnungsnummern stehen nur im Klaerposten (intern), nie in der CSV.
 * Kleinunternehmer (§ 19 UStG) melden nicht (§ 18a Abs. 4 UStG): leere Werte mit Hinweis.
 * Kanonische Werte (`values`): `<USt-IdNr.>.<Art>` → Cent, Klaerposten `K:ZM_VAT_ID_MISSING.<Grund>.<Art>.<Rechnungsnummer>` → Cent;
 * Werte-Hash nach `report/canonical.ts`.
 * Summen nur in JS, nie als DB-Summe. Lesen in einer Lese-Transaktion ohne Sperre.
 */
import { readTransaction } from "@/lib/db-read";
import { incomeRefs } from "@/domain/income/refs";
import { z } from "zod";
import type { Prisma } from "@/generated/prisma/client";
import { berlinParts } from "@/lib/berlin-time";
import { normalizeVatId, vatIdFormatProblem } from "@/lib/vat-id";
import { reportPeriodKeySchema, type ZmPeriod } from "@/schemas/accounting-report";
import { ZM_QUARTER_LIMIT_CENTS } from "../../constants";
import { ROUNDING } from "../forms/sources";
import { AccountingError } from "../../errors";
import { periodMonths, periodRange, zmDue, type ReportPeriod } from "../deadlines";
import { valuesSha256 } from "../canonical";
import { assertReportEnabled } from "../vat/report";
import { REPORT_TX_OPTIONS } from "../common";
import { berlinMidnight } from "@/lib/berlin-time";
import { chunkIds } from "@/lib/id-filter";

/** Beleg hinter einer Zeile: eigene Rechnung oder Einnahme ohne eigene Rechnung. */
interface ZmDoc {
  number: string | null;
  vatId: string | null;
  deliveryDate: Date | null;
  deliveryEnd: Date | null;
}

const ZM_INVOICE_SELECT = { id: true, number: true, buyerSnapshotJson: true, deliveryDate: true, deliveryEnd: true } as const;

export const ZM_VAT_ID_MISSING = "ZM_VAT_ID_MISSING";
export const ZM_MONTHLY_REQUIRED = "ZM_MONTHLY_REQUIRED";

/** Art der Leistung in der ZM: L = ig. Lieferung (Kz 41), S = sonstige Leistung nach § 18b (Kz 21). */
export type ZmKind = "L" | "S";

const KZ_KIND: Readonly<Record<string, ZmKind>> = { "41": "L", "21": "S" };

export interface ZmRow {
  /** Normalisiert, Laendercode am Anfang (Griechenland `EL`). */
  vatId: string;
  countryCode: string;
  kind: ZmKind;
  cents: number;
  /** Ganze Euro (Cent abgeschnitten, Richtung Null). */
  euro: number;
}

export type ZmClarifyReason = "MISSING" | "INVALID" | "NO_INVOICE";

export interface ZmClarifyItem {
  code: typeof ZM_VAT_ID_MISSING;
  reason: ZmClarifyReason;
  kind: ZmKind;
  cents: number;
  /** Nur intern (Oberflaeche), nie in der CSV. */
  invoiceNumber: string | null;
}

export interface ZmMonthlyWarning {
  code: typeof ZM_MONTHLY_REQUIRED;
  /** CURRENT_QUARTER: Grenze im laufenden Quartal ueberschritten; PRIOR_QUARTER: in einem der vier vorangegangenen Quartale. */
  reason: "CURRENT_QUARTER" | "PRIOR_QUARTER";
  /** Kalendermonat (1..12) der Ueberschreitung im laufenden Quartal, sonst null. */
  month: number | null;
  priorYear: number | null;
  priorQuarter: number | null;
  /** Faelligkeit der Monatsmeldung des Ueberschreitungsmonats (nur CURRENT_QUARTER). */
  due: Date | null;
}

export const ZM_SERVICES_QUARTER_MONTH = "ZM_SERVICES_QUARTER_MONTH";

export interface ZmNotice {
  code: "INVOICE_AFTER_FOLLOWING_MONTH" | "SERVICE_DATE_MISSING" | typeof ZM_SERVICES_QUARTER_MONTH | "SMALL_BUSINESS_NO_ZM";
  invoiceNumber: string | null;
}

export interface ZmReport {
  year: number;
  period: ReportPeriod;
  zmPeriod: ZmPeriod;
  from: Date;
  to: Date;
  due: Date;
  /** Zeitraum abgelaufen (`now` >= Ende). */
  complete: boolean;
  smallBusiness: boolean;
  /** Rundung auf volle Euro: Richtung amtlich nicht belegt (`verified: false`), Anzeige muss das kennzeichnen. */
  rounding: { mode: typeof ROUNDING.zm; verified: boolean };
  rows: ZmRow[];
  clarify: ZmClarifyItem[];
  warnings: ZmMonthlyWarning[];
  notices: ZmNotice[];
  /** Kanonische Werte je USt-IdNr. und Art (Cent) samt Klaerposten; Grundlage von `valuesSha256` und der festgehaltenen Meldung. */
  values: Record<string, number>;
  valuesSha256: string;
}

export interface ZmReportOptions {
  year: number;
  period: string;
  now: Date;
}

const optionsSchema = z.object({
  year: z.number().int().min(2000).max(2999),
  period: reportPeriodKeySchema,
});

const snapshotVatSchema = z.object({ vatId: z.string().nullable().optional() });

function vatIdOf(json: string | null): string | null {
  if (json === null) return null;
  try {
    const parsed = snapshotVatSchema.safeParse(JSON.parse(json));
    const v = parsed.success ? parsed.data.vatId ?? null : null;
    return v !== null && v.trim().length > 0 ? v : null;
  } catch {
    return null;
  }
}

/** USt-IdNr. fuer die ZM ungueltig? EU-Ausland (nicht DE), 7 bis 14 Zeichen (Importhilfe AN(7,14)), XI nur fuer Lieferungen. */
function vatIdProblem(raw: string, kind: ZmKind): boolean {
  if (vatIdFormatProblem(raw) !== null) return true;
  const v = normalizeVatId(raw);
  if (v.length < 7 || v.length > 14) return true;
  if (v.startsWith("DE")) return true;
  return v.startsWith("XI") && kind === "S";
}

const monthIdx = (d: Date): number => {
  const p = berlinParts(d);
  return p.year * 12 + (p.month - 1);
};

/** Kanonische Werte: Zeilen je USt-IdNr. und Art, Klaerposten je Grund, Art und Rechnung (Cent, summiert). */
export function zmValues(rows: readonly ZmRow[], clarify: readonly ZmClarifyItem[]): Record<string, number> {
  const v: Record<string, number> = {};
  for (const r of rows) v[`${r.vatId}.${r.kind}`] = (v[`${r.vatId}.${r.kind}`] ?? 0) + r.cents;
  for (const c of clarify) {
    const k = `K:${c.code}.${c.reason}.${c.kind}.${c.invoiceNumber ?? ""}`;
    v[k] = (v[k] ?? 0) + c.cents;
  }
  return v;
}

export async function getZmReport(orgId: string, raw: ZmReportOptions): Promise<ZmReport> {
  return readTransaction(async (tx) => (await zmReportWithinTx(tx, orgId, raw)).report, REPORT_TX_OPTIONS);
}

/**
 * Wie `getZmReport`, aber in der Transaktion des Aufrufers (Meldung markieren rechnet unter Org-Sperre neu).
 * `sourceEntryIds`: Buchungen mit Kz-41/21-Zeilen, die diesem Meldezeitraum zugeordnet sind (Grundlage des Quell-Hashes).
 */
export async function zmReportWithinTx(tx: Prisma.TransactionClient, orgId: string, raw: ZmReportOptions): Promise<{ report: ZmReport; sourceEntryIds: string[] }> {
  const parsed = optionsSchema.safeParse({ year: raw.year, period: raw.period });
  if (!parsed.success) throw new AccountingError("VALIDATION");
  const { year, period } = parsed.data;
  const now = raw.now;
  if (!(now instanceof Date) || Number.isNaN(now.getTime())) throw new AccountingError("VALIDATION");

  await assertReportEnabled(tx, orgId);
  const settings = await tx.accountingSettings.findUnique({ where: { orgId }, select: { zmPeriod: true } });
  const zmPeriod: ZmPeriod | null = settings?.zmPeriod === "MONTH" || settings?.zmPeriod === "QUARTER" ? settings.zmPeriod : null;
  if (zmPeriod === null) throw new AccountingError("ZM_PERIOD_MISSING");
  const isQuarterKey = period.startsWith("Q");
  if ((zmPeriod === "QUARTER") !== isQuarterKey) throw new AccountingError("VALIDATION");

  const { from, to } = periodRange(year, period);
  const due = zmDue(year, period);
  const org = await tx.organization.findUnique({ where: { id: orgId }, select: { smallBusiness: true } });
  const base = { year, period, zmPeriod, from, to, due, complete: now.getTime() >= to.getTime(), rounding: { mode: ROUNDING.zm, verified: ROUNDING.verified } };
  if (org?.smallBusiness) {
    const empty = zmValues([], []);
    return {
      report: { ...base, smallBusiness: true, rows: [], clarify: [], warnings: [], notices: [{ code: "SMALL_BUSINESS_NO_ZM" as const, invoiceNumber: null }], values: empty, valuesSha256: valuesSha256(empty) },
      sourceEntryIds: [],
    };
  }

  const lines = await tx.journalLine.findMany({
    where: { orgId, vatKz: { in: Object.keys(KZ_KIND) }, entry: { bookingDate: { gte: berlinMidnight(year - 2, 1, 1), lt: berlinMidnight(year + 3, 1, 1) } } },
    select: {
      entryId: true,
      vatKz: true,
      vatBaseCents: true,
      settlesEntryId: true,
      entry: { select: { origin: true, originId: true, bookingDate: true, reversesEntryId: true } },
    },
    orderBy: [{ entry: { bookingDate: "asc" } }, { entryId: "asc" }, { lineNo: "asc" }],
  });

  // Rechnung je Zeile: eigene Herkunft, bei Zahlung ueber die Zahlung, sonst ueber die ausgeglichene Buchung.
  const paymentIds = new Set<string>();
  const settledIds = new Set<string>();
  for (const l of lines) {
    if (l.entry.origin === "PAYMENT" && l.entry.originId !== null) paymentIds.add(l.entry.originId);
    if (l.settlesEntryId !== null) settledIds.add(l.settlesEntryId);
  }
  const paymentInvoice = new Map<string, string>();
  for (const block of chunkIds([...paymentIds])) {
    for (const p of await tx.payment.findMany({ where: { id: { in: block }, invoice: { orgId } }, select: { id: true, invoiceId: true } })) paymentInvoice.set(p.id, p.invoiceId);
  }
  const settledOrigin = new Map<string, { id: string; origin: string; originId: string | null }>();
  for (const block of chunkIds([...settledIds])) {
    for (const e of await tx.journalEntry.findMany({ where: { orgId, id: { in: block } }, select: { id: true, origin: true, originId: true } })) settledOrigin.set(e.id, e);
  }

  // Einnahmen ohne eigene Rechnung: Ids von Einnahme und Zahlung zeigen auf die Einnahme.
  const incomes = await incomeRefs(tx, orgId, lines.flatMap((l) => (l.entry.originId !== null && (l.entry.origin === "INCOME" || l.entry.origin === "INCOME_PAYMENT") ? [l.entry.originId] : [])));

  const invoiceIdOf = (l: (typeof lines)[number]): string | null => {
    const { origin, originId } = l.entry;
    if (originId !== null && incomes.has(originId)) return incomes.get(originId)!.id;
    if ((origin === "INVOICE" || origin === "TAX_TRANSFER") && originId !== null) return originId;
    if (origin === "PAYMENT" && originId !== null) {
      const viaPayment = paymentInvoice.get(originId);
      if (viaPayment !== undefined) return viaPayment;
    }
    if (l.settlesEntryId !== null) {
      const s = settledOrigin.get(l.settlesEntryId);
      if (s && (s.origin === "INVOICE" || s.origin === "TAX_TRANSFER") && s.originId !== null) return s.originId;
    }
    return null;
  };

  const lineInvoice = lines.map(invoiceIdOf);
  const invoiceIds = [...new Set(lineInvoice.filter((id): id is string => id !== null))];
  const invoices: Prisma.InvoiceGetPayload<{ select: typeof ZM_INVOICE_SELECT }>[] = [];
  for (const block of chunkIds(invoiceIds)) invoices.push(...(await tx.invoice.findMany({ where: { orgId, id: { in: block } }, select: ZM_INVOICE_SELECT })));
  const invoiceById = new Map<string, ZmDoc>(invoices.map((i) => [i.id, { number: i.number, vatId: vatIdOf(i.buyerSnapshotJson), deliveryDate: i.deliveryDate, deliveryEnd: i.deliveryEnd }]));
  for (const r of incomes.values()) invoiceById.set(r.id, { number: r.label, vatId: r.buyerVatId, deliveryDate: r.deliveryDate, deliveryEnd: r.deliveryEnd });

  const sums = new Map<string, { vatId: string; kind: ZmKind; cents: number }>();
  const clarifySums = new Map<string, ZmClarifyItem>();
  /** Lieferungen (L) je zugeordnetem Kalendermonat (Monatsindex Jahr*12+Monat-1), Grundlage der 50.000-EUR-Pruefung. */
  const monthDelivery = new Map<number, number>();
  const noticed = new Set<string>();
  const notices: ZmNotice[] = [];
  const sourceEntryIds = new Set<string>();
  const firstIdx = year * 12 + periodMonths(period).firstMonth - 1;
  const lastIdx = year * 12 + periodMonths(period).lastMonth - 1;
  const notice = (code: ZmNotice["code"], invoiceNumber: string | null): void => {
    const key = `${code}|${invoiceNumber ?? ""}`;
    if (noticed.has(key)) return;
    noticed.add(key);
    notices.push({ code, invoiceNumber });
  };

  lines.forEach((l, i) => {
    const kind = KZ_KIND[l.vatKz ?? ""];
    const cents = l.vatBaseCents ?? 0;
    if (kind === undefined || cents === 0) return;
    const invoice = lineInvoice[i] === null ? undefined : invoiceById.get(lineInvoice[i] as string);

    // Zuordnung: Ursprungsbuchung einer Rechnung nach § 18a Abs. 8 UStG, alles andere im Zeitraum der Buchung.
    const issueIdx = monthIdx(l.entry.bookingDate);
    let idx = issueIdx;
    let missingDate = false;
    let lateInvoice = false;
    const original = invoice !== undefined && (l.entry.origin === "INVOICE" || l.entry.origin === "INCOME") && l.entry.reversesEntryId === null && cents > 0;
    if (original) {
      const executed = invoice.deliveryEnd ?? invoice.deliveryDate;
      if (executed === null) missingDate = true;
      else if (kind === "L") {
        const following = monthIdx(executed) + 1;
        lateInvoice = issueIdx > following;
        idx = Math.min(issueIdx, following);
      } else idx = monthIdx(executed);
    }
    if (kind === "L") monthDelivery.set(idx, (monthDelivery.get(idx) ?? 0) + cents);
    if (idx < firstIdx || idx > lastIdx) return;
    sourceEntryIds.add(l.entryId);
    if (missingDate) notice("SERVICE_DATE_MISSING", invoice?.number ?? null);
    if (lateInvoice) notice("INVOICE_AFTER_FOLLOWING_MONTH", invoice?.number ?? null);

    let reason: ZmClarifyReason | null = null;
    let vatId = "";
    if (!invoice) reason = "NO_INVOICE";
    else {
      const rawId = invoice.vatId;
      if (rawId === null) reason = "MISSING";
      else if (vatIdProblem(rawId, kind)) reason = "INVALID";
      else vatId = normalizeVatId(rawId);
    }
    if (reason !== null) {
      const number = invoice?.number ?? null;
      const key = `${reason}|${kind}|${number ?? ""}`;
      const prev = clarifySums.get(key);
      if (prev) prev.cents += cents;
      else clarifySums.set(key, { code: ZM_VAT_ID_MISSING, reason, kind, cents, invoiceNumber: number });
      return;
    }
    const key = `${vatId}|${kind}`;
    const prev = sums.get(key);
    if (prev) prev.cents += cents;
    else sums.set(key, { vatId, kind, cents });
  });

  const rows: ZmRow[] = [...sums.values()]
    .filter((s) => s.cents !== 0)
    .map((s) => ({ vatId: s.vatId, countryCode: s.vatId.slice(0, 2), kind: s.kind, cents: s.cents, euro: Math.trunc(s.cents / 100) || 0 }))
    .sort((a, b) => (a.vatId < b.vatId ? -1 : a.vatId > b.vatId ? 1 : a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : 0));
  const clarify = [...clarifySums.values()]
    .filter((c) => c.cents !== 0)
    .sort((a, b) => (a.invoiceNumber ?? "").localeCompare(b.invoiceNumber ?? "") || a.reason.localeCompare(b.reason) || a.kind.localeCompare(b.kind));
  notices.sort((a, b) => (a.invoiceNumber ?? "").localeCompare(b.invoiceNumber ?? ""));

  const warnings: ZmMonthlyWarning[] = [];
  if (zmPeriod === "QUARTER") {
    // Quartalsmeldung nur, wenn weder im laufenden noch in einem der vier vorangegangenen Quartale 50.000 EUR ueberschritten sind.
    const { firstMonth, lastMonth } = periodMonths(period);
    let running = 0;
    for (let m = firstMonth; m <= lastMonth; m++) {
      running += monthDelivery.get(year * 12 + m - 1) ?? 0;
      if (running > ZM_QUARTER_LIMIT_CENTS) {
        warnings.push({ code: ZM_MONTHLY_REQUIRED, reason: "CURRENT_QUARTER", month: m, priorYear: null, priorQuarter: null, due: zmDue(year, String(m).padStart(2, "0")) });
        break;
      }
    }
    const currentQuarter = year * 4 + (firstMonth - 1) / 3;
    for (let q = currentQuarter - 4; q < currentQuarter; q++) {
      let sum = 0;
      for (let k = 0; k < 3; k++) sum += monthDelivery.get(q * 3 + k) ?? 0;
      if (sum > ZM_QUARTER_LIMIT_CENTS) warnings.push({ code: ZM_MONTHLY_REQUIRED, reason: "PRIOR_QUARTER", month: null, priorYear: Math.floor(q / 4), priorQuarter: (q % 4) + 1, due: null });
    }
  } else if (rows.some((r) => r.kind === "S") || clarify.some((c) => c.kind === "S")) {
    // Monatsmeldung: sonstige Leistungen gehoeren in den letzten Monat des Quartals, monatlich nur nach Anzeige beim BZSt (§ 18a Abs. 2 und 3 UStG).
    notices.push({ code: ZM_SERVICES_QUARTER_MONTH, invoiceNumber: null });
  }

  const values = zmValues(rows, clarify);
  return { report: { ...base, smallBusiness: false, rows, clarify, warnings, notices, values, valuesSha256: valuesSha256(values) }, sourceEntryIds: [...sourceEntryIds] };
}
