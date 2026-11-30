/**
 * Hinweise zur Zeitnaehe (§ 146 Abs. 1 AO): ungebuchte Eingangsbelege und liegengebliebene Buchungsaufgaben,
 * die aelter als `TIMELINESS_DAYS` sind. Reiner Hinweis, keine Sperre. Ohne eingeschaltete Buchhaltung leer.
 * Je Gruppe die Zahl und die aeltesten 20 (Id, Datum, Betrag); nie Notizen oder Freitexte.
 */
import { dbInternal } from "@/lib/db";
import { berlinMidnight, berlinParts } from "@/lib/berlin-time";
import { TIMELINESS_DAYS } from "./constants";

export const TIMELINESS_OLDEST = 20;

export interface TimelinessItem {
  id: string;
  /** Eingangsdatum des Belegs bzw. Anlagezeitpunkt der Aufgabe. */
  date: Date;
  /** Betrag in Cent (Brutto bzw. Zahlbetrag); null, wenn unbekannt. */
  amountCents: number | null;
}

export interface TimelinessGroup {
  count: number;
  oldest: TimelinessItem[];
}

export interface TimelinessView {
  enabled: boolean;
  days: number;
  unbookedDocuments: TimelinessGroup;
  openTasks: TimelinessGroup;
}

const EMPTY: TimelinessGroup = { count: 0, oldest: [] };

async function taskAmounts(orgId: string, tasks: { origin: string; originId: string }[]): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  const invoiceIds = tasks.filter((t) => t.origin === "INVOICE").map((t) => t.originId);
  const paymentIds = tasks.filter((t) => t.origin === "PAYMENT").map((t) => t.originId);
  if (invoiceIds.length > 0) {
    const rows = await dbInternal.invoice.findMany({ where: { orgId, id: { in: invoiceIds } }, select: { id: true, grossTotalCents: true } });
    for (const r of rows) out.set(`INVOICE:${r.id}`, r.grossTotalCents);
  }
  if (paymentIds.length > 0) {
    const rows = await dbInternal.payment.findMany({ where: { invoice: { orgId }, id: { in: paymentIds } }, select: { id: true, amountCents: true } });
    for (const r of rows) out.set(`PAYMENT:${r.id}`, r.amountCents);
  }
  return out;
}

export async function getTimeliness(orgId: string, opts: { now: Date }): Promise<TimelinessView> {
  const settings = await dbInternal.accountingSettings.findUnique({ where: { orgId }, select: { enabled: true, bookkeepingStart: true } });
  if (!settings?.enabled) return { enabled: false, days: TIMELINESS_DAYS, unbookedDocuments: EMPTY, openTasks: EMPTY };
  // "Aelter als 10 Tage" nach Berliner Kalendertagen: Eingang vor Mitternacht (Berlin) von heute - 10 Tage.
  const today = berlinParts(opts.now);
  const cutoff = berlinMidnight(today.year, today.month, today.day - TIMELINESS_DAYS);
  // Vor dem Buchfuehrungsbeginn muss nichts gebucht werden.
  const start = settings.bookkeepingStart;

  const docWhere = {
    orgId,
    bookedEntryId: null,
    docType: { not: "OTHER" },
    status: { not: "REJECTED" },
    duplicateOfId: null,
    receivedAt: { lt: cutoff, ...(start ? { gte: start } : {}) },
  };
  const [docCount, docs] = await Promise.all([
    dbInternal.incomingInvoice.count({ where: docWhere }),
    dbInternal.incomingInvoice.findMany({
      where: docWhere,
      orderBy: [{ receivedAt: "asc" }, { id: "asc" }],
      take: TIMELINESS_OLDEST,
      select: { id: true, receivedAt: true, grossCents: true, payableCents: true },
    }),
  ]);

  const taskWhere = { orgId, status: { in: ["PENDING", "BLOCKED"] }, createdAt: { lt: cutoff, ...(start ? { gte: start } : {}) } };
  const [taskCount, tasks] = await Promise.all([
    dbInternal.postingTask.count({ where: taskWhere }),
    dbInternal.postingTask.findMany({
      where: taskWhere,
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      take: TIMELINESS_OLDEST,
      select: { id: true, origin: true, originId: true, createdAt: true },
    }),
  ]);
  const amounts = await taskAmounts(orgId, tasks);

  return {
    enabled: true,
    days: TIMELINESS_DAYS,
    unbookedDocuments: {
      count: docCount,
      oldest: docs.map((d) => ({ id: d.id, date: d.receivedAt, amountCents: d.payableCents ?? d.grossCents })),
    },
    openTasks: {
      count: taskCount,
      oldest: tasks.map((t) => ({ id: t.id, date: t.createdAt, amountCents: amounts.get(`${t.origin}:${t.originId}`) ?? null })),
    },
  };
}
