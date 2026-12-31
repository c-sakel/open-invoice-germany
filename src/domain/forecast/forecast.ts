/**
 * Geldvorschau fuer drei Monate: bekannter Kontostand plus erwartete Eingaenge und Ausgaenge. Eine Schaetzung, nur lesend.
 *
 * Vorsichtig gerechnet: Ueberfaellige Kundenrechnungen und Steuererstattungen stehen getrennt und zaehlen nicht mit;
 * ueberfaellige eigene Rechnungen zaehlen in dieser Woche. Jeder Betrag kommt nur aus einer Quelle: Ein Termin einer
 * regelmaessigen Ausgabe zaehlt nicht mehr, sobald sein Beleg oder seine Zahlung da ist.
 */
import { openIncomes } from "@/domain/income/reporting";
import { dbInternal } from "@/lib/db";
import { berlinDateKey, berlinParts } from "@/lib/berlin-time";
import { addIsoDays, formatIsoDayDe, isoDayOf, isoDaysBetween } from "@/lib/iso-day";
import { mulDivRoundHalfUp } from "@/lib/money";
import { bucketsFromLines, bucketsGrossTotalCents } from "@/lib/pricing/partial";
import { computeLineNet } from "@/lib/pricing/line";
import { nextStichtag, type RecurInterval } from "@/lib/recurring";
import { ZERO_TAX_SCHEMES } from "@/lib/tax";
import { readFiscalYearVat } from "@/domain/accounting/fiscal-year";
import { AccountingError } from "@/domain/accounting/errors";
import { periodRange, reportPeriodsOf, specialPrepaymentDue, vatReturnDue } from "@/domain/accounting/report/deadlines";
import { USTVA_FORM_YEARS } from "@/domain/accounting/report/forms";
import { getSpecialPrepayment } from "@/domain/accounting/report/vat/prepayment";
import { getVatReturn } from "@/domain/accounting/report/vat/report";
import { listExpenses } from "@/domain/expense/overview";
import { openAmountCents } from "@/domain/invoice/amounts";
import { openSupplierInvoices } from "@/domain/transfer/payables";
import { EXPENSE_INTERVAL_LABELS } from "@/schemas/expense";
import { startBalance, type StartBalance } from "./balance";
import { buildWeeks, forecastWeeks, type ForecastItem, type ForecastWeek } from "./weeks";

/** Ohne Faelligkeit rechnet die Vorschau mit so vielen Tagen nach dem Belegdatum. */
const DEFAULT_TERMS_DAYS = 14;
/** So lange zaehlt ein ausgebliebener Termin einer regelmaessigen Ausgabe noch in dieser Woche. */
const LATE_EXPENSE_DAYS = 14;
const VAT_AVERAGE_PERIODS = 3;
const STALE_DAYS = 7;
const MAX_RUNS = 200;

export interface Forecast {
  today: string;
  until: string;
  /** null = Kontostand unbekannt, dann gibt es keine Wochen. */
  balance: StartBalance | null;
  weeks: ForecastWeek[];
  /** Erwartet, aber vorsichtshalber nicht eingerechnet. */
  overdueInvoices: ForecastItem[];
  hints: string[];
}

interface Part {
  items: ForecastItem[];
  hints: string[];
}

const plural = (n: number, one: string, many: string) => (n === 1 ? `1 ${one}` : `${n} ${many}`);

async function invoiceItems(orgId: string, today: string): Promise<Part & { overdue: ForecastItem[] }> {
  const rows = await dbInternal.invoice.findMany({
    where: { orgId, type: { not: "CREDIT_NOTE" }, status: { in: ["FINALIZED", "SENT", "PARTIALLY_PAID"] } },
    select: { id: true, number: true, type: true, currency: true, dueDate: true, issueDate: true, grossTotalCents: true, paidAmountCents: true, payableCents: true, customer: { select: { name: true } } },
    orderBy: { id: "asc" },
  });
  const items: ForecastItem[] = [];
  const overdue: ForecastItem[] = [];
  let foreign = 0;
  for (const r of rows) {
    const cents = openAmountCents(r);
    if (cents <= 0) continue;
    if (r.currency !== "EUR") {
      foreign++;
      continue;
    }
    const day = r.dueDate ? berlinDateKey(r.dueDate) : addIsoDays(berlinDateKey(r.issueDate), DEFAULT_TERMS_DAYS);
    const item: ForecastItem = { kind: "INVOICE", day, label: `Rechnung ${r.number ?? ""} an ${r.customer.name}`, note: r.dueDate ? null : `ohne Fälligkeit, gerechnet mit ${DEFAULT_TERMS_DAYS} Tagen`, href: `/rechnungen/${r.id}`, cents };
    (day < today ? overdue : items).push(item);
  }
  for (const r of await openIncomes(orgId)) {
    const day = r.dueDate ? berlinDateKey(r.dueDate) : addIsoDays(berlinDateKey(r.issueDate), DEFAULT_TERMS_DAYS);
    const label = `${r.number ? `Hochgeladene Rechnung ${r.number}` : "Einnahme"}${r.partner ? `, ${r.partner}` : ""}`;
    (day < today ? overdue : items).push({ kind: "INVOICE", day, label, note: r.dueDate ? null : `ohne Fälligkeit, gerechnet mit ${DEFAULT_TERMS_DAYS} Tagen`, href: `/einnahmen/${r.id}`, cents: r.openCents });
  }
  return { items, overdue: overdue.sort((a, b) => a.day.localeCompare(b.day)), hints: foreign > 0 ? [`${plural(foreign, "offene Rechnung", "offene Rechnungen")} in anderer Währung ${foreign === 1 ? "ist" : "sind"} nicht enthalten.`] : [] };
}

async function subscriptionItems(orgId: string, today: string, until: string): Promise<Part> {
  const rows = await dbInternal.recurringInvoice.findMany({
    where: { orgId, status: "ACTIVE" },
    select: {
      id: true, title: true, interval: true, intervalCount: true, anchorDay: true, nextRunDate: true, endDate: true, maxRuns: true, issuedCount: true, taxScheme: true, currency: true, paymentTermsDays: true,
      customer: { select: { name: true } },
      lines: { select: { lineType: true, billing: true, quantityMilli: true, unitNetPriceCents: true, unitNetPriceMilliCents: true, discountPermille: true, discountCents: true, taxRate: true, taxCategory: true } },
    },
    orderBy: { id: "asc" },
  });
  const items: ForecastItem[] = [];
  let foreign = 0;
  let usage = 0;
  for (const s of rows) {
    if (s.currency !== "EUR") {
      foreign++;
      continue;
    }
    if (s.lines.some((l) => l.billing === "USAGE")) usage++;
    const lines = s.lines.filter((l) => l.lineType === "ITEM" && l.billing !== "USAGE");
    const cents = bucketsGrossTotalCents(bucketsFromLines(lines.map((l) => ({ taxCategory: l.taxCategory, taxRate: ZERO_TAX_SCHEMES.has(s.taxScheme) ? 0 : l.taxRate, lineNetCents: computeLineNet(l).lineNetCents }))));
    if (cents <= 0) continue;
    let run = s.nextRunDate;
    for (let k = 0; k < MAX_RUNS; k++) {
      const runDay = berlinDateKey(run);
      if ((s.endDate !== null && runDay > berlinDateKey(s.endDate)) || (s.maxRuns !== null && s.issuedCount + k >= s.maxRuns)) break;
      const day = addIsoDays(runDay < today ? today : runDay, s.paymentTermsDays);
      if (runDay > until) break;
      if (day <= until) items.push({ kind: "SUBSCRIPTION", day, label: `${s.title}, ${s.customer.name}`, note: `Abo-Rechnung vom ${formatIsoDayDe(runDay)}, zahlbar in ${s.paymentTermsDays} Tagen`, href: `/abos/${s.id}`, cents });
      run = nextStichtag(run, s.interval as RecurInterval, s.intervalCount, s.anchorDay);
    }
  }
  return {
    items,
    hints: [
      ...(foreign > 0 ? [`${plural(foreign, "Abo", "Abos")} in anderer Währung ${foreign === 1 ? "ist" : "sind"} nicht enthalten.`] : []),
      ...(usage > 0 ? [`Bei ${plural(usage, "Abo", "Abos")} fehlt der Verbrauch, weil er erst bei der Abrechnung feststeht.`] : []),
    ],
  };
}

async function receiptItems(orgId: string, today: string): Promise<Part> {
  const rows = await openSupplierInvoices(orgId);
  const prepared = new Map(
    (await dbInternal.paymentOrderItem.findMany({ where: { orgId, activeKey: { not: null } }, select: { activeKey: true, amountCents: true, order: { select: { executionDate: true } } } })).map((i) => [i.activeKey!, { cents: i.amountCents, day: isoDayOf(i.order.executionDate) }]),
  );
  const items: ForecastItem[] = [];
  let foreign = 0;
  for (const r of rows) {
    if (r.currency !== "EUR") {
      foreign++;
      continue;
    }
    const order = prepared.get(r.id);
    const due = r.due ?? addIsoDays(r.issueDate ? berlinDateKey(r.issueDate) : today, DEFAULT_TERMS_DAYS);
    const day = order?.day ?? due;
    const note = order ? "Überweisung vorbereitet" : r.due === null ? `ohne Fälligkeit, gerechnet mit ${DEFAULT_TERMS_DAYS} Tagen` : due < today ? `fällig seit ${formatIsoDayDe(due)}` : null;
    items.push({ kind: "RECEIPT", day: day < today ? today : day, label: `${r.supplierName ?? "Unbekannter Lieferant"}${r.number ? ` ${r.number}` : ""}`, note, href: `/eingang/${r.id}`, cents: -(order ? Math.min(order.cents, r.openCents) : r.openCents) });
  }
  return { items, hints: foreign > 0 ? [`${plural(foreign, "offener Beleg", "offene Belege")} in anderer Währung ${foreign === 1 ? "ist" : "sind"} nicht enthalten.`] : [] };
}

async function expenseItems(orgId: string, today: string, until: string, now: Date): Promise<ForecastItem[]> {
  const from = addIsoDays(today, -LATE_EXPENSE_DAYS);
  return (await listExpenses(orgId, now, until)).flatMap((e) =>
    e.status !== "ACTIVE"
      ? []
      : e.occurrences
          .filter((o) => o.receipt === null && o.payment === null && o.state !== "SKIPPED" && o.due >= from && o.due <= until)
          .map((o): ForecastItem => ({ kind: "EXPENSE", day: o.due < today ? today : o.due, label: e.name, note: o.due < today ? `${EXPENSE_INTERVAL_LABELS[e.interval]}, erwartet am ${formatIsoDayDe(o.due)}` : EXPENSE_INTERVAL_LABELS[e.interval], href: `/buchhaltung/regelmaessig/${e.id}`, cents: -e.amountCents })),
  );
}

/** Fuer die Schaetzung genuegt die neueste bekannte Formulartabelle, wenn die des Jahres noch fehlt. */
const formYearFor = (year: number): number => (USTVA_FORM_YEARS.includes(year) ? year : USTVA_FORM_YEARS.at(-1)!);

/** Umsatzsteuer: abgelaufene Zeitraeume mit ihrem Wert, laufende und kuenftige mit dem Mittel der letzten Zeitraeume. */
async function vatItems(orgId: string, today: string, until: string, now: Date): Promise<Part> {
  const [org, settings] = await Promise.all([
    dbInternal.organization.findUniqueOrThrow({ where: { id: orgId }, select: { smallBusiness: true } }),
    dbInternal.accountingSettings.findUnique({ where: { orgId }, select: { enabled: true, setupCompletedAt: true, bookkeepingStart: true } }),
  ]);
  if (org.smallBusiness) return { items: [], hints: [] };
  if (!settings?.enabled || settings.setupCompletedAt === null) return { items: [], hints: ["Umsatzsteuer ist nicht enthalten. Sie lässt sich erst mit eingeschalteter Buchhaltung schätzen."] };

  const thisYear = berlinParts(now).year;
  const start = settings.bookkeepingStart?.getTime() ?? Number.NEGATIVE_INFINITY;
  const items: ForecastItem[] = [];
  const hints: string[] = [];
  const periods: { year: number; period: string; due: string; ended: boolean }[] = [];
  const years = new Set((await dbInternal.fiscalYear.findMany({ where: { orgId, year: { in: [thisYear - 1, thisYear, thisYear + 1] } }, select: { year: true } })).map((y) => y.year));
  // Noch nicht angelegtes Geschaeftsjahr: wie das Jahr davor.
  let vat: Awaited<ReturnType<typeof readFiscalYearVat>> | null = null;
  for (const year of [thisYear - 1, thisYear, thisYear + 1]) {
    if (years.has(year)) vat = await readFiscalYearVat(dbInternal, orgId, year);
    if (vat === null || vat.vatPeriod === "NONE") continue;
    for (const period of reportPeriodsOf(vat.vatPeriod)) {
      const { to } = periodRange(year, period);
      if (to.getTime() <= start) continue;
      periods.push({ year, period, due: isoDayOf(vatReturnDue(year, period, vat.permanentExtension)), ended: to.getTime() <= now.getTime() });
    }
    const svz = isoDayOf(specialPrepaymentDue(year));
    if (vat.vatPeriod === "MONTH" && vat.permanentExtension && svz >= today && svz <= until) {
      const view = await getSpecialPrepayment(orgId, year, { formYear: formYearFor(year - 1), now }).catch(accountingOnly);
      const cents = view?.storedCents ?? view?.suggestion?.cents ?? null;
      if (cents === null) hints.push(`Die Sondervorauszahlung ${year} fehlt, ihr Betrag steht noch nicht fest.`);
      else if (cents > 0) items.push({ kind: "VAT", day: svz, label: `Sondervorauszahlung ${year}`, note: null, href: "/buchhaltung/umsatzsteuer", cents: -cents });
    }
  }
  const upcoming = periods.filter((p) => p.due >= today && p.due <= until);
  if (upcoming.length === 0) return { items, hints };

  const ended = periods.filter((p) => p.ended);
  const needed = new Set([...ended.slice(-VAT_AVERAGE_PERIODS), ...upcoming.filter((p) => p.ended)]);
  const values = new Map<string, number>();
  for (const p of needed) {
    const report = await getVatReturn(orgId, { year: p.year, period: p.period, formYear: formYearFor(p.year), now }).catch(accountingOnly);
    if (report?.kz83Cents != null) values.set(`${p.year}-${p.period}`, report.kz83Cents);
  }
  const known = ended.slice(-VAT_AVERAGE_PERIODS).flatMap((p) => values.get(`${p.year}-${p.period}`) ?? []);
  const average = known.length === 0 ? null : mulDivRoundHalfUp(known.reduce((sum, c) => sum + c, 0), 1, known.length);
  let missing = 0;
  let refunds = 0;
  for (const p of upcoming) {
    const own = p.ended ? (values.get(`${p.year}-${p.period}`) ?? null) : null;
    const cents = own ?? average;
    if (cents === null) missing++;
    else if (cents < 0) refunds++;
    else if (cents > 0) {
      const name = p.period.startsWith("Q") ? `${p.period.slice(1)}. Quartal ${p.year}` : `${p.period}/${p.year}`;
      items.push({ kind: "VAT", day: p.due, label: `Umsatzsteuer ${name}`, note: own === null ? `geschätzt, Mittel aus ${plural(known.length, "Zeitraum", "Zeiträumen")}` : "aus den Buchungen, vor der Abgabe prüfen", href: "/buchhaltung/umsatzsteuer", cents: -cents });
    }
  }
  if (missing > 0) hints.push("Umsatzsteuer ist nicht vollständig enthalten, weil noch kein abgeschlossener Zeitraum da ist.");
  if (refunds > 0) hints.push("Eine mögliche Umsatzsteuer-Erstattung ist nicht eingerechnet.");
  return { items, hints };
}

const accountingOnly = (e: unknown): null => {
  if (e instanceof AccountingError) return null;
  throw e;
};

export async function cashForecast(orgId: string, now: Date = new Date()): Promise<Forecast> {
  const today = berlinDateKey(now);
  const until = forecastWeeks(today).at(-1)!.to;
  const { balance, withoutBalance } = await startBalance(orgId, now);
  if (balance === null) return { today, until, balance, weeks: [], overdueInvoices: [], hints: [] };
  const [invoices, subscriptions, receipts, expenses, vat, unassigned] = await Promise.all([
    invoiceItems(orgId, today),
    subscriptionItems(orgId, today, until),
    receiptItems(orgId, today),
    expenseItems(orgId, today, until, now),
    vatItems(orgId, today, until, now),
    dbInternal.bankTransaction.count({ where: { orgId, status: { in: ["OPEN", "PARTIAL"] } } }),
  ]);
  const age = isoDaysBetween(balance.asOf, today);
  return {
    today,
    until,
    balance,
    weeks: buildWeeks(today, balance.totalCents, [...invoices.items, ...subscriptions.items, ...receipts.items, ...expenses, ...vat.items]),
    overdueInvoices: invoices.overdue,
    hints: [
      ...(age > STALE_DAYS ? [`Der Kontostand ist ${age} Tage alt. Bitte neue Umsätze einlesen oder den Stand eintragen.`] : []),
      ...(withoutBalance.length > 0 ? [`Ohne Kontostand und deshalb nicht enthalten: ${withoutBalance.join(", ")}.`] : []),
      ...(unassigned > 0 ? [`${plural(unassigned, "Zahlung ist", "Zahlungen sind")} noch nicht zugeordnet. Bis dahin kann eine schon bezahlte Rechnung doppelt zählen.`] : []),
      ...invoices.hints,
      ...subscriptions.hints,
      ...receipts.hints,
      ...vat.hints,
    ],
  };
}
