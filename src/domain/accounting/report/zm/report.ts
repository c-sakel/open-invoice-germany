/**
 * Zusammenfassende Meldung (ZM, § 18a UStG): Werte je Meldezeitraum aus dem Journal.
 *
 * Quelle sind die Journalzeilen mit Kennzahl 41 (ig. Lieferung -> Art "L") und 21 (§ 18b-Leistung -> Art "S"), Betrag =
 * vorzeichenbehaftete Bemessungsgrundlage (`vatBaseCents`). Minderungen (Gutschrift, Skonto, Storno) zaehlen im Zeitraum
 * ihrer Buchung (§ 18a Abs. 7 Satz 2 UStG i. V. m. § 17 UStG sinngemaess); der Betrag je USt-IdNr. und Art wird erst nach der
 * Summe in Cent auf volle Euro gekuerzt (Rundungsrichtung amtlich nicht belegt, `ROUNDING.zm`).
 * Die USt-IdNr. kommt aus dem Kunden-Snapshot der Rechnung (Herkunft INVOICE/TAX_TRANSFER, bei einer Zahlung ueber die
 * Zahlung, sonst ueber `settlesEntryId`); fehlt sie oder ist sie ungueltig, entsteht ein Klaerposten und die Zeile bleibt aus
 * den Werten heraus. Nichts wird geraten. Rechnungsnummern stehen nur im Klaerposten (intern), nie in der CSV.
 * Kleinunternehmer (§ 19 UStG) melden nicht (§ 18a Abs. 4 UStG): leere Werte mit Hinweis.
 * Summen nur in JS, nie als DB-Summe. Lesen in einer Lese-Transaktion ohne Sperre.
 */
import { createHash } from "node:crypto";
import { z } from "zod";
import { dbInternal } from "@/lib/db";
import { berlinParts } from "@/lib/berlin-time";
import { normalizeVatId, vatIdFormatProblem } from "@/lib/vat-id";
import { reportPeriodKeySchema, type ZmPeriod } from "@/schemas/accounting-report";
import { ZM_QUARTER_LIMIT_CENTS } from "../../constants";
import { AccountingError } from "../../errors";
import { periodMonths, periodRange, zmDue, type ReportPeriod } from "../deadlines";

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
  /** Kalendermonat (1..12), in dem die Lieferungen im Quartal 50.000 EUR uebersteigen. */
  month: number;
  due: Date;
}

export interface ZmNotice {
  code: "SERVICE_PERIOD_DIFFERS" | "SMALL_BUSINESS_NO_ZM";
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
  rows: ZmRow[];
  clarify: ZmClarifyItem[];
  warnings: ZmMonthlyWarning[];
  notices: ZmNotice[];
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

/** USt-IdNr. fuer die ZM: Format EU-Ausland (nicht DE), sonst Grund. */
function vatIdProblem(raw: string): boolean {
  if (vatIdFormatProblem(raw) !== null) return true;
  return normalizeVatId(raw).startsWith("DE");
}

function valuesHash(year: number, period: string, rows: ZmRow[], clarify: ZmClarifyItem[]): string {
  const canonical = JSON.stringify({
    year,
    period,
    rows: rows.map((r) => [r.vatId, r.kind, r.cents]),
    clarify: clarify.map((c) => [c.reason, c.kind, c.cents, c.invoiceNumber]),
  });
  return createHash("sha256").update(canonical, "utf8").digest("hex");
}

export async function getZmReport(orgId: string, raw: ZmReportOptions): Promise<ZmReport> {
  const parsed = optionsSchema.safeParse({ year: raw.year, period: raw.period });
  if (!parsed.success) throw new AccountingError("VALIDATION");
  const { year, period } = parsed.data;
  const now = raw.now;

  return dbInternal.$transaction(async (tx) => {
    const settings = await tx.accountingSettings.findUnique({ where: { orgId }, select: { zmPeriod: true } });
    const zmPeriod: ZmPeriod | null = settings?.zmPeriod === "MONTH" || settings?.zmPeriod === "QUARTER" ? settings.zmPeriod : null;
    if (zmPeriod === null) throw new AccountingError("ZM_PERIOD_MISSING");
    const isQuarterKey = period.startsWith("Q");
    if ((zmPeriod === "QUARTER") !== isQuarterKey) throw new AccountingError("VALIDATION");

    const { from, to } = periodRange(year, period);
    const due = zmDue(year, period);
    const org = await tx.organization.findUnique({ where: { id: orgId }, select: { smallBusiness: true } });
    const base = { year, period, zmPeriod, from, to, due, complete: now.getTime() >= to.getTime() };
    if (org?.smallBusiness) {
      return { ...base, smallBusiness: true, rows: [], clarify: [], warnings: [], notices: [{ code: "SMALL_BUSINESS_NO_ZM" as const, invoiceNumber: null }], valuesSha256: valuesHash(year, period, [], []) };
    }

    const lines = await tx.journalLine.findMany({
      where: { orgId, vatKz: { in: Object.keys(KZ_KIND) }, entry: { bookingDate: { gte: from, lt: to } } },
      select: {
        vatKz: true,
        vatBaseCents: true,
        settlesEntryId: true,
        entry: { select: { origin: true, originId: true, bookingDate: true } },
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
    const payments = paymentIds.size === 0 ? [] : await tx.payment.findMany({ where: { id: { in: [...paymentIds] }, invoice: { orgId } }, select: { id: true, invoiceId: true } });
    const paymentInvoice = new Map(payments.map((p) => [p.id, p.invoiceId]));
    const settled = settledIds.size === 0 ? [] : await tx.journalEntry.findMany({ where: { orgId, id: { in: [...settledIds] } }, select: { id: true, origin: true, originId: true } });
    const settledOrigin = new Map(settled.map((e) => [e.id, e]));

    const invoiceIdOf = (l: (typeof lines)[number]): string | null => {
      const { origin, originId } = l.entry;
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
    const invoices = invoiceIds.length === 0 ? [] : await tx.invoice.findMany({ where: { orgId, id: { in: invoiceIds } }, select: { id: true, number: true, buyerSnapshotJson: true, deliveryDate: true } });
    const invoiceById = new Map(invoices.map((i) => [i.id, i]));

    const sums = new Map<string, { vatId: string; kind: ZmKind; cents: number }>();
    const clarifySums = new Map<string, ZmClarifyItem>();
    const monthDelivery = new Map<number, number>();
    const noticedInvoices = new Set<string>();
    const notices: ZmNotice[] = [];

    lines.forEach((l, i) => {
      const kind = KZ_KIND[l.vatKz ?? ""];
      const cents = l.vatBaseCents ?? 0;
      if (kind === undefined || cents === 0) return;
      if (kind === "L") {
        const m = berlinParts(l.entry.bookingDate).month;
        monthDelivery.set(m, (monthDelivery.get(m) ?? 0) + cents);
      }
      const invoice = lineInvoice[i] === null ? undefined : invoiceById.get(lineInvoice[i] as string);
      let reason: ZmClarifyReason | null = null;
      let vatId = "";
      if (!invoice) reason = "NO_INVOICE";
      else {
        const rawId = vatIdOf(invoice.buyerSnapshotJson);
        if (rawId === null) reason = "MISSING";
        else if (vatIdProblem(rawId)) reason = "INVALID";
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
      if (invoice && invoice.deliveryDate !== null && !noticedInvoices.has(invoice.id) && l.entry.origin === "INVOICE" && cents > 0) {
        const d = invoice.deliveryDate.getTime();
        if (d < from.getTime() || d >= to.getTime()) {
          noticedInvoices.add(invoice.id);
          notices.push({ code: "SERVICE_PERIOD_DIFFERS", invoiceNumber: invoice.number });
        }
      }
    });

    const rows: ZmRow[] = [...sums.values()]
      .filter((s) => s.cents !== 0)
      .map((s) => ({ vatId: s.vatId, countryCode: s.vatId.slice(0, 2), kind: s.kind, cents: s.cents, euro: Math.trunc(s.cents / 100) }))
      .sort((a, b) => (a.vatId < b.vatId ? -1 : a.vatId > b.vatId ? 1 : a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : 0));
    const clarify = [...clarifySums.values()]
      .filter((c) => c.cents !== 0)
      .sort((a, b) => (a.invoiceNumber ?? "").localeCompare(b.invoiceNumber ?? "") || a.reason.localeCompare(b.reason) || a.kind.localeCompare(b.kind));
    notices.sort((a, b) => (a.invoiceNumber ?? "").localeCompare(b.invoiceNumber ?? ""));

    const warnings: ZmMonthlyWarning[] = [];
    if (zmPeriod === "QUARTER") {
      const { firstMonth, lastMonth } = periodMonths(period);
      let running = 0;
      for (let m = firstMonth; m <= lastMonth; m++) {
        running += monthDelivery.get(m) ?? 0;
        if (running > ZM_QUARTER_LIMIT_CENTS) {
          warnings.push({ code: ZM_MONTHLY_REQUIRED, month: m, due: zmDue(year, String(m).padStart(2, "0")) });
          break;
        }
      }
    }

    return { ...base, smallBusiness: false, rows, clarify, warnings, notices, valuesSha256: valuesHash(year, period, rows, clarify) };
  });
}
