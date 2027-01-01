/** Adresszeile der Seite „Kostenstellen“ (rein): unbekannte Werte fallen auf den Standard. */
import { PERIOD_PARAM } from "@/components/reporting/breakdown-ui";
import { one, type SearchParams } from "@/components/reporting/open-items-ui";
import type { CostCenterReportQuery } from "@/domain/cost-center/report";
import { PERIOD_KINDS } from "@/domain/reporting/period";
import { isIsoDay } from "@/lib/iso-day";

export const COST_CENTER_REPORT_BASE = "/buchhaltung/kostenstellen";

export function readCostCenterReportParams(sp: SearchParams): { params: Record<string, string | undefined>; query: CostCenterReportQuery } {
  const period = PERIOD_KINDS.find((k) => PERIOD_PARAM[k] === one(sp.zeitraum)) ?? "year";
  const from = isIsoDay(one(sp.von)) ? one(sp.von) : undefined;
  const to = period === "custom" && isIsoDay(one(sp.bis)) ? one(sp.bis) : undefined;
  return { params: { zeitraum: period === "year" ? undefined : PERIOD_PARAM[period], von: from, bis: to }, query: { period, from, to } };
}
