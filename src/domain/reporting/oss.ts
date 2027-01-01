/**
 * Auswertung der OSS-Schwelle (Phase 16e, § 3c Abs. 4 UStG). Rein lesend, org-gescoped. Liest
 * festgeschriebene Belege des Vorjahrs und des Auswertungsjahres samt Bezugsbelegen (Original einer
 * Gutschrift, Abschlaege einer Schlussrechnung); die Rechenlogik liegt in `oss-calc.ts`.
 */
import { dbInternal } from "@/lib/db";
import { loadDocumentSettings } from "@/domain/document/settings";
import { buyerSnapshotSchema } from "@/schemas";
import { OSS_NOTICE, type OssCountMode } from "@/schemas/oss";
import { aggregateOssYear, isOssBuyer, ossLevel, OSS_THRESHOLD_CENTS, type OssDoc, type OssLevel, type OssYearSum } from "./oss-calc";
import { incomeSign } from "@/domain/income/types";
import { berlinDateKey, berlinYear, berlinYearStart } from "@/lib/berlin-time";
import { isOssActiveOn } from "@/domain/oss/classify";
import { loadOssConfig } from "@/domain/oss/config";

export type OssThreshold = {
  thresholdCents: number;
  warnPercent: number;
  mode: OssCountMode;
  level: OssLevel;
  previousYearExceeded: boolean;
  current: OssYearSum;
  previous: OssYearSum;
  notice: string;
  /** Erster Tag im One-Stop-Shop (`JJJJ-MM-TT`), sobald er erreicht ist: Die Schwelle spielt dann keine Rolle mehr. */
  ossSince: string | null;
};

function docSelect(withLines: boolean) {
  return {
    id: true,
    type: true,
    currency: true,
    issueDate: true,
    deliveryDate: true,
    deliveryEnd: true,
    buyerSnapshotJson: true,
    netTotalCents: true,
    netTotalEurCents: true,
    fxRateMicros: true,
    documentDiscountPermille: true,
    documentDiscountCents: true,
    documentChargePermille: true,
    documentChargeCents: true,
    correctsInvoiceId: true,
    // Positionen nur im Modus BY_PRODUCT noetig (take 0 -> leere Liste, gleicher Ergebnistyp).
    lines: { select: { lineType: true, lineNetCents: true, ossCategory: true }, take: withLines ? undefined : 0 },
    finalDeductions: { select: { downpaymentInvoiceId: true, netCents: true } },
  } as const;
}

type OssRow = NonNullable<Awaited<ReturnType<typeof loadRows>>>[number];

function loadRows(where: Record<string, unknown>, withLines: boolean) {
  return dbInternal.invoice.findMany({ where, select: docSelect(withLines) });
}

function toDoc(row: OssRow): OssDoc {
  const deductedNetCents = new Map<string, number>();
  for (const d of row.finalDeductions) deductedNetCents.set(d.downpaymentInvoiceId, (deductedNetCents.get(d.downpaymentInvoiceId) ?? 0) + d.netCents);
  let buyer: OssDoc["buyer"] = null;
  if (row.buyerSnapshotJson) {
    try {
      const parsed = buyerSnapshotSchema.safeParse(JSON.parse(row.buyerSnapshotJson));
      if (parsed.success) buyer = { countryCode: parsed.data.countryCode, vatId: parsed.data.vatId };
    } catch {
      buyer = null;
    }
  }
  return {
    id: row.id,
    type: row.type,
    currency: row.currency,
    issueDate: row.issueDate,
    deliveryDate: row.deliveryDate,
    deliveryEnd: row.deliveryEnd,
    buyer,
    netTotalCents: row.netTotalCents,
    netTotalEurCents: row.netTotalEurCents,
    fxRateMicros: row.fxRateMicros,
    documentDiscountPermille: row.documentDiscountPermille,
    documentDiscountCents: row.documentDiscountCents,
    documentChargePermille: row.documentChargePermille,
    documentChargeCents: row.documentChargeCents,
    lines: row.lines,
    correctsInvoiceId: row.correctsInvoiceId,
    deductedDownpaymentIds: [...deductedNetCents.keys()],
    deductedNetCents,
  };
}

function referencedIds(docs: Iterable<OssDoc>): Set<string> {
  const ids = new Set<string>();
  for (const d of docs) {
    if (d.correctsInvoiceId) ids.add(d.correctsInvoiceId);
    for (const id of d.deductedDownpaymentIds) ids.add(id);
  }
  return ids;
}

interface OssIncome {
  year: number;
  countryCode: string;
  netCents: number;
}

/** Verkaeufe an EU-Privatkunden ohne eigene Rechnung (z. B. aus einem Onlineshop); Korrekturen mindern. */
async function ossIncomes(orgId: string, range: { gte: Date; lt: Date }): Promise<OssIncome[]> {
  const rows = await dbInternal.externalIncome.findMany({
    where: { orgId, status: "CONFIRMED", taxScheme: "REGULAR", buyerCountry: { not: null }, issueDate: range },
    select: { kind: true, issueDate: true, buyerCountry: true, buyerVatId: true, netCents: true },
  });
  return rows.flatMap((r) => (r.issueDate !== null && isOssBuyer({ countryCode: r.buyerCountry ?? "", vatId: r.buyerVatId }) ? [{ year: berlinYear(r.issueDate), countryCode: r.buyerCountry ?? "", netCents: incomeSign(r.kind) * r.netCents }] : []));
}

function withIncomes(sum: OssYearSum, incomes: readonly OssIncome[]): OssYearSum {
  const own = incomes.filter((i) => i.year === sum.year);
  if (own.length === 0) return sum;
  const byCountry = new Map(sum.byCountry.map((c) => [c.countryCode, c.netEurCents]));
  for (const i of own) byCountry.set(i.countryCode, (byCountry.get(i.countryCode) ?? 0) + i.netCents);
  const netEurCents = sum.netEurCents + own.reduce((s, i) => s + i.netCents, 0);
  return {
    ...sum,
    netEurCents,
    percent: Math.floor((Math.max(0, netEurCents) * 100) / OSS_THRESHOLD_CENTS),
    documentCount: sum.documentCount + own.length,
    byCountry: [...byCountry].map(([countryCode, net]) => ({ countryCode, netEurCents: net })).filter((c) => c.netEurCents !== 0).sort((a, b) => b.netEurCents - a.netEurCents || a.countryCode.localeCompare(b.countryCode)),
  };
}

export async function ossThreshold(orgId: string, year: number, now: Date = new Date()): Promise<OssThreshold> {
  const [settings, config] = await Promise.all([loadDocumentSettings(orgId), loadOssConfig(orgId)]);
  const mode = settings.ossCountMode;
  const withLines = mode === "BY_PRODUCT";
  const start = berlinYearStart(year - 1);
  const end = berlinYearStart(year + 1);
  const range = { gte: start, lt: end };

  const mainRows = await loadRows(
    { orgId, status: { not: "DRAFT" }, OR: [{ issueDate: range }, { deliveryDate: range }, { deliveryEnd: range }] },
    withLines,
  );
  const docs = mainRows.map(toDoc);

  // Bezugsbelege (Hauptbelege ebenfalls): hoechstens zwei Runden, z. B. Gutschrift -> Schlussrechnung -> Abschlaege.
  const related = new Map<string, OssDoc>(docs.map((d) => [d.id, d]));
  let frontier: Iterable<OssDoc> = docs;
  for (let round = 0; round < 2; round += 1) {
    const missing = [...referencedIds(frontier)].filter((id) => !related.has(id));
    if (missing.length === 0) break;
    const rows = await loadRows({ orgId, id: { in: missing } }, withLines);
    const loaded = rows.map(toDoc);
    for (const d of loaded) related.set(d.id, d);
    frontier = loaded;
  }

  const incomes = await ossIncomes(orgId, range);
  const current = withIncomes(aggregateOssYear(docs, related, mode, year), incomes);
  const previous = withIncomes(aggregateOssYear(docs, related, mode, year - 1), incomes);
  return {
    thresholdCents: OSS_THRESHOLD_CENTS,
    warnPercent: settings.ossWarnPercent,
    mode,
    level: ossLevel(current.netEurCents, previous.netEurCents, settings.ossWarnPercent),
    previousYearExceeded: previous.netEurCents > OSS_THRESHOLD_CENTS,
    current,
    previous,
    notice: OSS_NOTICE,
    ossSince: config.since !== null && isOssActiveOn(config, now) ? berlinDateKey(config.since) : null,
  };
}
