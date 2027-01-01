/**
 * 10-Tage-Regel der EÜR (§ 11 Abs. 1 S. 2, Abs. 2 S. 2 EStG; Plan 24d D10, Spec 3.6).
 *
 * Vorschlag nur für Geldbuchungen mit Buchungstag 22.12. bis 10.01. (Berliner Kalender), deren direkte oder verteilte
 * Wirkungen eine Kategorie mit „regelmäßig wiederkehrend“ (Stand beim Vorschlag) oder die USt-Zahlung tragen. Das
 * vorgeschlagene Zieljahr kommt aus der Fälligkeit des ausgeglichenen Belegs (Eingangsbeleg: wirksame Fälligkeit,
 * Rechnung: Fälligkeit), sonst bei der USt-Zahlung im Januar aus der Kategorie: Vorjahr mit gesetzlicher Fälligkeit 10.01.
 * (§ 18 Abs. 1 UStG, ohne Verschiebung nach § 108 Abs. 3 AO, BFH X R 2/21) — ohne Dauerfristverlängerung (Dezember bzw.
 * 4. Quartal); mit Dauerfristverlängerung ist der letzte Zeitraum erst am 10.02. fällig: monatlich bleibt nur die
 * November-Voranmeldung (Basis CATEGORY_NOVEMBER), vierteljährlich kein Vorschlag; keine Voranmeldung → kein Vorschlag.
 * Nie automatisch: erst die Bestätigung des Bedieners je Buchung (Fälligkeitstag im selben Fenster, Zieljahr = das andere
 * Jahr des Fensters) wirkt; das Zieljahr ersetzt dann das Buchungsjahr für alle EÜR-Wirkungen dieser Buchung.
 *
 * Entscheidungen sind append-only (`EuerYearDecision`): Widerruf = eigener Eintrag REVOKED mit Verweis auf die aktive
 * Bestätigung; höchstens eine aktive Bestätigung je Buchung. Idempotenz über die Id = SHA-256(orgId:Schlüssel); gleiche
 * Anfrage liefert die vorhandene Entscheidung, abweichender Inhalt → IDEMPOTENCY_CONFLICT. ChangeLog `EUER_YEAR`
 * (CONFIRM/REVOKE) ohne Freitext.
 */
import { readTransaction } from "@/lib/db-read";
import { incomeRefs } from "@/domain/income/refs";
import { createHash } from "node:crypto";
import { dbInternal } from "@/lib/db";
import { lockOrganization } from "@/lib/db-lock";
import { withChangeLogRetry } from "@/lib/chain-retry";
import { berlinMidnight, berlinParts } from "@/lib/berlin-time";
import { chunkIds } from "@/lib/id-filter";
import { appendChangeLog } from "@/domain/audit";
import { NotFoundError } from "@/domain/errors";
import type { Prisma } from "@/generated/prisma/client";
import { tenDayDecisionSchema, type TenDayDecision } from "@/schemas/accounting-report";
import { TEN_DAY_WINDOW } from "../../constants";
import { AccountingError } from "../../errors";
import { ensureFiscalYearsWithinTx } from "../../fiscal-year-auto";
import { readFiscalYearVat } from "../../fiscal-year";
import { REPORT_TX_OPTIONS } from "../common";
import { computeEuer, moneyFlowCents, type EuerEffect, type EuerJournalEntry } from "./compute";
import { euerReadWindow, loadEuerData, type EuerActiveDecision, type EuerLoadResult } from "./load";

type Tx = Prisma.TransactionClient;

export const EUER_YEAR_ENTITY = "EUER_YEAR";
/** Kategorie der USt-Zahlung an das Finanzamt (Systemkategorie). */
export const VAT_PAYMENT_CATEGORY = "UST_ZAHLUNG";

const ENTRY_NOT_FOUND = "Buchung nicht gefunden.";

export function isoDayBerlin(d: Date): string {
  const p = berlinParts(d);
  return `${p.year}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")}`;
}

function dayFromIso(iso: string): Date {
  return berlinMidnight(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)), Number(iso.slice(8, 10)));
}

/**
 * Jahreswechsel des 10-Tage-Fensters, in dem ein Tag liegt (das Jahr, das am 01.01. beginnt), sonst null.
 * 22.12.–31.12. des Jahres J → J + 1; 01.01.–10.01. des Jahres J → J.
 */
export function tenDayBoundary(d: Date): number | null {
  const { year, month, day } = berlinParts(d);
  if (month === TEN_DAY_WINDOW.startMonth && day >= TEN_DAY_WINDOW.startDay) return year + 1;
  if (month === TEN_DAY_WINDOW.endMonth && day <= TEN_DAY_WINDOW.endDay) return year;
  return null;
}

/** Das andere Jahr des Fensters: Zahlung im Dezember → Folgejahr, im Januar → Vorjahr. */
export function tenDayOtherYear(d: Date): number | null {
  const boundary = tenDayBoundary(d);
  if (boundary === null) return null;
  return berlinParts(d).year === boundary ? boundary - 1 : boundary;
}

function isMoneyEntry(e: EuerJournalEntry): boolean {
  return e.lines.some((l) => l.accountKind === "MONEY");
}

export interface TenDaySuggestion {
  /** Vorgeschlagenes Zieljahr; null = keine Verschiebung erkennbar (Bediener entscheidet). */
  targetYear: number | null;
  /** Fälligkeitstag `JJJJ-MM-TT` aus Beleg bzw. Kategorie, sonst null. */
  dueDate: string | null;
  /** CATEGORY_NOVEMBER: monatlich mit Dauerfristverlängerung, nur die November-Voranmeldung ist am 10.01. fällig. */
  basis: "DUE_DATE" | "CATEGORY" | "CATEGORY_NOVEMBER" | null;
}

/** Voranmeldungszeitraum und Dauerfristverlängerung eines Jahres (Geschäftsjahr, sonst Einstellung der Firma). */
export interface TenDayVatInfo {
  vatPeriod: "MONTH" | "QUARTER" | "NONE";
  permanentExtension: boolean;
}

export interface TenDayDecisionView {
  id: string;
  targetYear: number;
  dueDate: string;
  categoryKey: string;
  createdAt: Date;
  createdBy: string;
}

export interface TenDayCandidate {
  entryId: string;
  /** Laufende Nummer `Jahr-Nummer`. */
  journalNumber: string;
  bookingDate: string;
  bookingYear: number;
  origin: string;
  originId: string | null;
  /** Geldfluss der Buchung (Zufluss +, Abfluss −). */
  amountCents: number;
  /** Kategorien, die die Regel tragen (sortiert). */
  categoryKeys: string[];
  /** Zulässiges Zieljahr (das andere Jahr des Fensters). */
  allowedTargetYear: number;
  /** Fenster als Berliner Kalendertage (einschließlich). */
  window: { from: string; to: string };
  suggestion: TenDaySuggestion;
  /** Aktive Bestätigung, sonst null. */
  decision: TenDayDecisionView | null;
}

function decisionView(d: EuerActiveDecision): TenDayDecisionView {
  return { id: d.id, targetYear: d.targetYear, dueDate: isoDayBerlin(d.dueDate), categoryKey: d.categoryKey, createdAt: d.createdAt, createdBy: d.createdBy };
}

/**
 * Zuordnungen Buchung → Zieljahr für den Rechenkern: aktive Bestätigungen; ein Storno derselben Buchung im selben Fenster
 * folgt der Bestätigung (sonst stünden Buchung und Storno in verschiedenen Jahren).
 */
export function yearDecisionMap(data: Pick<EuerLoadResult, "entries" | "byId" | "decisions">): Map<string, number> {
  const map = new Map<string, number>();
  for (const [entryId, d] of data.decisions) map.set(entryId, d.targetYear);
  for (const e of data.entries) {
    if (e.reversesEntryId === null) continue;
    const target = map.get(e.reversesEntryId);
    const orig = data.byId.get(e.reversesEntryId);
    if (target === undefined || orig === undefined) continue;
    if (tenDayBoundary(e.bookingDate) !== null && tenDayBoundary(e.bookingDate) === tenDayBoundary(orig.bookingDate)) map.set(e.id, target);
  }
  return map;
}

/** Kategorien (Schlüssel), die die Regel tragen: aktuell „regelmäßig wiederkehrend“ oder USt-Zahlung. */
async function qualifyingCategories(tx: Tx, orgId: string): Promise<Set<string>> {
  const rows = await tx.bookingCategory.findMany({ where: { orgId, recurring: true }, select: { key: true } });
  return new Set([...rows.map((r) => r.key), VAT_PAYMENT_CATEGORY]);
}

/** Tragende Kategorien einer Geldbuchung aus ihren direkten und verteilten Wirkungen. */
function categoriesOf(effects: readonly EuerEffect[], qualifying: ReadonlySet<string>): string[] {
  const keys = new Set<string>();
  for (const f of effects) if (f.categoryKey !== null && qualifying.has(f.categoryKey)) keys.add(f.categoryKey);
  return [...keys].sort();
}

/** Fälligkeiten der ausgeglichenen Belege (Eingangsbeleg: wirksame Fälligkeit; Rechnung: Fälligkeit), Org-gefiltert. */
async function dueDatesOf(tx: Tx, orgId: string, settled: readonly EuerJournalEntry[]): Promise<Map<string, Date>> {
  const incomingIds = settled.flatMap((e) => (e.origin === "INCOMING" && e.originId !== null ? [e.originId] : []));
  const invoiceIds = settled.flatMap((e) => (e.origin === "INVOICE" && e.originId !== null ? [e.originId] : []));
  const due = new Map<string, Date>();
  for (const block of chunkIds(incomingIds)) {
    const rows = await tx.incomingInvoice.findMany({ where: { orgId, id: { in: block } }, select: { id: true, dueAt: true } });
    for (const r of rows) if (r.dueAt !== null) due.set(`INCOMING:${r.id}`, r.dueAt);
  }
  for (const block of chunkIds(invoiceIds)) {
    const rows = await tx.invoice.findMany({ where: { orgId, id: { in: block } }, select: { id: true, dueDate: true } });
    for (const r of rows) if (r.dueDate !== null) due.set(`INVOICE:${r.id}`, r.dueDate);
  }
  const incomeIds = settled.flatMap((e) => (e.origin === "INCOME" && e.originId !== null ? [e.originId] : []));
  if (incomeIds.length > 0) for (const [id, r] of await incomeRefs(tx, orgId, incomeIds)) if (r.dueDate !== null) due.set(`INCOME:${id}`, r.dueDate);
  return due;
}

function suggestionFor(entry: EuerJournalEntry, categoryKeys: readonly string[], dueDates: readonly Date[], vatPrior: TenDayVatInfo | undefined): TenDaySuggestion {
  const bookingYear = berlinParts(entry.bookingDate).year;
  const boundary = tenDayBoundary(entry.bookingDate);
  if (dueDates.length > 0) {
    const days = [...new Set(dueDates.map(isoDayBerlin))].sort();
    const years = new Set(days.map((d) => Number(d.slice(0, 4))));
    const first = days[0] as string;
    if (years.size !== 1) return { targetYear: null, dueDate: null, basis: null };
    const dueBoundary = tenDayBoundary(dayFromIso(first));
    const dueYear = Number(first.slice(0, 4));
    const shifts = dueBoundary !== null && dueBoundary === boundary && dueYear !== bookingYear;
    return { targetYear: shifts ? dueYear : null, dueDate: first, basis: "DUE_DATE" };
  }
  if (categoryKeys.includes(VAT_PAYMENT_CATEGORY) && boundary === bookingYear && vatPrior !== undefined) {
    // USt-Zahlung im Januar: Vorauszahlung des Vorjahres, gesetzliche Fälligkeit am 10. Tag nach Ablauf (§ 18 Abs. 1 UStG);
    // mit Dauerfristverlängerung (§ 46 UStDV) einen Monat später.
    const due = `${bookingYear}-01-${String(TEN_DAY_WINDOW.endDay).padStart(2, "0")}`;
    const { vatPeriod, permanentExtension } = vatPrior;
    if (vatPeriod === "MONTH" || vatPeriod === "QUARTER") {
      if (!permanentExtension) return { targetYear: bookingYear - 1, dueDate: due, basis: "CATEGORY" };
      if (vatPeriod === "MONTH") return { targetYear: bookingYear - 1, dueDate: due, basis: "CATEGORY_NOVEMBER" };
    }
  }
  return { targetYear: null, dueDate: null, basis: null };
}

export interface TenDayCandidatesInput {
  data: EuerLoadResult;
  effects: readonly EuerEffect[];
  qualifying: ReadonlySet<string>;
  /** Fälligkeiten je `Herkunft:Id` des ausgeglichenen Belegs. */
  dueDates: ReadonlyMap<string, Date>;
  /** Jahreswechsel der Fenster, die betrachtet werden. */
  boundaries: ReadonlySet<number>;
  /** Umsatzsteuer-Angaben je Jahr (für den Vorschlag der USt-Zahlung: Jahr vor der Januarzahlung). */
  vatByYear: ReadonlyMap<number, TenDayVatInfo>;
}

/** Vorschläge (rein) aus geladenen Buchungen und den Wirkungen des Rechenkerns. */
export function tenDayCandidatesFrom(input: TenDayCandidatesInput): TenDayCandidate[] {
  const byEntry = new Map<string, EuerEffect[]>();
  for (const f of input.effects) {
    const list = byEntry.get(f.entryId) ?? [];
    list.push(f);
    byEntry.set(f.entryId, list);
  }
  const out: { entry: EuerJournalEntry; c: TenDayCandidate }[] = [];
  for (const e of input.data.entries) {
    const boundary = tenDayBoundary(e.bookingDate);
    if (boundary === null || !input.boundaries.has(boundary)) continue;
    if (!isMoneyEntry(e) || e.reversesEntryId !== null) continue;
    const active = input.data.decisions.get(e.id) ?? null;
    if (e.reversedById !== null && active === null) continue;
    const effects = byEntry.get(e.id) ?? [];
    const categoryKeys = categoriesOf(effects, input.qualifying);
    if (categoryKeys.length === 0 && active === null) continue;
    const settled = [...new Set(effects.flatMap((f) => (f.settledEntryId === null ? [] : [f.settledEntryId])))];
    const dueDates = settled.flatMap((id) => {
      const s = input.data.byId.get(id);
      const due = s === undefined || s.originId === null ? undefined : input.dueDates.get(`${s.origin}:${s.originId}`);
      return due === undefined ? [] : [due];
    });
    const bookingYear = berlinParts(e.bookingDate).year;
    out.push({
      entry: e,
      c: {
        entryId: e.id,
        journalNumber: `${e.fiscalYear}-${e.seq}`,
        bookingDate: isoDayBerlin(e.bookingDate),
        bookingYear,
        origin: e.origin,
        originId: e.originId,
        amountCents: moneyFlowCents(e),
        categoryKeys,
        allowedTargetYear: bookingYear === boundary ? boundary - 1 : boundary,
        window: { from: `${boundary - 1}-12-${TEN_DAY_WINDOW.startDay}`, to: `${boundary}-01-${String(TEN_DAY_WINDOW.endDay).padStart(2, "0")}` },
        suggestion: suggestionFor(e, categoryKeys, dueDates, input.vatByYear.get(bookingYear - 1)),
        decision: active === null ? null : decisionView(active),
      },
    });
  }
  out.sort((a, b) => a.entry.bookingDate.getTime() - b.entry.bookingDate.getTime() || a.entry.fiscalYear - b.entry.fiscalYear || a.entry.seq - b.entry.seq);
  return out.map((x) => x.c);
}

/** Vorschläge für das Berichtsjahr innerhalb einer Lese-Transaktion (beide Fenster, die das Jahr berühren). */
export async function tenDayCandidatesWithinTx(tx: Tx, orgId: string, year: number, data: EuerLoadResult, effects: readonly EuerEffect[]): Promise<TenDayCandidate[]> {
  const qualifying = await qualifyingCategories(tx, orgId);
  const settledIds = new Set(effects.flatMap((f) => (f.settledEntryId === null ? [] : [f.settledEntryId])));
  const settled = [...settledIds].flatMap((id) => {
    const s = data.byId.get(id);
    return s === undefined ? [] : [s];
  });
  const dueDates = await dueDatesOf(tx, orgId, settled);
  const vatByYear = new Map<number, TenDayVatInfo>();
  for (const y of [year - 1, year]) {
    const info = await vatInfoOf(tx, orgId, y);
    if (info !== undefined) vatByYear.set(y, info);
  }
  return tenDayCandidatesFrom({ data, effects, qualifying, dueDates, boundaries: new Set([year, year + 1]), vatByYear });
}

/**
 * Zeitraum und Dauerfrist eines Jahres wie die USt-Voranmeldung (`readFiscalYearVat`: Geschäftsjahr, sonst Einstellung).
 * Ohne Geschäftsjahr oder ohne gültigen Zeitraum: undefined (kein Vorschlag; ein Zieljahr ohne Geschäftsjahr ist ohnehin gesperrt).
 */
async function vatInfoOf(tx: Tx, orgId: string, year: number): Promise<TenDayVatInfo | undefined> {
  try {
    const v = await readFiscalYearVat(tx, orgId, year);
    return { vatPeriod: v.vatPeriod, permanentExtension: v.permanentExtension };
  } catch (e) {
    if (e instanceof AccountingError) return undefined;
    throw e;
  }
}

async function assertEnabledWithinTx(tx: Tx, orgId: string): Promise<void> {
  const s = await tx.accountingSettings.findUnique({ where: { orgId }, select: { enabled: true, setupCompletedAt: true } });
  if (!s || s.setupCompletedAt === null) throw new AccountingError("NOT_SET_UP");
  if (!s.enabled) throw new AccountingError("NOT_ENABLED");
}

function checkedYear(year: unknown): number {
  if (typeof year !== "number" || !Number.isInteger(year) || year < 2000 || year > 2999) throw new AccountingError("VALIDATION");
  return year;
}

/** Vorschläge der 10-Tage-Regel für ein Berichtsjahr (Fenster am Jahresanfang und am Jahresende). */
export async function listTenDayCandidates(orgId: string, year: number): Promise<TenDayCandidate[]> {
  const y = checkedYear(year);
  return readTransaction(async (tx) => {
    await assertEnabledWithinTx(tx, orgId);
    const org = await tx.organization.findUnique({ where: { id: orgId }, select: { smallBusiness: true } });
    const data = await loadEuerData(tx, orgId, euerReadWindow(y));
    // Kategorien hängen nicht vom Formularjahr ab; Wirkungen ohne Jahreszuordnung genügen.
    const comp = computeEuer({ entries: data.entries, yearDecisions: new Map(), formYear: y, smallBusiness: org?.smallBusiness ?? false });
    return tenDayCandidatesWithinTx(tx, orgId, y, data, comp.effects);
  }, REPORT_TX_OPTIONS);
}

export interface TenDayDecisionResult {
  id: string;
  journalEntryId: string;
  decision: TenDayDecision;
  targetYear: number;
  dueDate: string;
  categoryKey: string;
  refDecisionId: string | null;
  /** true: gleiche Anfrage (Idempotenz-Schlüssel) schon verarbeitet, nichts neu geschrieben. */
  replayed: boolean;
}

export interface TenDayDecideOptions {
  now?: Date;
}

const DECISION_SELECT = {
  id: true,
  orgId: true,
  journalEntryId: true,
  decision: true,
  targetYear: true,
  dueDate: true,
  categoryKey: true,
  reason: true,
  refDecisionId: true,
} as const satisfies Prisma.EuerYearDecisionSelect;

type DecisionRow = Prisma.EuerYearDecisionGetPayload<{ select: typeof DECISION_SELECT }>;

function narrowDecision(v: string): TenDayDecision {
  if (v === "CONFIRMED" || v === "REVOKED") return v;
  throw new Error("EÜR: unbekannte Entscheidungsart");
}

function resultOf(row: DecisionRow, replayed: boolean): TenDayDecisionResult {
  return {
    id: row.id,
    journalEntryId: row.journalEntryId,
    decision: narrowDecision(row.decision),
    targetYear: row.targetYear,
    dueDate: isoDayBerlin(row.dueDate),
    categoryKey: row.categoryKey,
    refDecisionId: row.refDecisionId,
    replayed,
  };
}

/**
 * Bestätigt oder widerruft die Jahreszuordnung einer Geldbuchung nach der 10-Tage-Regel.
 * Fehler: VALIDATION (Eingabe, Zieljahr), EUER_DECISION_STATE (schon bestätigt, Widerruf ohne passende aktive Bestätigung,
 * Storno- oder stornierte Buchung), NotFoundError (Buchung nicht in der Firma),
 * EUER_DECISION_WINDOW (Buchung keine Zahlung im Fenster, Fälligkeit außerhalb), EUER_DECISION_CATEGORY,
 * FISCAL_YEAR_MISSING (Zieljahr), IDEMPOTENCY_CONFLICT, NOT_SET_UP/NOT_ENABLED.
 */
export async function decideTenDay(orgId: string, raw: unknown, actor: string, options: TenDayDecideOptions = {}): Promise<TenDayDecisionResult> {
  const parsed = tenDayDecisionSchema.safeParse(raw);
  if (!parsed.success) throw new AccountingError("VALIDATION");
  const input = parsed.data;
  const who = typeof actor === "string" ? actor.trim() : "";
  if (who.length === 0 || who.length > 200) throw new AccountingError("VALIDATION");
  const now = options.now ?? new Date();
  if (!(now instanceof Date) || Number.isNaN(now.getTime())) throw new AccountingError("VALIDATION");
  const id = createHash("sha256").update(`${orgId}:${input.idempotencyKey}`, "utf8").digest("hex");
  const dueDate = dayFromIso(input.dueDate);
  const reason = input.reason ?? null;

  return withChangeLogRetry(() =>
    dbInternal.$transaction(async (tx) => {
      await lockOrganization(tx, orgId);
      await assertEnabledWithinTx(tx, orgId);

      const existing = await tx.euerYearDecision.findFirst({ where: { id, orgId }, select: DECISION_SELECT });
      if (existing) {
        const same =
          existing.journalEntryId === input.journalEntryId &&
          existing.decision === input.decision &&
          existing.targetYear === input.targetYear &&
          existing.dueDate.getTime() === dueDate.getTime() &&
          existing.reason === reason;
        if (!same) throw new AccountingError("IDEMPOTENCY_CONFLICT");
        return resultOf(existing, true);
      }

      const entry = await tx.journalEntry.findFirst({
        where: { id: input.journalEntryId, orgId },
        select: { id: true, bookingDate: true, reversesEntryId: true, reversedBy: { select: { id: true } } },
      });
      if (!entry) throw new NotFoundError(ENTRY_NOT_FOUND);

      const active = await tx.euerYearDecision.findFirst({
        where: { orgId, journalEntryId: entry.id, decision: "CONFIRMED", revokedBy: { is: null } },
        select: DECISION_SELECT,
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      });

      let row: DecisionRow;
      if (input.decision === "REVOKED") {
        // Widerruf nur auf eine aktive Bestätigung derselben Zuordnung.
        if (!active || active.targetYear !== input.targetYear || active.dueDate.getTime() !== dueDate.getTime()) throw new AccountingError("EUER_DECISION_STATE");
        row = await tx.euerYearDecision.create({
          data: {
            id,
            orgId,
            journalEntryId: entry.id,
            targetYear: active.targetYear,
            dueDate: active.dueDate,
            decision: "REVOKED",
            categoryKey: active.categoryKey,
            reason,
            refDecisionId: active.id,
            createdBy: who,
            createdAt: now,
          },
          select: DECISION_SELECT,
        });
      } else {
        if (entry.reversesEntryId !== null || entry.reversedBy !== null) throw new AccountingError("EUER_DECISION_STATE");
        const boundary = tenDayBoundary(entry.bookingDate);
        if (boundary === null) throw new AccountingError("EUER_DECISION_WINDOW");
        if (tenDayBoundary(dueDate) !== boundary) throw new AccountingError("EUER_DECISION_WINDOW");
        if (input.targetYear !== tenDayOtherYear(entry.bookingDate)) throw new AccountingError("VALIDATION");
        const data = await loadEuerData(tx, orgId, { ids: [entry.id] });
        const loaded = data.byId.get(entry.id);
        if (loaded === undefined || !isMoneyEntry(loaded)) throw new AccountingError("EUER_DECISION_WINDOW");
        await ensureFiscalYearsWithinTx(tx, orgId, now);
        const fy = await tx.fiscalYear.findUnique({ where: { orgId_year: { orgId, year: input.targetYear } }, select: { id: true } });
        if (!fy) throw new AccountingError("FISCAL_YEAR_MISSING");
        if (active) throw new AccountingError("EUER_DECISION_STATE");
        const org = await tx.organization.findUnique({ where: { id: orgId }, select: { smallBusiness: true } });
        const comp = computeEuer({ entries: data.entries, yearDecisions: new Map(), formYear: input.targetYear, smallBusiness: org?.smallBusiness ?? false });
        const categories = categoriesOf(
          comp.effects.filter((f) => f.entryId === entry.id),
          await qualifyingCategories(tx, orgId),
        );
        const categoryKey = categories[0];
        if (categoryKey === undefined) throw new AccountingError("EUER_DECISION_CATEGORY");
        row = await tx.euerYearDecision.create({
          data: {
            id,
            orgId,
            journalEntryId: entry.id,
            targetYear: input.targetYear,
            dueDate,
            decision: "CONFIRMED",
            categoryKey,
            reason,
            refDecisionId: null,
            createdBy: who,
            createdAt: now,
          },
          select: DECISION_SELECT,
        });
      }

      await appendChangeLog(tx, {
        orgId,
        entity: EUER_YEAR_ENTITY,
        entityId: entry.id,
        action: row.decision === "REVOKED" ? "REVOKE" : "CONFIRM",
        actor: who,
        at: now,
        diff: {
          decisionId: row.id,
          targetYear: row.targetYear,
          dueDate: isoDayBerlin(row.dueDate),
          categoryKey: row.categoryKey,
          refDecisionId: row.refDecisionId,
          reasonGiven: row.reason !== null,
        },
      });
      return resultOf(row, false);
    }, REPORT_TX_OPTIONS),
  );
}
