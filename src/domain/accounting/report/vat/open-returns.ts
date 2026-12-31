/**
 * Noch nicht als uebermittelt oder woanders abgegeben markierte Umsatzsteuer-Meldungen (Vorjahr und laufendes Jahr, aelteste Frist zuerst):
 * abgelaufene Voranmeldungszeitraeume ab Buchfuehrungsbeginn und die Sondervorauszahlung des laufenden Jahres.
 * Zeitraum, Dauerfristverlaengerung und Fristen kommen aus denselben Regeln wie die Benachrichtigungen (`due-notify.ts`).
 * Nur lesend und ohne die Werte zu rechnen; ohne eingeschaltete Buchhaltung leer.
 */
import { dbInternal } from "@/lib/db";
import { berlinParts } from "@/lib/berlin-time";
import { readFiscalYearVat } from "../../fiscal-year";
import { listVatElsewhere } from "./elsewhere";
import { periodRange, reportPeriodsOf, specialPrepaymentDue, vatReturnDue, type ReportPeriod } from "../deadlines";

export interface OpenVatReturn {
  kind: "USTVA" | "SVZ";
  year: number;
  /** "01".."12" bzw. "Q1".."Q4"; bei der Sondervorauszahlung "SVZ". */
  period: ReportPeriod;
  /** Letzter Abgabetag `JJJJ-MM-TT`. */
  due: string;
  overdue: boolean;
}

/** `years`: andere Jahre als Vorjahr und laufendes Jahr (Checkliste zum Jahreswechsel). */
export async function openVatReturns(orgId: string, now: Date, years?: readonly number[]): Promise<OpenVatReturn[]> {
  const settings = await dbInternal.accountingSettings.findUnique({ where: { orgId }, select: { enabled: true, setupCompletedAt: true, bookkeepingStart: true } });
  if (!settings?.enabled || settings.setupCompletedAt === null) return [];
  const today = berlinParts(now);
  const todayUtc = Date.UTC(today.year, today.month - 1, today.day);
  const start = settings.bookkeepingStart?.getTime() ?? Number.NEGATIVE_INFINITY;
  const wanted = years ? [...years] : [today.year - 1, today.year];
  const [fiscalYears, snapshots, elsewhere] = await Promise.all([
    dbInternal.fiscalYear.findMany({ where: { orgId, year: { in: wanted } }, select: { year: true } }),
    dbInternal.taxReportSnapshot.findMany({ where: { orgId, kind: { in: ["USTVA", "SVZ"] }, year: { in: wanted } }, select: { kind: true, year: true, periodKey: true } }),
    listVatElsewhere(orgId, wanted),
  ]);
  const marked = new Set([...snapshots.map((s) => `${s.kind}:${s.year}:${s.periodKey}`), ...elsewhere.map((e) => `${e.kind}:${e.year}:${e.period}`)]);
  const out: (OpenVatReturn & { at: number })[] = [];
  const add = (kind: OpenVatReturn["kind"], year: number, period: string, due: Date): void => {
    if (marked.has(`${kind}:${year}:${period}`)) return;
    out.push({ kind, year, period, due: due.toISOString().slice(0, 10), overdue: due.getTime() < todayUtc, at: due.getTime() });
  };
  for (const { year } of fiscalYears) {
    const vat = await readFiscalYearVat(dbInternal, orgId, year);
    if (vat.vatPeriod === "NONE") continue;
    for (const period of reportPeriodsOf(vat.vatPeriod)) {
      const { to } = periodRange(year, period);
      if (to.getTime() <= start || to.getTime() > now.getTime()) continue;
      add("USTVA", year, period, vatReturnDue(year, period, vat.permanentExtension));
    }
    const svzDue = specialPrepaymentDue(year);
    if (year === today.year && vat.vatPeriod === "MONTH" && vat.permanentExtension && svzDue.getTime() >= start) add("SVZ", year, "SVZ", svzDue);
  }
  return out.sort((a, b) => a.at - b.at).map(({ kind, year, period, due, overdue }) => ({ kind, year, period, due, overdue }));
}
