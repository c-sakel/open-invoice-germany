/** Zeitraum von BWA, GuV, Kontenblatt und Versand aus der Adresse; Vorgabe ist der zuletzt abgeschlossene Monat. Serverseitig. */
import { defaultResultPeriod, isResultPeriod } from "@/domain/accounting/report/bwa/period";
import { firstParam, loadReportContext, type ReportContext } from "./report-page";

export type ResultContext = Omit<ReportContext, "formYear" | "zmPeriod"> & { period: string };

export async function loadResultContext(orgId: string, sp: Record<string, string | string[] | undefined>, now: Date = new Date()): Promise<ResultContext> {
  const ctx = await loadReportContext(orgId, sp, now);
  // Ohne Buchhaltung gibt es keine Geschäftsjahre; offene Posten lassen sich trotzdem auch für das Vorjahr senden.
  const years = ctx.enabled ? ctx.years : [...new Set([...ctx.years, ctx.today.year - 1, ctx.today.year])].sort((a, b) => a - b);
  const wantedYear = firstParam(sp, "year") === String(ctx.year) ? ctx.year : undefined;
  const wantedPeriod = firstParam(sp, "period");
  const preset = defaultResultPeriod(years, ctx.today, wantedYear);
  const period = wantedPeriod !== undefined && isResultPeriod(wantedPeriod) ? wantedPeriod : preset.period;
  return { setUp: ctx.setUp, enabled: ctx.enabled, now: ctx.now, today: ctx.today, years, year: preset.year, period };
}
