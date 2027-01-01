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
import { getAccountBalances } from "@/domain/accounting/report/balances";
import { getBwa } from "@/domain/accounting/report/bwa/bwa";
import { defaultResultPeriod, resultPeriodLabel } from "@/domain/accounting/report/bwa/period";
import { getGuv } from "@/domain/accounting/report/bwa/guv";
import { getEuerReport, type EuerReport } from "@/domain/accounting/report/euer/report";
import { listTenDayCandidates } from "@/domain/accounting/report/euer/ten-day";
import { getVatReturn } from "@/domain/accounting/report/vat/report";
import { getZmReport } from "@/domain/accounting/report/zm/report";
import { startBalance } from "@/domain/forecast/balance";
import { loadOssConfig } from "@/domain/oss/config";
import { financeOverview, type FinanceOverview } from "@/domain/reporting/finance-overview";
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
  const financeYear = ctx.enabled ? year : berlinYear(now);
  const count = (label: string, n: () => Promise<number>): Promise<Preview | null> => one(async () => ({ label, value: (await n()).toLocaleString("de-DE") }));
  // Ein Ergebnis für zwei Karten, nur einmal gerechnet.
  let finance: Promise<FinanceOverview> | null = null;
  const overview = (): Promise<FinanceOverview> => (finance ??= financeOverview(orgId, { year: financeYear }, now));
  let euerResult: Promise<EuerReport> | null = null;
  const euer = (): Promise<EuerReport> => (euerResult ??= getEuerReport(orgId, { year, now }));
  const surplus = async (): Promise<Preview | null> => {
    const cents = (await euer()).totals.surplusCents;
    return cents === null ? null : { label: `${cents < 0 ? "Verlust" : "Gewinn"} ${year}`, value: formatCents(Math.abs(cents)) };
  };

  const always: Record<string, Promise<Preview | null>> = {
    uebersicht: one(async () => ({ label: `Ergebnis ${financeYear}`, value: formatCents((await overview()).totals.resultCents) })),
    "offene-posten": one(async () => {
      const r = await openItems(orgId, { side: "RECEIVABLE" }, { now });
      const total = r.totals.find((t) => t.currency === "EUR") ?? r.totals[0];
      return { label: "Kunden schulden dir", value: total === undefined ? "nichts" : formatCents(total.openCents, total.currency) };
    }),
    umsaetze: one(async () => ({ label: `Umsatz ${financeYear}`, value: formatCents((await overview()).totals.incomeNetCents) })),
    kostenstellen: count("Angelegt", () => dbInternal.costCenter.count({ where: { orgId, archivedAt: null } })),
    planung: one(async () => {
      const planned = await dbInternal.financePlanLine.count({ where: { orgId, year: ctx.today.year } });
      return { label: `Plan für ${ctx.today.year}`, value: planned === 0 ? "noch keiner" : "vorhanden" };
    }),
    geldvorschau: one(async () => {
      const { balance } = await startBalance(orgId, now);
      return balance === null ? { label: "Kontostand", value: "noch unbekannt" } : { label: "Kontostand", value: formatCents(balance.totalCents) };
    }),
    oss: one(async () => ({ label: "Teilnahme", value: (await loadOssConfig(orgId)).since === null ? "nein" : "ja" })),
    senden: one(async () => {
      const s = await getAdvisorSettings(orgId);
      return s.email === null ? { label: "Adresse", value: "noch nicht hinterlegt" } : { label: s.autoEnabled ? "Jeden Monat an" : "An", value: s.email };
    }),
  };
  if (!ctx.enabled) return always;
  return {
    ...always,
    bwa: one(async () => ({ label: `Ergebnis ${resultPeriodLabel(period, year)}`, value: formatCents((await getBwa(orgId, { year, period, now })).totals.resultCents) })),
    umsatzsteuer: one(async () => {
      const unit = (await getFiscalYearVat(orgId, year)).vatPeriod;
      if (unit === "NONE") return { label: "Voranmeldung", value: "nicht nötig" };
      const p = defaultPeriod(unit, year, ctx.today);
      const r = await getVatReturn(orgId, { year, period: p, now });
      return r.kz83Cents === null ? null : { label: `${r.kz83Cents < 0 ? "Erstattung" : "Zu zahlen"} ${resultPeriodLabel(p, year)}`, value: formatCents(Math.abs(r.kz83Cents)) };
    }),
    euer: one(surplus),
    kurzauswertung: one(surplus),
    zm: one(async () => {
      if (ctx.zmPeriod === null) return { label: "Meldezeitraum", value: "noch nicht gewählt" };
      const p = defaultPeriod(ctx.zmPeriod, year, ctx.today);
      const r = await getZmReport(orgId, { year, period: p, now });
      return { label: resultPeriodLabel(p, year), value: r.rows.length === 0 ? "nichts zu melden" : euroWhole(r.rows.reduce((s, x) => s + x.euro, 0)) };
    }),
    "zehn-tage": count("Noch zu entscheiden", async () => (await listTenDayCandidates(orgId, year)).filter((c) => c.decision === null).length),
    salden: one(async () => ({ label: `Summe Soll ${year}`, value: formatCents((await getAccountBalances(orgId, year)).totals.debitCents) })),
    kontenblatt: count("Konten mit Buchungen", () => dbInternal.ledgerAccount.count({ where: { orgId, lines: { some: {} } } })),
    guv: one(async () => ({ label: `Ergebnis ${year}`, value: formatCents((await getGuv(orgId, { year, period: "YEAR", now })).resultCents) })),
    journal: count(`Buchungen ${year}`, () => dbInternal.journalEntry.count({ where: { orgId, fiscalYear: year } })),
    handbuchung: count(`Von Hand gebucht ${year}`, () => dbInternal.journalEntry.count({ where: { orgId, fiscalYear: year, origin: "MANUAL" } })),
    perioden: count(`Abgeschlossene Monate ${year}`, () => dbInternal.accountingPeriod.count({ where: { orgId, year, status: "CLOSED" } })),
    datev: count("Bisher erstellt", () => dbInternal.datevExport.count({ where: { orgId, source: "JOURNAL" } })),
  };
}
