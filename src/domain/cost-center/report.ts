/**
 * Auswertung je Kostenstelle: Einnahmen, Ausgaben und Ergebnis im Zeitraum, netto und nach Belegdatum. Rein lesend.
 *
 * Grundlage sind die Belege, nicht das Journal: festgeschriebene Rechnungen (Gutschriften und Stornos negativ), gebuchte
 * Einnahmen und Eingangsbelege (gebucht oder nicht). Handbuchungen, Kasse, Bankbuchungen ohne Beleg und Abschreibungen tragen
 * keine Kostenstelle und fehlen deshalb auch unter „Ohne Kostenstelle“. Fremdwährung in Euro mit dem Kurs des Belegs; ohne
 * Kurs bleibt die Belegwährung eine eigene Zeile.
 */
import { z } from "zod";
import { dbInternal } from "@/lib/db";
import { berlinDateKey } from "@/lib/berlin-time";
import { isIsoDay } from "@/lib/iso-day";
import { listHref } from "@/lib/list-query";
import { col, csvTable } from "@/domain/export/csv-writer";
import { incomeDocs } from "@/domain/income/reporting";
import { inEuro, rangeWhere } from "@/domain/reporting/actuals";
import { byCurrency } from "@/domain/reporting/open-items";
import { PERIOD_KINDS, reportPeriod, type ReportPeriod } from "@/domain/reporting/period";
import { loadReceipts, receiptNetCents } from "@/domain/reporting/receipts";
import { signedRevenueShareCents } from "@/domain/reporting/revenue";
import { WITHOUT_COST_CENTER } from "@/schemas/cost-center";
import { listCostCenters } from "./manage";

export const costCenterReportQuerySchema = z.object({
  period: z.enum(PERIOD_KINDS).default("year"),
  from: z.string().refine(isIsoDay, "Kein gültiges Datum").optional(),
  to: z.string().refine(isIsoDay, "Kein gültiges Datum").optional(),
});
export type CostCenterReportQuery = Partial<z.infer<typeof costCenterReportQuerySchema>>;

export interface CostCenterAmounts {
  /** Rechnungen dieses Programms. */
  invoiceCents: number;
  invoiceCount: number;
  /** Einnahmen ohne eigene Rechnung. */
  incomeCents: number;
  incomeCount: number;
  expenseCents: number;
  receiptCount: number;
}

export interface CostCenterReportRow extends CostCenterAmounts {
  /** Id der Kostenstelle; `null` = ohne. */
  id: string | null;
  number: string | null;
  name: string;
  archived: boolean;
  currency: string;
  /** Einnahmen minus Ausgaben. */
  resultCents: number;
  links: { invoices: string; incomes: string; receipts: string };
}

export interface CostCenterReport {
  period: ReportPeriod;
  rows: CostCenterReportRow[];
  totals: (Pick<CostCenterAmounts, "expenseCents"> & { currency: string; revenueCents: number; resultCents: number })[];
  /** Es gibt mindestens eine Kostenstelle. */
  configured: boolean;
  /** Eingangsbelege ohne Datum oder Betrag: fehlen hier. */
  withoutData: number;
}

const zero = (): CostCenterAmounts => ({ invoiceCents: 0, invoiceCount: 0, incomeCents: 0, incomeCount: 0, expenseCents: 0, receiptCount: 0 });
export const revenueOf = (r: Pick<CostCenterAmounts, "invoiceCents" | "incomeCents">): number => r.invoiceCents + r.incomeCents;

export async function costCenterReport(orgId: string, raw: CostCenterReportQuery = {}, now: Date = new Date()): Promise<CostCenterReport> {
  const query = costCenterReportQuerySchema.parse(raw);
  const period = reportPeriod(query.period, query.from, query.to, berlinDateKey(now));
  const at = rangeWhere(period);
  const [org, centers, invoices, incomes, { receipts, withoutData }] = await Promise.all([
    dbInternal.organization.findUnique({ where: { id: orgId }, select: { smallBusiness: true } }),
    listCostCenters(orgId),
    dbInternal.invoice.findMany({
      where: { orgId, status: { not: "DRAFT" }, issueDate: at },
      select: { costCenterId: true, currency: true, type: true, netTotalCents: true, grossTotalCents: true, payableCents: true, roundingCents: true, fxRateMicros: true, fxOverrideMicros: true },
    }),
    incomeDocs(orgId, at),
    loadReceipts(orgId, period),
  ]);

  const cells = new Map<string, CostCenterAmounts & { id: string | null; currency: string }>();
  const cell = (id: string | null, currency: string) => {
    const key = `${currency}\u0000${id ?? ""}`;
    const cur = cells.get(key) ?? { id, currency, ...zero() };
    cells.set(key, cur);
    return cur;
  };
  for (const i of invoices) {
    const v = inEuro(signedRevenueShareCents(i), i);
    const c = cell(i.costCenterId, v.currency);
    c.invoiceCents += v.cents;
    c.invoiceCount++;
  }
  for (const d of incomes) {
    const c = cell(d.costCenterId, "EUR");
    c.incomeCents += d.netCents;
    c.incomeCount++;
  }
  for (const r of receipts) {
    const c = cell(r.row.costCenterId, r.currency!);
    c.expenseCents += receiptNetCents(r, org?.smallBusiness ?? false);
    c.receiptCount++;
  }

  const rank = new Map(centers.map((c, i) => [c.id, i]));
  const byId = new Map(centers.map((c) => [c.id, c]));
  const rows = [...cells.values()].map((c): CostCenterReportRow => {
    const center = c.id === null ? undefined : byId.get(c.id);
    const costCenterId = c.id ?? WITHOUT_COST_CENTER;
    return {
      ...c,
      number: center?.number ?? null,
      name: center?.name ?? "Ohne Kostenstelle",
      archived: center?.archived ?? false,
      resultCents: revenueOf(c) - c.expenseCents,
      links: {
        invoices: listHref("/rechnungen", { costCenterId, from: period.fromDay, to: period.toDay }),
        incomes: listHref("/einnahmen", { costCenterId, from: period.fromDay, to: period.toDay }),
        receipts: listHref("/eingang", { kostenstelle: costCenterId, von: period.fromDay, bis: period.toDay }),
      },
    };
  });
  // Reihenfolge wie in den Einstellungen, „Ohne Kostenstelle“ zuletzt.
  const place = (r: CostCenterReportRow): number => (r.id === null ? Infinity : (rank.get(r.id) ?? centers.length));
  rows.sort((a, b) => byCurrency(a, b) || (place(a) === place(b) ? 0 : place(a) - place(b)));

  const totals = new Map<string, CostCenterReport["totals"][number]>();
  for (const r of rows) {
    const t = totals.get(r.currency) ?? { currency: r.currency, revenueCents: 0, expenseCents: 0, resultCents: 0 };
    t.revenueCents += revenueOf(r);
    t.expenseCents += r.expenseCents;
    t.resultCents += r.resultCents;
    totals.set(r.currency, t);
  }
  return { period, rows, totals: [...totals.values()], configured: centers.length > 0, withoutData };
}

export async function costCenterReportCsv(orgId: string, raw: CostCenterReportQuery, now: Date = new Date()): Promise<{ csv: string; period: ReportPeriod }> {
  const r = await costCenterReport(orgId, raw, now);
  const csv = csvTable<CostCenterReportRow>(
    [
      col("Nummer", "text", (x) => x.number),
      col("Kostenstelle", "text", (x) => x.name),
      col("Währung", "text", (x) => x.currency),
      col("Einnahmen netto", "cents", (x) => revenueOf(x)),
      col("davon Rechnungen", "cents", (x) => x.invoiceCents),
      col("davon sonstige Einnahmen", "cents", (x) => x.incomeCents),
      col("Ausgaben netto", "cents", (x) => x.expenseCents),
      col("Ergebnis", "cents", (x) => x.resultCents),
      col("Anzahl Rechnungen", "int", (x) => x.invoiceCount),
      col("Anzahl sonstige Einnahmen", "int", (x) => x.incomeCount),
      col("Anzahl Belege", "int", (x) => x.receiptCount),
    ],
    r.rows,
  );
  return { csv, period: r.period };
}
