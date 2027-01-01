/**
 * OSS-Meldung eines Quartals aus Rechnungen und Einnahmen ohne eigene Rechnung (nur lesend). Die Auswertung braucht keine eingeschaltete Buchhaltung; sie nutzt
 * dieselbe Einordnung wie der Buchungslauf (`classify.ts`).
 *
 * Abschlagsrechnungen zählen erst mit der Schlussrechnung (Hinweis in der Meldung). Skonto und dessen Gegenbuchung mindern bzw.
 * erhöhen den Umsatz der Rechnung.
 */
import { dbInternal } from "@/lib/db";
import { chunkIds } from "@/lib/id-filter";
import { berlinDateKey } from "@/lib/berlin-time";
import { mulDivRoundHalfUp } from "@/lib/money";
import { allocateProportional } from "@/lib/pricing/allocate";
import { countryName } from "@/lib/countries";
import { toEurCents } from "@/domain/fx/convert";
import { fxStichtag } from "@/domain/fx/pick-rate";
import { isOssBuyer } from "@/domain/reporting/oss-calc";
import { loadDocInputs } from "@/domain/export/datev/load";
import { groupsInEur } from "@/domain/accounting/posting/outgoing";
import { valuesSha256 } from "@/domain/accounting/report/canonical";
import { ossKindWeights, ossVerdict, splitOssAmounts, type OssConfig } from "./classify";
import { loadOssConfig } from "./config";
import { loadOssSources, parseOssBuyer } from "./source";
import { ossDue, quarterEnded, quarterIndex, quarterOf, quarterOfIndex, type OssQuarter } from "./quarters";
import { declaredQuarter, ossCanonicalValues, ossFigures, type OssEvent, type OssFigures, type SubmittedAt } from "./report-calc";
import { rateToBasisPoints, standardRateBasisPoints } from "./standard-rates";

/** Zulässige Abweichung der Steuer vom gerechneten Betrag je Zeile (Prüfung des BZSt-Portals beim Import): 5 €. */
const TAX_TOLERANCE_CENTS = 500;
/** Berichtigungen sind nur drei Jahre lang über den One-Stop-Shop möglich. */
const CORRECTION_QUARTERS = 12;

export interface OssInvoiceRef {
  id: string;
  number: string;
  day: string;
  countryCode: string;
  rateBasisPoints: number;
}

export type OssNoticeCode = "NIL_RETURN" | "NOT_ENDED" | "UNDECIDED" | "WITHOUT_EUR" | "UNREADABLE" | "DOWNPAYMENT" | "FOREIGN_CURRENCY" | "BOOKED_GERMAN" | "TAX_DEVIATION" | "OLD_CORRECTION" | "RATE_ABOVE_STANDARD" | "REFUND";

export interface OssNotice {
  code: OssNoticeCode;
  text: string;
}

export interface OssReport extends OssFigures {
  year: number;
  quarter: number;
  dueOn: string;
  ended: boolean;
  /** Kein Umsatz und keine Berichtigung: Es ist trotzdem eine Nullmeldung nötig. */
  nil: boolean;
  /** Rechnungen mit 19 % oder 7 %, zu denen noch eine Antwort fehlt; sie sind in den Summen nicht enthalten. */
  undecided: OssInvoiceRef[];
  notices: OssNotice[];
  valuesSha256: string;
  submission: { at: string; by: string; changed: boolean } | null;
}

interface Loaded {
  events: OssEvent[];
  undecided: (OssInvoiceRef & { declared: number })[];
  submitted: SubmittedAt;
  withoutEur: { declared: number }[];
  unreadable: { declared: number }[];
  foreignCurrency: { declared: number }[];
  bookedGerman: { number: string; declared: number }[];
  openDownpayments: string[];
}

async function candidateIds(orgId: string, since: Date): Promise<string[]> {
  const rows = await dbInternal.invoice.findMany({
    where: { orgId, status: { not: "DRAFT" }, number: { not: null }, taxScheme: "REGULAR", OR: [{ issueDate: { gte: since } }, { deliveryDate: { gte: since } }, { deliveryEnd: { gte: since } }] },
    select: { id: true, buyerSnapshotJson: true },
  });
  return rows.filter((r) => isOssBuyer(parseOssBuyer(r.buyerSnapshotJson))).map((r) => r.id);
}

async function load(orgId: string, config: OssConfig & { since: Date }, submitted: SubmittedAt): Promise<Loaded> {
  const out: Loaded = { events: [], undecided: [], submitted, withoutEur: [], unreadable: [], foreignCurrency: [], bookedGerman: [], openDownpayments: [] };
  const ids = await candidateIds(orgId, config.since);
  for (const chunk of chunkIds(ids, 300)) await loadChunk(orgId, config, chunk, out);
  await loadIncomes(orgId, config.since, out);
  return out;
}

/** Einnahmen ohne eigene Rechnung im One-Stop-Shop, z. B. Verkaeufe aus einem Onlineshop; Korrekturen und Skonto mindern. */
async function loadIncomes(orgId: string, since: Date, out: Loaded): Promise<void> {
  const rows = await dbInternal.externalIncome.findMany({
    where: { orgId, status: "CONFIRMED", ossKind: { not: null }, buyerCountry: { not: null }, issueDate: { not: null } },
    select: {
      kind: true, issueDate: true, deliveryDate: true, buyerCountry: true, ossKind: true, confirmedAt: true, createdAt: true, grossCents: true, lines: { select: { taxRate: true, netCents: true, taxCents: true } },
      corrects: { select: { issueDate: true, deliveryDate: true } },
      payments: { where: { skontoCents: { gt: 0 } }, select: { skontoCents: true, paidAt: true, createdAt: true, reversesPaymentId: true } },
    },
  });
  for (const r of rows) {
    if (r.issueDate === null || r.buyerCountry === null) continue;
    const sign = r.kind === "CREDIT_NOTE" ? -1 : 1;
    // Eine Korrektur berichtigt den Zeitraum der urspruenglichen Lieferung.
    const supply = r.corrects ? (r.corrects.deliveryDate ?? r.corrects.issueDate ?? r.issueDate) : (r.deliveryDate ?? r.issueDate);
    if (berlinDateKey(supply) < berlinDateKey(since)) continue;
    const base = { period: quarterOf(supply), countryCode: r.buyerCountry, kind: r.ossKind === "GOODS" ? ("GOODS" as const) : ("SERVICE" as const) };
    for (const l of r.lines) out.events.push({ ...base, docDay: berlinDateKey(r.issueDate), recordedAt: r.confirmedAt ?? r.createdAt, rateBasisPoints: rateToBasisPoints(l.taxRate), netCents: sign * l.netCents, taxCents: sign * l.taxCents });
    for (const p of r.payments) {
      const shares = allocateProportional(p.skontoCents, r.lines.map((l) => l.netCents + l.taxCents));
      r.lines.forEach((l, i) => {
        const share = shares[i] ?? 0;
        const gross = l.netCents + l.taxCents;
        if (share === 0 || gross <= 0) return;
        const tax = mulDivRoundHalfUp(share, l.taxCents, gross);
        const dir = p.reversesPaymentId === null ? -1 : 1;
        out.events.push({ ...base, docDay: berlinDateKey(p.paidAt), recordedAt: p.createdAt, rateBasisPoints: rateToBasisPoints(l.taxRate), netCents: dir * (share - tax), taxCents: dir * tax });
      });
    }
  }
}

async function loadChunk(orgId: string, config: OssConfig & { since: Date }, ids: readonly string[], out: Loaded): Promise<void> {
  const [docs, sources, meta, payments, german] = await Promise.all([
    dbInternal.$transaction((tx) => loadDocInputs(tx, orgId, ids)),
    loadOssSources(dbInternal, orgId, ids),
    dbInternal.invoice.findMany({ where: { orgId, id: { in: [...ids] } }, select: { id: true, finalizedAt: true, createdAt: true, status: true, _count: { select: { downpaymentOfFinals: true } } } }),
    dbInternal.payment.findMany({ where: { invoiceId: { in: [...ids] }, isSkonto: true, invoice: { orgId } }, select: { invoiceId: true, amountCents: true, paidAt: true, createdAt: true } }),
    dbInternal.journalEntry.findMany({
      where: { orgId, origin: "INVOICE", originId: { in: [...ids] }, reversesEntryId: null, reversedBy: { is: null }, lines: { some: { taxCode: { in: ["UST19", "UST7"] } } } },
      select: { originId: true },
    }),
  ]);
  const metaById = new Map(meta.map((m) => [m.id, m]));
  const bookedGerman = new Set(german.map((g) => g.originId));
  for (const doc of docs) {
    const src = sources.get(doc.id);
    const m = metaById.get(doc.id);
    if (!src || !m) continue;
    const countryCode = src.source.buyer?.countryCode ?? "";
    const verdicts = doc.breakdown.filter((b) => b.netCents !== 0 || b.taxCents !== 0).map((b) => ossVerdict(src.source, b.taxCategory, b.taxRate, config));
    if (!doc.breakdownUnreadable && !verdicts.some((v) => v === "OSS" || v === "CHECK_RATE")) continue;
    if (src.sourceType === "DOWNPAYMENT") {
      if (doc.type === "DOWNPAYMENT" && m.status !== "CANCELLED" && m._count.downpaymentOfFinals === 0) out.openDownpayments.push(doc.number);
      continue;
    }
    const base = { period: quarterOf(fxStichtag(src.source)), docDay: berlinDateKey(doc.issueDate), recordedAt: m.finalizedAt ?? m.createdAt };
    const declared = declaredQuarter(base, out.submitted);
    if (doc.breakdownUnreadable) {
      out.unreadable.push({ declared });
      continue;
    }
    const groups = groupsInEur(doc);
    if (typeof groups === "string") {
      out.withoutEur.push({ declared });
      continue;
    }
    if (doc.currency !== "EUR") out.foreignCurrency.push({ declared });
    const undecided = groups.find((g) => g.grossEur !== 0 && ossVerdict(src.source, g.taxCategory, g.taxRate, config) === "CHECK_RATE");
    if (undecided && doc.id === src.sourceId) {
      out.undecided.push({ id: doc.id, number: doc.number, day: base.docDay, countryCode, rateBasisPoints: rateToBasisPoints(undecided.taxRate), declared });
    }
    const oss = groups.map((g) => ossVerdict(src.source, g.taxCategory, g.taxRate, config) === "OSS");
    if (oss.includes(true) && bookedGerman.has(doc.id)) out.bookedGerman.push({ number: doc.number, declared });
    const push = (at: Pick<OssEvent, "docDay" | "recordedAt">, g: (typeof groups)[number], net: number, tax: number): void => {
      for (const p of splitOssAmounts(ossKindWeights(src.source, g.taxCategory, g.taxRate, config.defaultKind), net, tax)) {
        out.events.push({ ...base, ...at, countryCode, kind: p.kind, rateBasisPoints: rateToBasisPoints(g.taxRate), netCents: p.netCents, taxCents: p.taxCents });
      }
    };
    groups.forEach((g, i) => oss[i] && push(base, g, g.netEur, g.taxEur));

    const weights = groups.map((g) => Math.max(0, g.grossEur));
    for (const p of payments) {
      if (p.invoiceId !== doc.id || p.amountCents === 0) continue;
      const cents = doc.currency === "EUR" || doc.fxRateMicros === null ? p.amountCents : toEurCents(p.amountCents, doc.fxRateMicros);
      const shares = allocateProportional(Math.abs(cents), weights);
      const sign = cents < 0 ? 1 : -1;
      groups.forEach((g, i) => {
        const share = shares[i] ?? 0;
        if (!oss[i] || share === 0 || g.grossEur <= 0) return;
        const tax = g.taxEur <= 0 ? 0 : mulDivRoundHalfUp(share, g.taxEur, g.grossEur);
        push({ docDay: berlinDateKey(p.paidAt), recordedAt: p.createdAt }, g, sign * (share - tax), sign * tax);
      });
    }
  }
}

const land = (code: string): string => countryName(code) ?? code;
const list = (numbers: readonly string[]): string => `${numbers.slice(0, 5).join(", ")}${numbers.length > 5 ? " und weitere" : ""}`;

function noticesOf(q: OssQuarter, f: OssFigures, d: Loaded, undecided: number, ended: boolean): OssNotice[] {
  const t = quarterIndex(q);
  const at = <T extends { declared: number }>(rows: readonly T[]): T[] => rows.filter((r) => r.declared === t);
  const out: OssNotice[] = [];
  const add = (code: OssNoticeCode, text: string) => out.push({ code, text });
  if (!ended) add("NOT_ENDED", "Das Quartal läuft noch. Die Zahlen können sich noch ändern.");
  if (undecided > 0) add("UNDECIDED", `Bei ${undecided === 1 ? "einer Rechnung" : `${undecided} Rechnungen`} ist noch offen, ob die Steuer stimmt. Sie ${undecided === 1 ? "fehlt" : "fehlen"} in den Summen.`);
  if (ended && undecided === 0 && f.rows.length === 0 && f.corrections.length === 0) add("NIL_RETURN", "Du hattest keine Umsätze für diese Meldung. Gib trotzdem eine Nullmeldung ab.");
  const noEur = at(d.withoutEur).length;
  if (noEur > 0) add("WITHOUT_EUR", `${noEur === 1 ? "Eine Rechnung" : `${noEur} Rechnungen`} in fremder Währung ohne Euro-Betrag ${noEur === 1 ? "fehlt" : "fehlen"} in den Summen. Rechne sie von Hand dazu.`);
  const unreadable = at(d.unreadable).length;
  if (unreadable > 0) add("UNREADABLE", `${unreadable === 1 ? "Eine Rechnung" : `${unreadable} Rechnungen`} ohne lesbare Steuerangaben ${unreadable === 1 ? "fehlt" : "fehlen"} in den Summen.`);
  if (at(d.foreignCurrency).length > 0) add("FOREIGN_CURRENCY", "Es sind Rechnungen in fremder Währung dabei. Für die Meldung gilt der EZB-Kurs vom letzten Tag des Quartals, hier steht der Kurs der Rechnung. Prüfe diese Beträge.");
  if (d.openDownpayments.length > 0) add("DOWNPAYMENT", `Abschlagsrechnungen zählen hier erst mit der Schlussrechnung. Noch offen: ${list(d.openDownpayments)}. Hast du das Geld schon bekommen, frag deine Steuerberatung.`);
  const german = at(d.bookedGerman).map((r) => r.number);
  if (german.length > 0) add("BOOKED_GERMAN", `Diese Rechnungen stehen hier, sind aber schon mit deutscher Steuer gebucht: ${list(german)}. Kläre das mit deiner Steuerberatung, sonst zahlst du die Steuer doppelt.`);
  for (const r of f.rows) {
    const expected = mulDivRoundHalfUp(Math.abs(r.netCents), r.rateBasisPoints, 10_000);
    if (Math.abs(Math.abs(r.taxCents) - expected) > TAX_TOLERANCE_CENTS) add("TAX_DEVIATION", `${land(r.countryCode)}: Die Steuer weicht durch Rundung um mehr als 5 Euro vom Satz ab. Das Portal kann das ablehnen.`);
    const standard = standardRateBasisPoints(r.countryCode, new Date(`${q.year}-${String(q.quarter * 3).padStart(2, "0")}-15T12:00:00.000Z`));
    if (standard !== null && r.rateBasisPoints > standard && r.rateType === "REDUCED") add("RATE_ABOVE_STANDARD", `${land(r.countryCode)}: ${r.rateBasisPoints / 100} % ist höher als der normale Satz des Landes (${standard / 100} %). Prüfe diese Rechnungen.`.replace(/(\d)\.(\d)/g, "$1,$2"));
  }
  const old = f.corrections.filter((c) => t - quarterIndex(c) > CORRECTION_QUARTERS);
  if (old.length > 0) add("OLD_CORRECTION", "Eine Berichtigung ist älter als drei Jahre. Das geht nur noch direkt beim Finanzamt des anderen Landes.");
  const refund = f.balances.filter((b) => b.taxCents < 0).map((b) => land(b.countryCode));
  if (refund.length > 0) add("REFUND", `Guthaben gibt es von diesen Ländern: ${refund.join(", ")}. Sie zahlen selbst aus, das Guthaben mindert deine Zahlung nicht.`);
  return out;
}

interface Submission {
  at: Date;
  by: string;
  sha: string;
}

async function loadSubmissions(orgId: string): Promise<Map<number, Submission>> {
  const rows = await dbInternal.ossReturn.findMany({ where: { orgId }, select: { year: true, quarter: true, submittedAt: true, submittedBy: true, valuesSha256: true } });
  return new Map(rows.map((r) => [quarterIndex(r), { at: r.submittedAt, by: r.submittedBy, sha: r.valuesSha256 }]));
}

export const OSS_RETURN_MISSING = "Für dieses Quartal gibt es keine OSS-Meldung (kein One-Stop-Shop eingestellt oder Quartal vor dem Beginn).";

/** Meldung eines Quartals; null, wenn kein One-Stop-Shop eingestellt ist oder das Quartal vor dem Beginn liegt. */
export async function getOssReport(orgId: string, q: OssQuarter, now: Date = new Date()): Promise<OssReport | null> {
  const config = await loadOssConfig(orgId);
  const { since } = config;
  if (since === null || quarterIndex(q) < quarterIndex(quarterOf(since))) return null;
  const submissions = await loadSubmissions(orgId);
  const data = await load(orgId, { ...config, since }, new Map([...submissions].map(([i, s]) => [i, s.at])));
  const figures = ossFigures(data.events, data.submitted, q);
  const t = quarterIndex(q);
  const undecided = data.undecided.filter((u) => u.declared === t).sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0));
  const ended = quarterEnded(q, now);
  const sha = valuesSha256(ossCanonicalValues(figures));
  const own = submissions.get(t);
  return {
    ...figures,
    year: q.year,
    quarter: q.quarter,
    dueOn: ossDue(q),
    ended,
    nil: figures.rows.length === 0 && figures.corrections.length === 0,
    undecided: undecided.map((u) => ({ id: u.id, number: u.number, day: u.day, countryCode: u.countryCode, rateBasisPoints: u.rateBasisPoints })),
    notices: noticesOf(q, figures, data, undecided.length, ended),
    valuesSha256: sha,
    submission: own ? { at: own.at.toISOString(), by: own.by, changed: own.sha !== sha } : null,
  };
}

export interface OpenOssReturn extends OssQuarter {
  due: string;
  overdue: boolean;
}

/** Wie viele abgelaufene Quartale höchstens angemahnt werden (ältere hat der Betrieb in der Regel vor der Nutzung abgegeben). */
const OPEN_LOOKBACK = 4;

/** Abgelaufene Quartale ohne Markierung, älteste Frist zuerst. */
export async function openOssReturns(orgId: string, now: Date = new Date()): Promise<OpenOssReturn[]> {
  const { since } = await loadOssConfig(orgId);
  if (since === null) return [];
  const last = quarterIndex(quarterOf(now)) - 1;
  const first = Math.max(quarterIndex(quarterOf(since)), last - OPEN_LOOKBACK + 1);
  if (first > last) return [];
  const done = await loadSubmissions(orgId);
  const today = berlinDateKey(now);
  const out: OpenOssReturn[] = [];
  for (let i = first; i <= last; i++) {
    if (done.has(i)) continue;
    const q = quarterOfIndex(i);
    const due = ossDue(q);
    out.push({ ...q, due, overdue: due < today });
  }
  return out;
}

