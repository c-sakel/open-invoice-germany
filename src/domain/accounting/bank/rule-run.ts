/**
 * Regelvorschläge und Autobuchung mit Trefferprotokoll (`BankRuleHit`, append-only, einmal je Regel/Umsatz/Ergebnis).
 *
 * `ruleSuggestions(orgId, txIds)`: beste Regel je offenem Umsatz (Priorität, dann Anlage; nur Regeln, deren Kategorie zur
 * Richtung des Umsatzes passt) und Treffer `SUGGESTED` (einmal; die Eindeutigkeit fängt Parallelität ab, P2002 wird ignoriert).
 * Es wird nie gebucht: die Übernahme in der Zuordnung setzt `ruleId` an der Zeile.
 *
 * `runAutoBook(orgId, { now, limit })` (seriell im Job `accounting`, D10): nur mit mindestens einer aktiven Autoregel.
 * Kandidaten: Umsätze der Firma mit Status OPEN ohne Zuordnung/Match (`allocatedCents` 0), EUR, `kind` REGULAR, Buchungstag
 * ab Buchführungsbeginn, noch ohne Autobuchungs-Entscheidung (kein Treffer `AUTO_BOOKED`/`AUTO_SKIPPED`): eine Entscheidung
 * ist endgültig, auch eine zurückgenommene Autobuchung wird nie erneut automatisch gebucht. Je Umsatz `autoBookDecision`
 * mit den Belegvorschlägen (Eingangsseite) und den Rechnungsvorschlägen (Ausgangsseite); gebucht wird ausschließlich über
 * `assignBankTransaction` (Akteur `rule:<id>`, Schlüssel `auto:<ruleId>:<txId>`, Org-Sperre dort). In derselben
 * Transaktion: Regel unverändert seit dem Laden (sonst zurückrollen, nächster Lauf entscheidet neu) und Treffer
 * `AUTO_BOOKED` mit der Zuordnung. Abgelehnt -> `AUTO_SKIPPED` mit Grund (bei mehreren Autoregeln je Regel); lehnt die
 * Zuordnung fachlich ab (AccountingError), ist der Fehlercode der Grund. Sonstige Fehler je Umsatz isoliert
 * (`describeError`), der Umsatz bleibt für den nächsten Lauf offen.
 */
import { Prisma } from "@/generated/prisma/client";
import { dbInternal } from "@/lib/db";
import { describeError } from "@/lib/safe-error";
import { bankIbanHash, incomeSuggestionsForPage, loadIncomeMatchContext, loadMatchContext, suggestionsForPage, type MatchContext, type Suggestion } from "@/domain/bank/suggest";
import type { SuggestionReason } from "@/domain/bank/match";
import { autoBookDecision, matchRules, type AutoBookRejection, type RuleForMatch, type RuleTransaction } from "@/domain/bank/rule-match";
import { AUTO_BOOK_HARD_MAX_CENTS } from "../constants";
import { AccountingError, type AccountingErrorCode } from "../errors";
import { bankCategoryUsable, type BankDirection } from "../posting/bank";
import { assignBankTransaction } from "./assign";
import { suggestDebitMatches, type DebitSuggestion } from "./suggest-debit";
import { loadCategoryContext, type CategoryContext } from "./targets/category";

export type RuleHitOutcome = "SUGGESTED" | "AUTO_BOOKED" | "AUTO_SKIPPED";
/** Grund eines `AUTO_SKIPPED`: Ablehnung der Autobuchungsregel oder Fehlercode der Zuordnung (feste Codes, keine Daten). */
export type AutoBookSkipReason = AutoBookRejection | AccountingErrorCode;

const MAX_TX_IDS = 500;
const BLOCK = 200;
const MAX_LIMIT = 1000;
/**
 * Rechnungsvorschläge, die eine Autobuchung verhindern: Betrag, Skonto, Teilbeträge (Sammelzahlung) oder Belegnummer. Dazu
 * genügt bei Gutschriften schon eine offene Ausgangsrechnung mit genau dem Betrag (auch ohne Namens- oder IBAN-Hinweis).
 */
const OUTGOING_BLOCKING: ReadonlySet<SuggestionReason> = new Set(["AMOUNT", "SKONTO", "SPLIT", "NUMBER"]);

const RULE_MATCH_SELECT = {
  id: true,
  name: true,
  priority: true,
  createdAt: true,
  updatedAt: true,
  active: true,
  archived: true,
  direction: true,
  accountIban: true,
  counterpartyIbanHash: true,
  textContains: true,
  amountMinCents: true,
  amountMaxCents: true,
  categoryKey: true,
  taxCode: true,
  autoBook: true,
  autoBookMaxCents: true,
  autoBookEnabledAt: true,
} as const satisfies Prisma.BankRuleSelect;

type LoadedRule = Prisma.BankRuleGetPayload<{ select: typeof RULE_MATCH_SELECT }>;

const TX_SELECT = {
  id: true,
  direction: true,
  kind: true,
  amountCents: true,
  currency: true,
  accountIban: true,
  counterpartyName: true,
  counterpartyIban: true,
  remittance: true,
  bookingDate: true,
  createdAt: true,
} as const satisfies Prisma.BankTransactionSelect;

type TxRow = Prisma.BankTransactionGetPayload<{ select: typeof TX_SELECT }>;

/** Die Regel wurde zwischen Laden und Buchen geändert, archiviert oder ausgeschaltet: Zuordnung zurückrollen. */
class RuleChangedError extends Error {
  constructor() {
    super("Regel inzwischen geändert");
    this.name = "RuleChangedError";
  }
}

function directionOf(v: string): BankDirection | null {
  return v === "DBIT" || v === "CRDT" ? v : null;
}

function toRuleTx(row: TxRow): RuleTransaction {
  return {
    direction: row.direction,
    amountCents: row.amountCents,
    currency: row.currency,
    accountIban: row.accountIban,
    counterpartyName: row.counterpartyName,
    remittance: row.remittance,
    importedAt: row.createdAt,
  };
}

/** Buchhaltung eingerichtet und eingeschaltet; Buchführungsbeginn. */
async function accountingStart(orgId: string): Promise<Date | null> {
  const s = await dbInternal.accountingSettings.findUnique({ where: { orgId }, select: { enabled: true, setupCompletedAt: true, bookkeepingStart: true } });
  if (!s || !s.enabled || s.setupCompletedAt === null || s.bookkeepingStart === null) return null;
  return s.bookkeepingStart;
}

/** Aktive, nicht archivierte Regeln der Firma. */
async function loadActiveRules(orgId: string): Promise<LoadedRule[]> {
  return dbInternal.bankRule.findMany({
    where: { orgId, active: true, archived: false },
    orderBy: [{ priority: "asc" }, { createdAt: "asc" }, { id: "asc" }],
    take: 1000,
    select: RULE_MATCH_SELECT,
  });
}

/** Passt die Kategorie der Regel zum Umsatz (Richtung, Steuerschlüssel; Rückgabe eigener Zahlung nur Umbuchung)? */
function ruleUsableFor(rule: RuleForMatch, row: { kind: string }, direction: BankDirection, ctx: CategoryContext): boolean {
  const category = ctx.categories.find((c) => c.key === rule.categoryKey);
  if (row.kind !== "REGULAR" && category?.direction !== "TRANSFER") return false;
  return bankCategoryUsable(category, ctx.accounts, direction, rule.taxCode, ctx.smallBusiness);
}

function isUniqueViolation(e: unknown): boolean {
  return e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002";
}

/** Treffer einmal anlegen (Einzelanweisung außerhalb einer Transaktion); schon vorhanden -> false. */
async function recordHit(data: { orgId: string; ruleId: string; transactionId: string; outcome: RuleHitOutcome; reasonCode?: string }): Promise<boolean> {
  try {
    await dbInternal.bankRuleHit.create({ data: { ...data, reasonCode: data.reasonCode ?? null }, select: { id: true } });
    return true;
  } catch (e) {
    if (isUniqueViolation(e)) return false;
    throw e;
  }
}

export interface RuleSuggestion {
  ruleId: string;
  ruleName: string;
  categoryKey: string;
  categoryName: string;
  /** Steuerschlüssel der Regel (null: Standard der Kategorie bzw. ohne Steuer). */
  taxCode: string | null;
  autoBook: boolean;
}

/** Beste Regel je Umsatz (nur OPEN/PARTIAL der Firma); schreibt `SUGGESTED` einmal je Regel und Umsatz. Buchhaltung aus -> leer. */
export async function ruleSuggestions(orgId: string, txIds: readonly string[], options: { record?: boolean } = {}): Promise<Map<string, RuleSuggestion>> {
  const out = new Map<string, RuleSuggestion>();
  const ids = [...new Set(txIds.filter((id) => typeof id === "string" && id.length > 0 && id.length <= 64))].slice(0, MAX_TX_IDS);
  if (ids.length === 0) return out;
  if ((await accountingStart(orgId)) === null) return out;
  const rules = await loadActiveRules(orgId);
  if (rules.length === 0) return out;
  const [rows, ctx] = await Promise.all([
    dbInternal.bankTransaction.findMany({ where: { orgId, id: { in: ids }, status: { in: ["OPEN", "PARTIAL"] } }, select: TX_SELECT }),
    loadCategoryContext(dbInternal, orgId),
  ]);
  const pending: Array<{ ruleId: string; transactionId: string }> = [];
  for (const row of rows) {
    const direction = directionOf(row.direction);
    if (direction === null) continue;
    const best = matchRules(toRuleTx(row), rules, bankIbanHash(row.counterpartyIban)).find((r) => ruleUsableFor(r, row, direction, ctx));
    if (!best) continue;
    const rule = rules.find((r) => r.id === best.id)!;
    const category = ctx.categories.find((c) => c.key === rule.categoryKey);
    out.set(row.id, { ruleId: rule.id, ruleName: rule.name, categoryKey: rule.categoryKey, categoryName: category?.name ?? rule.categoryKey, taxCode: rule.taxCode, autoBook: rule.autoBook });
    pending.push({ ruleId: rule.id, transactionId: row.id });
  }
  // Lesende Aufrufe (Seitenaufbau) protokollieren nichts.
  if (pending.length === 0 || options.record === false) return out;
  const existing = await dbInternal.bankRuleHit.findMany({
    where: { orgId, outcome: "SUGGESTED", transactionId: { in: pending.map((p) => p.transactionId) } },
    select: { ruleId: true, transactionId: true },
  });
  const seen = new Set(existing.map((e) => `${e.ruleId}:${e.transactionId}`));
  for (const p of pending) {
    if (!seen.has(`${p.ruleId}:${p.transactionId}`)) await recordHit({ orgId, ...p, outcome: "SUGGESTED" });
  }
  return out;
}

export interface AutoBookRunOptions {
  now?: Date;
  /** Höchstzahl der Entscheidungen je Lauf (Standard 200). */
  limit?: number;
}

export interface AutoBookRunResult {
  booked: number;
  /** Umsätze mit `AUTO_SKIPPED` in diesem Lauf. */
  declined: number;
  /** Regel zwischen Laden und Buchen geändert: nichts geschrieben, nächster Lauf entscheidet neu. */
  stale: number;
  errors: number;
}

interface Candidate {
  row: TxRow;
  direction: BankDirection;
  rtx: RuleTransaction;
  matches: RuleForMatch[];
}

/** Geschlossene Monate der Firma als `JJJJ-M`. */
export async function closedMonths(orgId: string): Promise<Set<string>> {
  const rows = await dbInternal.accountingPeriod.findMany({ where: { orgId, status: "CLOSED" }, select: { year: true, month: true } });
  return new Set(rows.map((r) => `${r.year}-${r.month}`));
}

/** Monat des Buchungstags (UTC-Mitternacht des Kalendertags = Berliner Kalendertag der Zuordnung). */
export function monthKeyOf(bookingDate: Date): string {
  return `${bookingDate.getUTCFullYear()}-${bookingDate.getUTCMonth() + 1}`;
}

interface DecisionInputs {
  orgId: string;
  now: Date;
  ctx: CategoryContext;
  rules: readonly LoadedRule[];
  debit: Map<string, DebitSuggestion[]>;
  outgoing: Map<string, Suggestion[]>;
  /** Offene Ausgangsrechnungen (nur geladen, wenn Gutschriften entschieden werden). */
  invoices: MatchContext["invoices"];
  closed: Set<string>;
}

/** Konkurriert eine Ausgangsrechnung mit dem Umsatz (Vorschlag mit Betrag/Skonto/Sammelzahlung/Nummer oder gleicher offener Betrag)? */
function outgoingCompetes(row: TxRow, suggestions: readonly Suggestion[], invoices: MatchContext["invoices"]): boolean {
  if (suggestions.some((s) => s.reasons.some((r) => OUTGOING_BLOCKING.has(r)))) return true;
  return row.direction === "CRDT" && invoices.some((i) => i.currency === row.currency && i.openCents === row.amountCents);
}

/** Prüfschritt in der Zuordnungs-Transaktion; jede Abweichung seit dem Laden -> RuleChangedError (Rollback, neu entscheiden). */
async function assertStillAutoBookable(tx: Prisma.TransactionClient, orgId: string, rule: LoadedRule, row: TxRow, direction: BankDirection): Promise<void> {
  const current = await tx.bankRule.findFirst({
    where: { id: rule.id, orgId },
    select: { updatedAt: true, autoBook: true, active: true, archived: true, categoryKey: true, taxCode: true, autoBookMaxCents: true, autoBookEnabledAt: true },
  });
  if (!current || current.updatedAt.getTime() !== rule.updatedAt.getTime() || !current.autoBook || !current.active || current.archived) throw new RuleChangedError();
  if (current.categoryKey !== rule.categoryKey || current.taxCode !== rule.taxCode) throw new RuleChangedError();
  const limit = current.autoBookMaxCents === null ? 0 : Math.min(current.autoBookMaxCents, AUTO_BOOK_HARD_MAX_CENTS);
  if (row.amountCents > limit) throw new RuleChangedError();
  if (current.autoBookEnabledAt === null || row.createdAt.getTime() < current.autoBookEnabledAt.getTime()) throw new RuleChangedError();
  const ctx = await loadCategoryContext(tx, orgId);
  const category = ctx.categories.find((k) => k.key === current.categoryKey);
  if (!category || category.receiptRequired || !bankCategoryUsable(category, ctx.accounts, direction, current.taxCode, ctx.smallBusiness)) throw new RuleChangedError();
}

async function decideAndBook(c: Candidate, d: DecisionInputs): Promise<"booked" | "declined" | "stale"> {
  const { orgId } = d;
  const { row } = c;
  const autos = c.matches.filter((r) => r.autoBook);
  const single = autos.length === 1 ? autos[0]! : null;
  const category = single !== null ? d.ctx.categories.find((k) => k.key === single.categoryKey) : undefined;
  const decision = autoBookDecision({
    tx: c.rtx,
    matches: c.matches,
    category: {
      usable: single !== null && bankCategoryUsable(category, d.ctx.accounts, c.direction, single.taxCode, d.ctx.smallBusiness),
      receiptRequired: category?.receiptRequired ?? false,
    },
    suggestions: d.debit.get(row.id) ?? [],
    outgoingAmountMatch: outgoingCompetes(row, d.outgoing.get(row.id) ?? [], d.invoices),
    periodOpen: !d.closed.has(monthKeyOf(row.bookingDate)),
  });
  if (!decision.ok) {
    if (decision.reason === "NO_AUTO_RULE") return "stale"; // nicht erreichbar: Kandidaten haben eine Autoregel
    for (const rule of decision.reason === "MULTIPLE_AUTO_RULES" ? autos : [single ?? autos[0]!]) {
      await recordHit({ orgId, ruleId: rule.id, transactionId: row.id, outcome: "AUTO_SKIPPED", reasonCode: decision.reason });
    }
    return "declined";
  }

  const rule = d.rules.find((r) => r.id === decision.rule.id)!;
  try {
    const result = await assignBankTransaction(
      orgId,
      row.id,
      {
        expectedAllocatedCents: 0,
        idempotencyKey: `auto:${rule.id}:${row.id}`,
        assignments: [{ target: "CATEGORY", categoryKey: rule.categoryKey, amountCents: row.amountCents, ruleId: rule.id, ...(rule.taxCode !== null ? { taxCode: rule.taxCode } : {}) }],
      },
      `rule:${rule.id}`,
      {
        now: d.now,
        createdBy: "scheduler",
        afterAssignWithinTx: async (tx, lines) => {
          // Unter der Org-Sperre der Zuordnung frisch aus der DB: Regel unverändert und weiter zulässig (an, aktiv, nicht
          // archiviert, Betrag in der Grenze, Umsatz nach der Aktivierung) und Kategorie weiter nutzbar ohne Belegpflicht.
          await assertStillAutoBookable(tx, orgId, rule, row, c.direction);
          const assignmentId = lines[0]?.id;
          if (assignmentId === undefined) throw new AccountingError("ASSIGNMENT_STATE");
          await tx.bankRuleHit.create({ data: { orgId, ruleId: rule.id, transactionId: row.id, outcome: "AUTO_BOOKED", assignmentId }, select: { id: true } });
        },
      },
    );
    return result.replayed ? "stale" : "booked";
  } catch (e) {
    if (e instanceof RuleChangedError) return "stale";
    if (e instanceof AccountingError) {
      await recordHit({ orgId, ruleId: rule.id, transactionId: row.id, outcome: "AUTO_SKIPPED", reasonCode: e.code });
      return "declined";
    }
    throw e;
  }
}

export async function runAutoBook(orgId: string, options: AutoBookRunOptions = {}): Promise<AutoBookRunResult> {
  const now = options.now ?? new Date();
  const limit = Math.min(Math.max(Math.trunc(options.limit ?? 200), 1), MAX_LIMIT);
  const result: AutoBookRunResult = { booked: 0, declined: 0, stale: 0, errors: 0 };
  const start = await accountingStart(orgId);
  if (start === null) return result;
  const rules = await loadActiveRules(orgId);
  if (!rules.some((r) => r.autoBook)) return result; // Standard AUS: ohne Autoregel nichts
  const [ctx, closed] = await Promise.all([loadCategoryContext(dbInternal, orgId), closedMonths(orgId)]);

  let invoices: MatchContext["invoices"] | null = null;
  let afterId: string | undefined;
  let decided = 0;
  while (decided < limit) {
    const rows = await dbInternal.bankTransaction.findMany({
      where: {
        orgId,
        status: "OPEN",
        allocatedCents: 0,
        currency: "EUR",
        kind: "REGULAR",
        bookingDate: { gte: start },
        ruleHits: { none: { outcome: { in: ["AUTO_BOOKED", "AUTO_SKIPPED"] } } },
        ...(afterId !== undefined ? { id: { gt: afterId } } : {}),
      },
      orderBy: { id: "asc" },
      take: BLOCK,
      select: TX_SELECT,
    });
    if (rows.length === 0) break;
    afterId = rows[rows.length - 1]!.id;

    const candidates: Candidate[] = [];
    for (const row of rows) {
      const direction = directionOf(row.direction);
      if (direction === null) continue;
      const rtx = toRuleTx(row);
      // Nur Regeln, deren Kategorie zur Richtung des Umsatzes passt (wie die Regelvorschläge); sonst zählte eine
      // unpassende Regel ohne Richtung als zweite Autoregel bzw. als nicht nutzbare Kategorie.
      const matches = matchRules(rtx, rules, bankIbanHash(row.counterpartyIban)).filter((r) => ruleUsableFor(r, row, direction, ctx));
      if (matches.some((r) => r.autoBook)) candidates.push({ row, direction, rtx, matches });
      if (candidates.length >= limit - decided) break;
    }
    if (candidates.length > 0) {
      const ids = candidates.map((c) => c.row.id);
      const [debit, outgoing, incomes] = await Promise.all([suggestDebitMatches(orgId, ids), suggestionsForPage(orgId, ids), incomeSuggestionsForPage(orgId, ids)]);
      // Offene Einnahmen ohne eigene Rechnung sperren die Autobuchung wie offene Rechnungen.
      for (const [id, list] of incomes) if (list.length > 0) outgoing.set(id, [...(outgoing.get(id) ?? []), ...list]);
      if (invoices === null && candidates.some((c) => c.direction === "CRDT")) invoices = [...(await loadMatchContext(orgId)).invoices, ...(await loadIncomeMatchContext(orgId)).invoices];
      const inputs: DecisionInputs = { orgId, now, ctx, rules, debit, outgoing, invoices: invoices ?? [], closed };
      for (const c of candidates) {
        decided += 1;
        try {
          result[await decideAndBook(c, inputs)] += 1;
        } catch (e) {
          result.errors += 1;
          console.error("autobuchung: Umsatz fehlgeschlagen", describeError(e));
        }
      }
    }
    if (rows.length < BLOCK) break;
  }
  return result;
}

/** Job `accounting` (nach dem Buchungslauf): Autobuchung je Firma mit eingeschalteter Buchhaltung, seriell. */
export async function runAutoBookJob(now: Date): Promise<AutoBookRunResult & { orgs: number }> {
  const orgs = await dbInternal.accountingSettings.findMany({ where: { enabled: true }, select: { orgId: true }, orderBy: { orgId: "asc" } });
  const total: AutoBookRunResult & { orgs: number } = { orgs: orgs.length, booked: 0, declined: 0, stale: 0, errors: 0 };
  for (const { orgId } of orgs) {
    try {
      const r = await runAutoBook(orgId, { now, limit: 200 });
      total.booked += r.booked;
      total.declined += r.declined;
      total.stale += r.stale;
      total.errors += r.errors;
    } catch (e) {
      total.errors += 1;
      console.error("autobuchung: Lauf der Firma fehlgeschlagen", describeError(e));
    }
  }
  return total;
}
