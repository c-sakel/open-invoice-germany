/**
 * Eine Zahl je Karte der Auswertungen. Rein lesend und nacheinander gerechnet (die Berichte lesen in eigenen Transaktionen,
 * gleichzeitig würden sie sich nur gegenseitig aufhalten). Lässt sich eine Zahl nicht rechnen, bleibt die Karte ohne.
 */
import { dbInternal } from "@/lib/db";
import { berlinYear } from "@/lib/berlin-time";
import { formatCents } from "@/lib/money";
import { describeError } from "@/lib/safe-error";
import { AccountingError } from "@/domain/accounting/errors";
import { getFiscalYearVat } from "@/domain/accounting/fiscal-year";
import { getAdvisorSettings } from "@/domain/accounting/report/advisor/settings";
import { getBwa } from "@/domain/accounting/report/bwa/bwa";
import { defaultResultPeriod, resultPeriodLabel } from "@/domain/accounting/report/bwa/period";
import { getEuerReport } from "@/domain/accounting/report/euer/report";
import { getVatReturn } from "@/domain/accounting/report/vat/report";
import { getZmReport } from "@/domain/accounting/report/zm/report";
import { financeOverview } from "@/domain/reporting/finance-overview";
import { openItems } from "@/domain/reporting/open-items";
import type { ReportContext } from "./report-page";
import { defaultPeriod, euroWhole } from "./report-ui";

export interface Preview {
  label: string;
  value: string;
}

export function catalogPreviews(orgId: string, ctx: ReportContext): Record<string, Promise<Preview | null>> {
  let last: Promise<unknown> = Promise.resolve();
  const one = (build: () => Promise<Preview | null>): Promise<Preview | null> => {
    const p = last.then(build).catch((e: unknown) => {
      if (!(e instanceof AccountingError)) console.error("Auswertungen, Vorschau:", describeError(e));
      return null;
    });
    last = p;
    return p;
  };
  const { now } = ctx;
  const { year, period } = defaultResultPeriod(ctx.years, ctx.today);
  const out: Record<string, Promise<Preview | null>> = {
    "offene-posten": one(async () => {
      const r = await openItems(orgId, { side: "RECEIVABLE" }, { now });
      const eur = r.totals.find((t) => t.currency === "EUR") ?? r.totals[0];
      return eur === undefined ? { label: "Kunden schulden dir", value: "nichts" } : { label: "Kunden schulden dir", value: formatCents(eur.openCents, eur.currency) };
    }),
    uebersicht: one(async () => {
      const y = ctx.enabled ? year : berlinYear(now);
      return { label: `Ergebnis ${y}`, value: formatCents((await financeOverview(orgId, { year: y }, now)).totals.resultCents) };
    }),
    senden: one(async () => {
      const s = await getAdvisorSettings(orgId);
      return s.email === null ? { label: "Adresse", value: "noch nicht hinterlegt" } : { label: s.autoEnabled ? "Jeden Monat an" : "An", value: s.email };
    }),
  };
  if (!ctx.enabled) return out;
  const count = (label: string, n: () => Promise<number>): Promise<Preview | null> => one(async () => ({ label, value: (await n()).toLocaleString("de-DE") }));
  return {
    ...out,
    bwa: one(async () => ({ label: `Ergebnis ${resultPeriodLabel(period, year)}`, value: formatCents((await getBwa(orgId, { year, period, now })).totals.resultCents) })),
    journal: count(`Buchungen ${year}`, () => dbInternal.journalEntry.count({ where: { orgId, fiscalYear: year } })),
    kontenblatt: count("Konten mit Buchungen", () => dbInternal.ledgerAccount.count({ where: { orgId, lines: { some: {} } } })),
    umsatzsteuer: one(async () => {
      const unit = (await getFiscalYearVat(orgId, year)).vatPeriod;
      if (unit === "NONE") return { label: "Voranmeldung", value: "nicht nötig" };
      const p = defaultPeriod(unit, year, ctx.today);
      const r = await getVatReturn(orgId, { year, period: p, now });
      return r.kz83Cents === null ? null : { label: `${r.kz83Cents < 0 ? "Erstattung" : "Zu zahlen"} ${resultPeriodLabel(p, year)}`, value: formatCents(Math.abs(r.kz83Cents)) };
    }),
    zm: one(async () => {
      if (ctx.zmPeriod === null) return null;
      const p = defaultPeriod(ctx.zmPeriod, year, ctx.today);
      const r = await getZmReport(orgId, { year, period: p, now });
      return { label: resultPeriodLabel(p, year), value: r.rows.length === 0 ? "nichts zu melden" : euroWhole(r.rows.reduce((s, x) => s + x.euro, 0)) };
    }),
    euer: one(async () => {
      const r = await getEuerReport(orgId, { year, now });
      return r.totals.surplusCents === null ? null : { label: `${r.totals.surplusCents < 0 ? "Verlust" : "Gewinn"} ${year}`, value: formatCents(Math.abs(r.totals.surplusCents)) };
    }),
  };
}
