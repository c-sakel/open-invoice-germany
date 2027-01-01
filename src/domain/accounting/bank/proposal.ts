/**
 * Ein Vorschlag je offenem Bankumsatz im Klartext und seine Uebernahme.
 *
 * `bankProposals` (nur lesend) fuehrt die vorhandenen Vorschlaege (Kundenrechnung, Eingangsbeleg, Regel, gelernt) ueber
 * `rankProposal` zu einem zusammen und haengt einen Fingerabdruck an: SHA-256 ueber genau das, was gebucht wuerde.
 * `openProposals` liefert dasselbe fuer alle offenen Umsaetze (Reiter „Vorschlag prüfen“), hoechstens die neuesten
 * `MAX_OPEN_CHECKED`; `truncated` meldet, dass aeltere fehlen.
 *
 * `acceptBankProposal`: berechnet den Vorschlag neu und bucht nur bei gleichem Fingerabdruck (sonst
 * `BankProposalChangedError`), mit `onlySure` nur sichere (Sammeluebernahme). Gebucht wird ueber die vorhandenen Dienste
 * `confirmBankMatch` (Kundenrechnung) und `assignBankTransaction` (alles andere) mit ihren Sperren und Pruefungen.
 *
 * Ungebuchter Eingangsbeleg: uebernommen wird die gespeicherte Kontierung (sicher) oder eine gelernte bzw. vorgegebene
 * (einzeln, nach Ansicht). Ohne solche Grundlage ist der Vorschlag nicht uebernehmbar; der Beleg wird auf seiner Seite gebucht.
 */
import { createHash, randomUUID } from "node:crypto";
import { dbInternal } from "@/lib/db";
import type { Prisma } from "@/generated/prisma/client";
import { canonicalize } from "@/domain/changelog";
import { BankProposalChangedError } from "@/domain/bank/errors";
import { confirmBankMatch, undoBankMatch } from "@/domain/bank/confirm";
import type { SuggestionReason } from "@/domain/bank/match";
import { recordedHits } from "@/domain/bank/recorded";
import type { IncomingReason } from "@/domain/bank/match-incoming";
import { incomeSuggestionsForPage, loadIncomeMatchContext, loadMatchContext, snapshotName, suggestionsForPage } from "@/domain/bank/suggest";
import type { BankConfirmInput } from "@/schemas/bank";
import type { AllocationSaveInput } from "@/schemas/accounting-incoming";
import type { BankAssignmentLineInput } from "@/schemas/bank-accounting";
import { allocationSha256 } from "../incoming/allocation";
import { getIncomingAccounting, isAccountingEnabled } from "../incoming/read";
import { FALLBACK_CATEGORY_KEY } from "../incoming/suggest-rules";
import { assignBankTransaction, undoBankAssignment } from "./assign";
import { learnedBankSuggestions } from "./learn";
import { contestedClaims, isStrongReceipt, rankProposal, type ProposalLevel, type RankedProposal } from "./proposal-rank";
import { assignReceipt, type ReceiptAssignOptions } from "./receipt-payment";
import { closedMonths, monthKeyOf, ruleSuggestions } from "./rule-run";
import { suggestDebitMatches, type DebitSuggestion } from "./suggest-debit";
import { effectiveTaxCode, loadCategoryContext, type CategoryContext } from "./targets/category";

/** Obergrenze der offenen Umsaetze, die auf Vorschlaege geprueft werden (neueste zuerst). */
export const MAX_OPEN_CHECKED = 500;
const MAX_RIVALS = 200;

export type ProposalNote = "MONTH_CLOSED" | "RECEIPT_MISSING";

interface ProposalBase {
  level: ProposalLevel;
  /** Mit einem Klick uebernehmbar; sonst fuehrt der Weg ueber die Belegseite. */
  acceptable: boolean;
  /** Fingerabdruck dessen, was gebucht wuerde; die Uebernahme verlangt genau diesen. */
  fingerprint: string;
  notes: ProposalNote[];
}

export type BankProposal = ProposalBase &
  (
    | { kind: "INVOICE"; invoices: Array<{ number: string; amountCents: number; applySkonto: boolean; customerName: string | null }>; reasons: SuggestionReason[] }
    /** Einnahmen ohne eigene Rechnung; `number` null = ohne Rechnungsnummer. */
    | { kind: "INCOME"; incomes: Array<{ incomeId: string; number: string | null; amountCents: number }>; reasons: SuggestionReason[] }
    | {
        kind: "RECEIPT";
        incomingInvoiceId: string;
        number: string | null;
        supplierName: string | null;
        amountCents: number;
        skontoCents: number;
        /** Beleg in Fremdwaehrung: Unterschied, der als Kursdifferenz gebucht wuerde. */
        fxDifferenceCents?: number;
        /** Beleg ist schon gebucht, es fehlt nur die Zahlung. */
        booked: boolean;
        /** Kontierung, mit der ein ungebuchter Beleg gebucht wuerde; leer = noch keine. */
        categories: Array<{ name: string; taxCode: string }>;
        reasons: IncomingReason[];
      }
    | { kind: "CATEGORY"; source: "RULE" | "LEARNED"; ruleName: string | null; reason: string | null; categoryName: string; taxCode: string | null }
  );

type Plan =
  | { type: "INVOICE"; input: BankConfirmInput }
  | { type: "INCOME"; lines: BankAssignmentLineInput[] }
  | { type: "CATEGORY"; line: BankAssignmentLineInput; taxCode: string | null }
  | {
      type: "RECEIPT";
      incomingInvoiceId: string;
      target: DebitSuggestion["target"];
      amountCents: number;
      skontoCents: number;
      fxSettled?: true;
      allocation: AllocationSaveInput | null;
      expectedAllocationSha256: string | null;
    };

const TX_SELECT = { id: true, direction: true, kind: true, currency: true, amountCents: true, allocatedCents: true, bookingDate: true } as const satisfies Prisma.BankTransactionSelect;
type TxRow = Prisma.BankTransactionGetPayload<{ select: typeof TX_SELECT }>;

const OPEN_STATUSES = ["OPEN", "PARTIAL"];
const restOf = (t: TxRow): number => t.amountCents - t.allocatedCents;

interface Ranked {
  tx: TxRow;
  ranked: RankedProposal;
}

interface RankContext {
  ranks: Map<string, Ranked>;
  /** null: Buchhaltung aus. */
  categories: CategoryContext | null;
  closed: Set<string>;
  /** Kunde je vorgeschlagener Rechnung (nur Anzeige, nicht Teil des Fingerabdrucks). */
  customers: Map<string, string>;
}

/** Weitere offene Umsaetze, die einen sicheren Beleg ebenso beanspruchen koennten (gleicher Betrag bzw. teilweise zugeordnet). */
async function rivalReceipts(orgId: string, txs: readonly TxRow[], receipts: ReadonlyMap<string, DebitSuggestion[]>): Promise<Map<string, DebitSuggestion[]>> {
  const amounts = new Set(txs.filter((t) => (receipts.get(t.id) ?? []).some((s) => isStrongReceipt(s.reasons))).map(restOf));
  if (amounts.size === 0) return new Map();
  const rows = await dbInternal.bankTransaction.findMany({
    where: { orgId, kind: "REGULAR", id: { notIn: txs.map((t) => t.id) }, OR: [{ status: "OPEN", amountCents: { in: [...amounts] } }, { status: "PARTIAL" }] },
    orderBy: { id: "asc" },
    take: MAX_RIVALS,
    select: { id: true },
  });
  return rows.length === 0 ? new Map() : suggestDebitMatches(orgId, rows.map((r) => r.id));
}

async function rank(orgId: string, txIds: readonly string[]): Promise<RankContext> {
  const out: RankContext = { ranks: new Map(), categories: null, closed: new Set(), customers: new Map() };
  const ids = [...new Set(txIds)].slice(0, MAX_OPEN_CHECKED);
  if (ids.length === 0) return out;
  const recorded = await recordedHits(orgId, ids);
  // Schon eingetragene Zahlungen (Onlineshop, Zahlungsanbieter) werden verbunden, nie noch einmal gebucht.
  const txs = (await dbInternal.bankTransaction.findMany({ where: { orgId, id: { in: ids }, status: { in: OPEN_STATUSES } }, select: TX_SELECT })).filter((t) => !recorded.has(t.id));
  if (txs.length === 0) return out;
  const enabled = await isAccountingEnabled(dbInternal, orgId);
  const credits = txs.filter((t) => t.direction === "CRDT").map((t) => t.id);
  const [invoices, incomes] = await Promise.all([suggestionsForPage(orgId, credits), incomeSuggestionsForPage(orgId, credits)]);

  let receipts = new Map<string, DebitSuggestion[]>();
  let rules: Awaited<ReturnType<typeof ruleSuggestions>> = new Map();
  let learned: Awaited<ReturnType<typeof learnedBankSuggestions>> = new Map();
  let contested = new Set<string>();
  let openAmounts = new Set<number>();
  if (enabled) {
    // Belege und Kategorien bucht die Zuordnung nur in Euro.
    const euro = txs.filter((t) => t.currency === "EUR");
    const euroIds = euro.map((t) => t.id);
    const categories = await loadCategoryContext(dbInternal, orgId);
    out.categories = categories;
    [out.closed, receipts, rules] = await Promise.all([closedMonths(orgId), suggestDebitMatches(orgId, euroIds), ruleSuggestions(orgId, euroIds, { record: false })]);
    learned = await learnedBankSuggestions(orgId, euroIds.filter((id) => !rules.has(id)), categories);
    contested = contestedClaims(new Map([...receipts, ...(await rivalReceipts(orgId, euro, receipts))]));
    if (euro.some((t) => t.direction === "CRDT" && (rules.has(t.id) || learned.has(t.id)))) {
      openAmounts = new Set([...(await loadMatchContext(orgId)).invoices, ...(await loadIncomeMatchContext(orgId)).invoices].filter((i) => i.currency === "EUR").map((i) => i.openCents));
    }
  }
  for (const tx of txs) {
    const ranked = rankProposal({
      transactionId: tx.id,
      invoices: invoices.get(tx.id) ?? [],
      incomes: incomes.get(tx.id) ?? [],
      receipts: receipts.get(tx.id) ?? [],
      rule: rules.get(tx.id) ?? null,
      learned: learned.get(tx.id) ?? null,
      contested,
      invoiceWithSameAmount: tx.direction === "CRDT" && openAmounts.has(restOf(tx)),
    });
    if (ranked !== null) out.ranks.set(tx.id, { tx, ranked });
  }
  const invoiceIds = [...out.ranks.values()].flatMap(({ ranked }) => (ranked.kind === "INVOICE" ? ranked.suggestion.allocations.map((a) => a.invoiceId) : []));
  if (invoiceIds.length > 0) {
    const rows = await dbInternal.invoice.findMany({ where: { orgId, id: { in: [...new Set(invoiceIds)] } }, select: { id: true, buyerSnapshotJson: true, customer: { select: { name: true } } } });
    for (const r of rows) out.customers.set(r.id, snapshotName(r.buyerSnapshotJson, r.customer.name));
  }
  return out;
}

function fingerprintOf(tx: TxRow, plan: Plan): string {
  return createHash("sha256").update(canonicalize({ transactionId: tx.id, allocatedCents: tx.allocatedCents, plan }), "utf8").digest("hex");
}

interface Described {
  view: BankProposal;
  plan: Plan;
}

async function describeReceipt(orgId: string, s: DebitSuggestion, level: ProposalLevel, notes: ProposalNote[], tx: TxRow, ctx: RankContext): Promise<Described> {
  const plan: Plan = { type: "RECEIPT", incomingInvoiceId: s.incomingInvoiceId, target: s.target, amountCents: s.paymentCents, skontoCents: s.skontoCents, ...(s.fxDifferenceCents !== undefined ? { fxSettled: true as const } : {}), allocation: null, expectedAllocationSha256: null };
  const names = new Map((ctx.categories?.categories ?? []).map((c) => [c.key, c.name]));
  let categories: Array<{ name: string; taxCode: string }> = [];
  let acceptable = true;
  let finalLevel = level;
  if (s.target === "INCOMING_PAID") {
    const view = await getIncomingAccounting(orgId, s.incomingInvoiceId);
    const stored = view.allocation.lines;
    const lines = stored.length > 0 ? stored : view.suggestion;
    // Vorschlag nur aus dem Beleg selbst (Auffangkategorie, nichts Gelerntes): erst ansehen.
    const grounded = stored.length > 0 || (view.suggestionReason !== null && !lines.some((l) => l.categoryKey === FALLBACK_CATEGORY_KEY));
    acceptable = grounded && lines.length > 0 && view.blockers.every((b) => b === "ALLOCATION_MISSING");
    if (stored.length === 0) finalLevel = "CHECK";
    categories = lines.map((l) => ({ name: names.get(l.categoryKey) ?? l.categoryKey, taxCode: l.taxCode }));
    if (stored.length > 0) plan.expectedAllocationSha256 = allocationSha256(stored);
    else {
      plan.allocation = {
        lines: view.suggestion.map((l) => ({ categoryKey: l.categoryKey, netCents: l.netCents, taxCode: l.taxCode, ...(l.taxCents !== undefined ? { taxCents: l.taxCents } : {}), ...(l.text !== undefined ? { text: l.text } : {}) })),
      };
    }
  }
  return {
    plan,
    view: {
      kind: "RECEIPT",
      level: acceptable ? finalLevel : "CHECK",
      acceptable,
      fingerprint: fingerprintOf(tx, plan),
      notes,
      incomingInvoiceId: s.incomingInvoiceId,
      number: s.number,
      supplierName: s.supplierName,
      amountCents: s.paymentCents,
      skontoCents: s.skontoCents,
      ...(s.fxDifferenceCents !== undefined ? { fxDifferenceCents: s.fxDifferenceCents } : {}),
      booked: s.target === "INCOMING_PAYMENT",
      categories,
      reasons: s.reasons,
    },
  };
}

async function describe(orgId: string, { tx, ranked }: Ranked, ctx: RankContext): Promise<Described> {
  if (ranked.kind === "INVOICE") {
    const { allocations, reasons } = ranked.suggestion;
    const plan: Plan = {
      type: "INVOICE",
      input: { allocations: allocations.map((a) => ({ invoiceId: a.invoiceId, amountCents: a.amountCents, applySkonto: a.applySkonto })), expectedAllocatedCents: tx.allocatedCents },
    };
    const invoices = allocations.map((a) => ({ number: a.number, amountCents: a.amountCents, applySkonto: a.applySkonto, customerName: ctx.customers.get(a.invoiceId) ?? null }));
    return { plan, view: { kind: "INVOICE", level: ranked.level, acceptable: true, fingerprint: fingerprintOf(tx, plan), notes: [], invoices, reasons } };
  }
  if (ranked.kind === "INCOME") {
    const { allocations, reasons } = ranked.suggestion;
    const plan: Plan = { type: "INCOME", lines: allocations.map((a) => ({ target: "INCOME_PAYMENT", incomeId: a.invoiceId, amountCents: a.amountCents, skontoCents: 0 })) };
    const incomes = allocations.map((a) => ({ incomeId: a.invoiceId, number: a.number === "" ? null : a.number, amountCents: a.amountCents }));
    return { plan, view: { kind: "INCOME", level: ranked.level, acceptable: true, fingerprint: fingerprintOf(tx, plan), notes: [], incomes, reasons } };
  }
  const monthClosed = ctx.closed.has(monthKeyOf(tx.bookingDate));
  const level = monthClosed ? "CHECK" : ranked.level;
  const notes: ProposalNote[] = monthClosed ? ["MONTH_CLOSED"] : [];
  if (ranked.kind === "RECEIPT") return describeReceipt(orgId, ranked.suggestion, level, notes, tx, ctx);

  const s = ranked.suggestion;
  const category = ctx.categories?.categories.find((c) => c.key === s.categoryKey);
  const taxCode = effectiveTaxCode(category, s.taxCode ?? undefined);
  const line: BankAssignmentLineInput = {
    target: "CATEGORY",
    categoryKey: s.categoryKey,
    amountCents: restOf(tx),
    ...(s.taxCode !== null ? { taxCode: s.taxCode as Extract<BankAssignmentLineInput, { target: "CATEGORY" }>["taxCode"] } : {}),
    ...("ruleId" in s ? { ruleId: s.ruleId } : {}),
  };
  const plan: Plan = { type: "CATEGORY", line, taxCode };
  if (category?.receiptRequired) notes.push("RECEIPT_MISSING");
  return {
    plan,
    view: {
      kind: "CATEGORY",
      level,
      acceptable: true,
      fingerprint: fingerprintOf(tx, plan),
      notes,
      source: ranked.kind,
      ruleName: "ruleName" in s ? s.ruleName : null,
      reason: "reason" in s ? s.reason : null,
      categoryName: s.categoryName,
      taxCode,
    },
  };
}

async function describeAll(orgId: string, ctx: RankContext, ids: readonly string[]): Promise<Map<string, BankProposal>> {
  const out = new Map<string, BankProposal>();
  for (const id of ids) {
    const r = ctx.ranks.get(id);
    if (r !== undefined) out.set(id, (await describe(orgId, r, ctx)).view);
  }
  return out;
}

/** Vorschlaege fuer diese Umsaetze der Firma; ohne Vorschlag, fremd oder nicht offen fehlen sie im Ergebnis. */
export async function bankProposals(orgId: string, txIds: readonly string[]): Promise<Map<string, BankProposal>> {
  const ctx = await rank(orgId, txIds);
  return describeAll(orgId, ctx, [...ctx.ranks.keys()]);
}

export interface OpenProposals {
  /** Offene Umsaetze mit Vorschlag. */
  ids: string[];
  /** Aeltere offene Umsaetze wurden nicht geprueft. */
  truncated: boolean;
  /** Ausfuehrliche Vorschlaege fuer die angezeigten Zeilen. */
  describe: (ids: readonly string[]) => Promise<Map<string, BankProposal>>;
}

/** Alle offenen Umsaetze (neueste zuerst, `where` = Filter der Liste) auf Vorschlaege pruefen. */
export async function openProposals(orgId: string, where: Prisma.BankTransactionWhereInput = {}): Promise<OpenProposals> {
  const rows = await dbInternal.bankTransaction.findMany({
    where: { AND: [where], orgId, status: { in: OPEN_STATUSES } },
    orderBy: [{ bookingDate: "desc" }, { id: "desc" }],
    take: MAX_OPEN_CHECKED + 1,
    select: { id: true },
  });
  const ctx = await rank(orgId, rows.slice(0, MAX_OPEN_CHECKED).map((r) => r.id));
  return { ids: [...ctx.ranks.keys()], truncated: rows.length > MAX_OPEN_CHECKED, describe: (ids) => describeAll(orgId, ctx, ids) };
}

export interface AcceptProposalOptions extends ReceiptAssignOptions {
  /** Sammeluebernahme: nur sichere Vorschlaege. */
  onlySure?: boolean;
}

/** Was gebucht wurde, um es mit `undoAcceptedProposal` wieder zurueckzunehmen. */
export interface AcceptedProposal {
  matchIds: string[];
  assignmentIds: string[];
}

export async function acceptBankProposal(orgId: string, transactionId: string, fingerprint: string, actor: string, options: AcceptProposalOptions): Promise<AcceptedProposal> {
  const ctx = await rank(orgId, [transactionId]);
  const ranked = ctx.ranks.get(transactionId);
  if (ranked === undefined) throw new BankProposalChangedError();
  const { view, plan } = await describe(orgId, ranked, ctx);
  if (view.fingerprint !== fingerprint || !view.acceptable || (options.onlySure === true && view.level !== "SURE")) throw new BankProposalChangedError();

  const opts = { createdBy: options.createdBy, ...(options.now ? { now: options.now } : {}) };
  if (plan.type === "INVOICE") {
    const { payments } = await confirmBankMatch(orgId, transactionId, plan.input, { actor, ...opts });
    const matches = await dbInternal.bankMatch.findMany({
      where: { orgId, transactionId, kind: "PAYMENT", paymentId: { in: payments.map((p) => p.paymentId) } },
      select: { id: true },
    });
    return { matchIds: matches.map((m) => m.id), assignmentIds: [] };
  }
  const { allocatedCents } = ranked.tx;
  const assigned = (r: { assignments: ReadonlyArray<{ id: string }> }): AcceptedProposal => ({ matchIds: [], assignmentIds: r.assignments.map((a) => a.id) });
  if (plan.type === "INCOME") {
    return assigned(await assignBankTransaction(orgId, transactionId, { expectedAllocatedCents: allocatedCents, idempotencyKey: randomUUID(), assignments: plan.lines }, actor, opts));
  }
  if (plan.type === "CATEGORY") {
    return assigned(await assignBankTransaction(orgId, transactionId, { expectedAllocatedCents: allocatedCents, idempotencyKey: randomUUID(), assignments: [plan.line] }, actor, opts));
  }
  const { allocation, expectedAllocationSha256, incomingInvoiceId, target, amountCents, skontoCents, fxSettled } = plan;
  return assigned(await assignReceipt(
    orgId,
    transactionId,
    {
      incomingInvoiceId,
      target,
      amountCents,
      skontoCents,
      ...(fxSettled ? { fxSettled } : {}),
      expectedAllocatedCents: allocatedCents,
      idempotencyKey: randomUUID(),
      ...(allocation !== null ? { allocation } : {}),
      ...(expectedAllocationSha256 !== null ? { expectedAllocationSha256 } : {}),
    },
    actor,
    opts,
  ));
}

/** Fester Grund am Gegenbuchungssatz: der Rueckweg direkt nach dem Annehmen fragt nicht nach. */
export const UNDO_ACCEPTED_REASON = "Direkt nach dem Annehmen zurückgenommen";

/**
 * Angenommenen Vorschlag zuruecknehmen: jede Zuordnung ueber den vorhandenen Dienst per Gegenbuchung, in umgekehrter
 * Reihenfolge. Schon Zurueckgenommenes meldet der Dienst als Fehler, nichts wird doppelt storniert.
 */
export async function undoAcceptedProposal(orgId: string, transactionId: string, accepted: AcceptedProposal, actor: string, options: ReceiptAssignOptions): Promise<void> {
  const now = options.now ? { now: options.now } : {};
  for (const matchId of [...accepted.matchIds].reverse()) await undoBankMatch(orgId, transactionId, { matchId, reason: UNDO_ACCEPTED_REASON }, { actor, createdBy: options.createdBy, ...now });
  for (const assignmentId of [...accepted.assignmentIds].reverse()) await undoBankAssignment(orgId, transactionId, { assignmentId, reason: UNDO_ACCEPTED_REASON, idempotencyKey: randomUUID() }, actor, now);
}
