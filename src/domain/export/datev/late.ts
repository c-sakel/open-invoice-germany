/**
 * Nachtraege: Belege und Zahlungen, deren Buchungsmonat bereits exportiert wurde, die aber in keinem Exportposten
 * stehen (rueckdatierte Gegenbuchung, spaet festgeschriebener Beleg mit altem Datum). Der Abgleich laeuft ueber die
 * Posten-Schluessel der Exportprotokolle, nie ueber Zeitstempel.
 */
import { berlinDateKey, berlinMidnight } from "@/lib/berlin-time";
import { dbInternal } from "@/lib/db";
import type { Prisma } from "@/generated/prisma/client";
import { docItemKey, paymentItemKey } from "./bookings";
import { listDocRefs, listPaymentRefs, monthOf, monthStartOf, type DocRef, type PaymentRef } from "./load";
import { getDatevSettings } from "./settings";
import { storedExportSchema } from "./stored";

type Tx = Prisma.TransactionClient;

const FINALIZE_MARGIN_MS = 24 * 60 * 60 * 1000;

export interface ExportedMonth {
  month: string;
  exportId: string;
  createdAt: Date;
  /** Zeitpunkt des ERSTEN Zeitraum-Laufs, der den Monat abdeckte (Wiederholungen aendern ihn nie). */
  firstCreatedAt: Date;
  /** Inhalts-Pruefsumme des Stapels dieses Monats im juengsten Lauf (ohne Kopfzeile). */
  contentSha256: string | null;
}

/** Je Monat der juengste Zeitraum-Lauf (Modus PERIOD), der ihn abdeckt. */
export async function exportedMonths(db: Tx, orgId: string): Promise<Map<string, ExportedMonth>> {
  const runs = await db.datevExport.findMany({
    where: { orgId, mode: "PERIOD", source: "DOCUMENT" },
    select: { id: true, fromMonth: true, toMonth: true, createdAt: true, filesJson: true },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });
  const out = new Map<string, ExportedMonth>();
  for (const run of runs) {
    let hashes: Record<string, string> = {};
    try {
      const parsed = storedExportSchema.safeParse(JSON.parse(run.filesJson));
      if (parsed.success) hashes = parsed.data.monthHashes;
    } catch {
      /* unlesbares Protokoll: ohne Pruefsummen */
    }
    for (let m = run.fromMonth; m <= run.toMonth; m = nextMonth(m)) {
      const first = out.get(m)?.firstCreatedAt ?? run.createdAt;
      out.set(m, { month: m, exportId: run.id, createdAt: run.createdAt, firstCreatedAt: first, contentSha256: hashes[m] ?? null });
    }
  }
  return out;
}

export function nextMonth(key: string): string {
  const [y, m] = key.split("-").map(Number);
  return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, "0")}`;
}

export interface SupplementCandidates {
  docs: DocRef[];
  payments: PaymentRef[];
}

/**
 * Posten der `months`, deren Schluessel in keinem Exportposten der Organisation vorkommt.
 * Zahlungen zaehlen nur in Monaten, deren Export nach dem Einschalten des Zahlungsexports entstand (`paymentsSince`):
 * Fruehere Exporte enthielten keine Zahlungen, die Kanzlei hat sie dann aus dem Kontoauszug gebucht (sonst Doppelbuchung).
 * `before`: nur Posten vor diesem Tag (Buchfuehrungsbeginn, siehe `documentExportLimit`).
 */
export async function supplementCandidates(
  db: Tx,
  orgId: string,
  months: ReadonlySet<string>,
  withPayments: boolean,
  paymentsSince: Date | null,
  coverage: ReadonlyMap<string, ExportedMonth>,
  now: Date,
  before: Date | null = null,
): Promise<SupplementCandidates> {
  if (months.size === 0) return { docs: [], payments: [] };
  const sorted = [...months].sort();
  const from = monthStartOf(sorted[0]);
  const to = exportEnd(monthStartOf(sorted[sorted.length - 1], 1), before);
  // Vorfilter fuer Belege: was lange vor dem fruehesten Lauf der betroffenen Monate festgeschrieben wurde, steht sicher in dessen Posten.
  // `finalizedAt` wird vor dem Commit gesetzt; ein Beleg, der waehrend eines Laufs auf dessen Sperre wartet, kann einen Zeitstempel
  // knapp vor dem Lauf tragen und trotzdem nicht in den Posten stehen. Daher ein Sicherheitsabstand; der Schluesselabgleich entscheidet.
  let since: Date | null = null;
  for (const m of sorted) {
    const c = coverage.get(m);
    if (!c) {
      since = null;
      break;
    }
    if (since === null || c.createdAt.getTime() < since.getTime()) since = c.createdAt;
  }
  if (since !== null) since = new Date(since.getTime() - FINALIZE_MARGIN_MS);
  const known = new Set((await db.datevExportItem.findMany({ where: { orgId, month: { in: sorted } }, select: { itemKey: true } })).map((i) => i.itemKey));
  const docs = (await listDocRefs(db, orgId, from, to, now, since)).filter((d) => months.has(monthOf(d.issueDate)) && !known.has(docItemKey(d.id)));
  const payMonths = new Set(
    sorted.filter((m) => {
      if (paymentsSince === null) return true;
      const c = coverage.get(m);
      return c !== undefined && c.firstCreatedAt.getTime() >= paymentsSince.getTime();
    }),
  );
  const payments =
    withPayments && payMonths.size > 0
      ? (await listPaymentRefs(db, orgId, from, to, now)).filter((p) => p.method !== "CREDIT_NOTE" && payMonths.has(monthOf(p.paidAt)) && !known.has(paymentItemKey(p.id)))
      : [];
  return { docs, payments };
}

/** Ende des Zeitraums, höchstens der Buchführungsbeginn. */
export function exportEnd(to: Date, before: Date | null): Date {
  return before !== null && before.getTime() < to.getTime() ? before : to;
}

/**
 * Hat die Buchhaltung den Export der Ausgangsseite abgelöst (eingeschaltet oder schon ein Stapel aus dem Journal übergeben)?
 * null = nein. Sonst gilt er nur noch für Vorgänge vor dem Buchführungsbeginn `before`: die bucht das Journal nie, ohne ihn
 * kämen sie nicht zur Kanzlei. Ab dem Beginn übergibt nur das Journal. Ohne Beginn (`before` null) bleibt er ganz gesperrt.
 */
export async function documentExportLimit(tx: Tx, orgId: string): Promise<{ before: Date | null } | null> {
  const settings = await tx.accountingSettings.findUnique({ where: { orgId }, select: { enabled: true, bookkeepingStart: true } });
  const replaced = settings?.enabled === true || (await tx.datevExport.count({ where: { orgId, source: "JOURNAL" } })) > 0;
  return replaced ? { before: settings?.bookkeepingStart ?? null } : null;
}

/** Gibt es festgeschriebene Belege oder Zahlungen vor dem Berliner Tag `day` (Buchfuehrungsbeginn), die nur dieser Export uebergibt? */
export async function hasItemsBefore(orgId: string, day: string): Promise<boolean> {
  const [y, m, d] = day.split("-").map(Number);
  const before = berlinMidnight(y, m, d);
  const finalized = { orgId, status: { not: "DRAFT" }, number: { not: null } } as const;
  return (
    (await dbInternal.invoice.findFirst({ where: { ...finalized, issueDate: { lt: before } }, select: { id: true } })) !== null ||
    (await dbInternal.payment.findFirst({ where: { paidAt: { lt: before }, invoice: finalized }, select: { id: true } })) !== null
  );
}

export interface DatevStatus {
  confirmed: boolean;
  /** Der Buchungsstapel kommt aus dem Journal der Buchhaltung; dieser Export gilt nur noch vor `replacedFrom`. */
  replacedByJournal: boolean;
  /** Buchführungsbeginn (Berliner Tag JJJJ-MM-TT), ab dem dieser Export gesperrt ist; null = nicht abgelöst oder kein Beginn. */
  replacedFrom: string | null;
  exportedMonths: { month: string; exportId: string; createdAt: Date }[];
  pendingLate: { month: string; count: number; amountCents: number }[];
}

export async function datevStatus(orgId: string, now: Date, db: Tx = dbInternal): Promise<DatevStatus> {
  const settings = await getDatevSettings(orgId, db);
  const limit = await documentExportLimit(db, orgId);
  const before = limit?.before ?? null;
  const coverage = await exportedMonths(db, orgId);
  const months = [...coverage.keys()].sort();
  const exported = months.map((m) => {
    const e = coverage.get(m)!;
    return { month: m, exportId: e.exportId, createdAt: e.createdAt };
  });
  const pending = new Map<string, { count: number; amountCents: number }>();
  if (months.length > 0 && (limit === null || before !== null)) {
    const cand = await supplementCandidates(db, orgId, new Set(months), settings.exportPayments, settings.exportPaymentsSince, coverage, now, before);
    const bump = (month: string, cents: number) => {
      const cur = pending.get(month) ?? { count: 0, amountCents: 0 };
      cur.count += 1;
      cur.amountCents += cents;
      pending.set(month, cur);
    };
    for (const d of cand.docs) bump(monthOf(d.issueDate), d.grossTotalCents);
    for (const p of cand.payments) bump(monthOf(p.paidAt), p.amountCents);
  }
  return {
    confirmed: settings.confirmed,
    replacedByJournal: limit !== null,
    replacedFrom: before === null ? null : berlinDateKey(before),
    exportedMonths: exported,
    pendingLate: [...pending.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([month, v]) => ({ month, ...v })),
  };
}
