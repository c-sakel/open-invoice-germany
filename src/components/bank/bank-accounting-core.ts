/**
 * Kern der Server-Actions des Bankabgleichs mit Buchhaltung (Zuordnung, Ruecknahme, Belegverknuepfung, Eigenbeleg) und
 * Lesemodelle fuer die Oberflaeche. Dieselben Domaindienste und Zod-Schemas wie REST/MCP; Organisation und Akteur kommen
 * vom Aufrufer (Sitzung). Fehler mit festen Texten: nie Servertexte oder Eingabeinhalte; unbekannte Fehler gehen nur ueber
 * `describeError` ins Protokoll. Die Oberflaeche ist Vorerfassung; gebucht wird nur ueber die Domaindienste.
 */
import { ZodError } from "zod";
import { dbInternal } from "@/lib/db";
import { describeError } from "@/lib/safe-error";
import { NotFoundError } from "@/domain/errors";
import { BankAllocationError, BankConflictError } from "@/domain/bank/errors";
import { RECORDED_TARGET } from "@/domain/bank/recorded";
import { PaymentError } from "@/domain/invoice/payment";
import { AccountingError } from "@/domain/accounting/errors";
import { TAX_CODE_LIST } from "@/domain/accounting/tax-code/codes";
import { isAccountingEnabled } from "@/domain/accounting/incoming/read";
import { assignBankTransaction, undoBankAssignment, type AssignedLine } from "@/domain/accounting/bank/assign";
import { getBankTransactionAccounting } from "@/domain/accounting/bank/assign-read";
import { linkReceipt, createOwnReceipt, RECEIPT_MISMATCH_HINT } from "@/domain/accounting/bank/receipts";
import { searchAssignableIncoming, suggestDebitMatches, type AssignableIncomingHit } from "@/domain/accounting/bank/suggest-debit";
import { learnedBankSuggestions } from "@/domain/accounting/bank/learn";
import { ruleSuggestions } from "@/domain/accounting/bank/rule-run";
import { createBankRule } from "@/domain/accounting/bank/rules";
import { loadCategoryContext } from "@/domain/accounting/bank/targets/category";
import { acceptBankProposal, undoAcceptedProposal, type AcceptedProposal } from "@/domain/accounting/bank/proposal";
import { listCashBooks } from "@/domain/accounting/cash/read";
import { IncomingDuplicateError } from "@/domain/incoming/errors";
import { acceptProposalsSchema, bankAssignSchema, ownReceiptSchema, undoAcceptedSchema } from "@/schemas/bank-accounting";
import { accountingErrorText } from "@/components/accounting/accounting-ui";
import type { BankActionResult, BankAssignmentView, DebitSuggestionView, LearnedBankSuggestionView, RuleSuggestionView } from "./bank-view";
import { firstError } from "@/lib/forms/issue-text";

export type UiResult<T> = BankActionResult<T>;

const GENERIC = "Die Aktion ist fehlgeschlagen. Details stehen im Serverprotokoll.";
const NOT_FOUND = "Der Eintrag wurde nicht gefunden.";
const DUPLICATE = "Dieser Beleg wurde bereits angelegt.";
const NOT_ENABLED = "Die Buchhaltung ist nicht eingeschaltet.";
const NO_LEARNED = "Für diesen Umsatz gibt es keinen gelernten Vorschlag mehr. Bitte die Seite neu laden.";
const MAX_ROWS = 200;

const HINTED = new Set<string>(["RECEIPT_AMOUNT_MISMATCH", "RECEIPT_TAX_MISMATCH"]);

/** Nur feste Texte je Code; Domain-Details und Eingabeinhalte werden nie weitergegeben. */
function failure(e: unknown, what: string): { ok: false; error: string } {
  if (e instanceof ZodError) return { ok: false, error: firstError(e.issues) };
  if (e instanceof AccountingError) return { ok: false, error: HINTED.has(e.code) ? `${accountingErrorText(e.code)} ${RECEIPT_MISMATCH_HINT}` : accountingErrorText(e.code) };
  if (e instanceof NotFoundError) return { ok: false, error: NOT_FOUND };
  if (e instanceof IncomingDuplicateError) return { ok: false, error: DUPLICATE };
  // Bankabgleich mit Kundenrechnungen: feste Meldungen der Domain ohne Eingabeinhalt.
  if (e instanceof BankConflictError || e instanceof BankAllocationError || e instanceof PaymentError) return { ok: false, error: e.message };
  console.error(`Bankzuordnung ${what}:`, describeError(e));
  return { ok: false, error: GENERIC };
}

const ERROR_TEXT_LOOKUP: Record<string, string> = {
  OWN_RECEIPT_INPUT_TAX: "Ein Eigenbeleg berechtigt nicht zum Vorsteuerabzug (§ 15 UStG). Die Buchung enthält Vorsteuer; bitte einen Originalbeleg verknüpfen.",
  RECEIPT_AMOUNT_MISMATCH: `${accountingErrorText("RECEIPT_AMOUNT_MISMATCH")} Der Beleg ist angelegt; die Verknüpfung bitte auf „Belege fehlen“ prüfen.`,
  ASSIGNMENT_STATE: `${accountingErrorText("ASSIGNMENT_STATE")} Der Beleg ist angelegt.`,
  PERIOD_CLOSED: `${accountingErrorText("PERIOD_CLOSED")} Der Beleg ist angelegt.`,
};

// ---------- Lesemodelle ----------

export interface CategoryOptionDto {
  key: string;
  name: string;
  direction: string;
  defaultTaxCode: string | null;
  receiptRequired: boolean;
}

export interface TaxCodeOptionDto {
  code: string;
  side: "IN" | "OUT";
  rateBasisPoints: number;
}

export interface CashBookOptionDto {
  id: string;
  name: string;
}

export interface BankCatalogDto {
  enabled: boolean;
  cashBooks: CashBookOptionDto[];
  taxCodes: TaxCodeOptionDto[];
}

/** Gemeinsame Auswahllisten der Seite (Steuerschluessel, Kassenbuecher). Buchhaltung aus -> `enabled: false`, sonst leer. */
export async function loadBankCatalog(orgId: string): Promise<BankCatalogDto> {
  if (!(await isAccountingEnabled(dbInternal, orgId))) return { enabled: false, cashBooks: [], taxCodes: [] };
  const books = await listCashBooks(orgId);
  return {
    enabled: true,
    cashBooks: books.filter((b) => !b.archived && b.currency === "EUR").map((b) => ({ id: b.id, name: b.name })),
    taxCodes: TAX_CODE_LIST.filter((t) => !t.directAmount).map((t) => ({ code: t.code, side: t.side, rateBasisPoints: t.rateBasisPoints })),
  };
}

export interface CounterpartDto {
  id: string;
  bookingDate: string;
  direction: string;
  amountCents: number;
  status: string;
  accountIbanMasked: string;
}

export interface AssignContextDto {
  restCents: number;
  allocatedCents: number;
  moneyAccountMissing: boolean;
  categories: CategoryOptionDto[];
  counterparts: CounterpartDto[];
}

/** Daten fuer den Zuordnungsdialog eines Umsatzes (beim Oeffnen geladen): nutzbare Kategorien je Richtung, Gegenumsaetze. */
export async function loadAssignContextCore(orgId: string, txId: unknown): Promise<UiResult<AssignContextDto>> {
  try {
    if (typeof txId !== "string") throw new NotFoundError(NOT_FOUND);
    const v = await getBankTransactionAccounting(orgId, txId);
    if (!v.enabled) return { ok: false, error: NOT_ENABLED };
    return {
      ok: true,
      data: {
        restCents: v.restCents,
        allocatedCents: v.transaction.allocatedCents,
        moneyAccountMissing: v.moneyAccount === null,
        categories: v.categories.map((c) => ({ key: c.key, name: c.name, direction: c.direction, defaultTaxCode: c.defaultTaxCode, receiptRequired: c.receiptRequired })),
        counterparts: v.counterpartSuggestions.map((c) => ({
          id: c.id,
          bookingDate: c.bookingDate.toISOString(),
          direction: c.direction,
          amountCents: c.amountCents,
          status: c.status,
          accountIbanMasked: c.accountIbanMasked,
        })),
      },
    };
  } catch (e) {
    return failure(e, "lesen");
  }
}

export interface RowAccountingExtras {
  kinds: Map<string, "REGULAR" | "OWN_RETURN">;
  debit: Map<string, DebitSuggestionView[]>;
  rules: Map<string, RuleSuggestionView>;
  /** Aus frueheren Zuordnungen gelernt; nur ohne Regelvorschlag. */
  learned: Map<string, LearnedBankSuggestionView>;
  assignments: Map<string, BankAssignmentView[]>;
}

/**
 * Buchhaltungsdaten der Umsaetze einer Seite (je Art ein Aufruf, nie je Zeile): Art, Beleg- und Regelvorschlaege, Zuordnungen.
 * Buchhaltung aus -> nur die Art und die Verbindungen mit schon eingetragenen Zahlungen. Vorschlaege sind nur Vorschlaege; gebucht wird erst nach Bestaetigung.
 */
export async function loadRowAccounting(orgId: string, txIds: readonly string[], enabled: boolean): Promise<RowAccountingExtras> {
  const ids = [...new Set(txIds)].slice(0, MAX_ROWS);
  const kinds = new Map<string, "REGULAR" | "OWN_RETURN">();
  const out: RowAccountingExtras = { kinds, debit: new Map(), rules: new Map(), learned: new Map(), assignments: new Map() };
  if (ids.length === 0) return out;
  const rows = await dbInternal.bankTransaction.findMany({ where: { orgId, id: { in: ids } }, select: { id: true, kind: true } });
  for (const r of rows) kinds.set(r.id, r.kind === "OWN_RETURN" ? "OWN_RETURN" : "REGULAR");
  const assignmentsOf = (target?: string) =>
    dbInternal.bankAssignment.findMany({
      where: { orgId, transactionId: { in: ids }, kind: "ASSIGN", ...(target ? { target } : {}) },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      take: 2000,
      select: {
        id: true, transactionId: true, target: true, amountCents: true, categoryKey: true, taxCode: true, incomingInvoiceId: true,
        counterpartTransactionId: true, text: true, createdAt: true, undoneBy: { select: { id: true } },
      },
    });
  // Verbindungen mit schon eingetragenen Zahlungen gibt es auch ohne Buchhaltung.
  if (!enabled) {
    addAssignments(out.assignments, await assignmentsOf(RECORDED_TARGET), new Map());
    return out;
  }

  const [debit, rules, ctx, assigned] = await Promise.all([
    suggestDebitMatches(orgId, ids),
    ruleSuggestions(orgId, ids, { record: false }),
    loadCategoryContext(dbInternal, orgId),
    assignmentsOf(),
  ]);
  for (const [id, list] of debit) {
    out.debit.set(
      id,
      list.map((s) => ({
        incomingInvoiceId: s.incomingInvoiceId,
        target: s.target,
        number: s.number,
        supplierName: s.supplierName,
        paymentCents: s.paymentCents,
        skontoCents: s.skontoCents,
        openCents: s.openCents,
        ...(s.fxDifferenceCents === undefined ? {} : { fxDifferenceCents: s.fxDifferenceCents }),
        ...(s.original ? { original: s.original } : {}),
        reasons: [...s.reasons],
      })),
    );
  }
  for (const [id, r] of rules) out.rules.set(id, r);
  out.learned = await learnedBankSuggestions(orgId, ids.filter((id) => !rules.has(id)), ctx);
  addAssignments(out.assignments, assigned, new Map(ctx.categories.map((c) => [c.key, c.name])));
  return out;
}

type AssignedRow = Omit<BankAssignmentView, "categoryName" | "undone" | "createdAt"> & { transactionId: string; createdAt: Date; undoneBy: { id: string } | null };

function addAssignments(out: Map<string, BankAssignmentView[]>, rows: readonly AssignedRow[], names: ReadonlyMap<string, string>): void {
  for (const a of rows) {
    const view: BankAssignmentView = {
      id: a.id,
      target: a.target,
      amountCents: a.amountCents,
      categoryKey: a.categoryKey,
      categoryName: a.categoryKey === null ? null : (names.get(a.categoryKey) ?? a.categoryKey),
      taxCode: a.taxCode,
      incomingInvoiceId: a.incomingInvoiceId,
      counterpartTransactionId: a.counterpartTransactionId,
      text: a.text,
      undone: a.undoneBy !== null,
      createdAt: a.createdAt.toISOString(),
    };
    const list = out.get(a.transactionId);
    if (list) list.push(view);
    else out.set(a.transactionId, [view]);
  }
}

// ---------- Schreiben ----------

/**
 * Buchungsregel aus dem Lernvorschlag eines Umsatzes (gleiche Gegenkonto-IBAN und Richtung). Der Vorschlag wird hier neu
 * berechnet, aus dem Browser kommt nur die Id. Die Autobuchung bleibt aus.
 */
export async function createRuleFromLearnedCore(orgId: string, actor: string, txId: unknown): Promise<UiResult<{ ruleId: string }>> {
  try {
    if (typeof txId !== "string" || txId === "" || txId.length > 64) return { ok: false, error: NOT_FOUND };
    if (!(await isAccountingEnabled(dbInternal, orgId))) return { ok: false, error: NOT_ENABLED };
    const [rules, learned, tx] = await Promise.all([
      ruleSuggestions(orgId, [txId], { record: false }),
      learnedBankSuggestions(orgId, [txId]),
      dbInternal.bankTransaction.findFirst({ where: { orgId, id: txId }, select: { direction: true, counterpartyName: true, counterpartyIban: true } }),
    ]);
    const s = learned.get(txId);
    if (!tx || !s || rules.has(txId)) return { ok: false, error: NO_LEARNED };
    const rule = await createBankRule(
      orgId,
      {
        name: (tx.counterpartyName?.trim() || s.categoryName).slice(0, 80).trim(),
        direction: tx.direction,
        counterpartyIban: tx.counterpartyIban,
        categoryKey: s.categoryKey,
        ...(s.taxCode !== null ? { taxCode: s.taxCode } : {}),
      },
      actor,
    );
    return { ok: true, data: { ruleId: rule.id } };
  } catch (e) {
    return failure(e, "Regel aus Vorschlag");
  }
}

export interface AssignResultDto {
  assignments: number;
  /** Zu mindestens einer neuen Zuordnung verlangt die Kategorie einen Beleg, und es liegt keiner vor. */
  receiptMissing: boolean;
  /** Nur bei gewuenschtem Eigenbeleg: Nummer oder Grund, warum er fehlt (die Zuordnung ist trotzdem gebucht). */
  ownReceipt: { reference: string | null; problem: string | null } | null;
  restCents: number;
  status: string;
  replayed: boolean;
}

/** Zuordnung auf eine Kategorie mit Belegpflicht (ein Beleg haengt an einer neuen Zuordnung noch nie). */
async function receiptMissingFor(orgId: string, assignments: readonly AssignedLine[]): Promise<AssignedLine | null> {
  const keys = assignments.flatMap((a) => (a.target === "CATEGORY" && a.categoryKey !== null ? [a.categoryKey] : []));
  if (keys.length === 0) return null;
  const required = await dbInternal.bookingCategory.findMany({ where: { orgId, key: { in: keys }, receiptRequired: true }, select: { key: true } });
  return assignments.find((a) => required.some((c) => c.key === a.categoryKey)) ?? null;
}

const ownReceiptWish = ownReceiptSchema.pick({ payee: true, reason: true });

/** Umsatz zuordnen; mit `ownReceipt` (Empfaenger, Grund) danach gleich der Eigenbeleg zu der einen Zuordnung. */
export async function assignCore(orgId: string, actor: string, txId: unknown, input: unknown, opts: { now?: Date; ownReceipt?: unknown } = {}): Promise<UiResult<AssignResultDto>> {
  try {
    if (typeof txId !== "string") throw new NotFoundError(NOT_FOUND);
    // Zuerst die Eingaben pruefen (feste Meldung des Schemas), dann der Dienst (Sperren, Buchung, Invariante).
    const { idempotencyKey } = bankAssignSchema.parse(input);
    const wish = opts.ownReceipt === undefined ? null : ownReceiptWish.parse(opts.ownReceipt);
    const now = opts.now ? { now: opts.now } : {};
    const r = await assignBankTransaction(orgId, txId, input, actor, { createdBy: "user", ...now });
    const missing = await receiptMissingFor(orgId, r.assignments);
    let ownReceipt: AssignResultDto["ownReceipt"] = null;
    if (wish !== null && missing !== null) {
      const { bookingDate } = await dbInternal.bankTransaction.findFirstOrThrow({ where: { orgId, id: txId }, select: { bookingDate: true } });
      const made = await ownReceiptCore(
        orgId,
        actor,
        { ...wish, date: bookingDate.toISOString().slice(0, 10), amountCents: missing.amountCents, assignmentId: missing.id, idempotencyKey: `${idempotencyKey}:eb` },
        now,
      );
      ownReceipt = made.ok ? { reference: made.data.reference, problem: made.data.linkProblem } : { reference: null, problem: made.error };
    }
    return {
      ok: true,
      data: {
        assignments: r.assignments.length,
        receiptMissing: missing !== null && (ownReceipt === null || ownReceipt.problem !== null),
        ownReceipt,
        restCents: r.transaction.restCents,
        status: r.transaction.status,
        replayed: r.replayed,
      },
    };
  } catch (e) {
    return failure(e, "zuordnen");
  }
}

export interface UndoResultDto {
  status: string;
  shifted: boolean;
  replayed: boolean;
}

export async function undoAssignmentCore(orgId: string, actor: string, txId: unknown, input: unknown, opts: { now?: Date } = {}): Promise<UiResult<UndoResultDto>> {
  try {
    if (typeof txId !== "string") throw new NotFoundError(NOT_FOUND);
    const r = await undoBankAssignment(orgId, txId, input, actor, opts.now ? { now: opts.now } : {});
    return { ok: true, data: { status: r.transaction.status, shifted: r.shifted, replayed: r.replayed } };
  } catch (e) {
    return failure(e, "zurücknehmen");
  }
}

export interface LinkResultDto {
  mode: "BANK" | "CASH";
  replayed: boolean;
}

export async function linkReceiptCore(orgId: string, actor: string, input: unknown, opts: { now?: Date } = {}): Promise<UiResult<LinkResultDto>> {
  try {
    const r = await linkReceipt(orgId, input, actor, opts.now ? { now: opts.now } : {});
    return { ok: true, data: { mode: r.mode, replayed: r.replayed } };
  } catch (e) {
    return failure(e, "verknüpfen");
  }
}

export interface OwnReceiptResultDto {
  incomingInvoiceId: string;
  reference: string;
  replayed: boolean;
  linked: boolean;
  /** Fester Text, warum die gewuenschte Verknuepfung nicht zustande kam (Beleg ist trotzdem angelegt). */
  linkProblem: string | null;
}

export async function ownReceiptCore(orgId: string, actor: string, input: unknown, opts: { now?: Date } = {}): Promise<UiResult<OwnReceiptResultDto>> {
  try {
    const r = await createOwnReceipt(orgId, input, actor, opts.now ? { now: opts.now } : {});
    let linkProblem: string | null = null;
    if (r.link.requested && !r.link.linked) {
      const code = r.link.code;
      linkProblem = code !== null && code in ERROR_TEXT_LOOKUP ? ERROR_TEXT_LOOKUP[code]! : "Der Beleg wurde angelegt, konnte aber nicht verknüpft werden.";
    }
    return { ok: true, data: { incomingInvoiceId: r.incomingInvoiceId, reference: r.reference, replayed: r.replayed, linked: r.link.linked, linkProblem } };
  } catch (e) {
    return failure(e, "Eigenbeleg");
  }
}

export interface AcceptRowDto {
  transactionId: string;
  ok: boolean;
  error: string | null;
  /** Nur bei Erfolg: Angaben fuer „Rückgängig“. */
  undo?: AcceptedProposal;
}

/**
 * Angezeigte Vorschlaege uebernehmen: jede Zeile einzeln gebucht, eine gescheiterte haelt die anderen nicht auf. Der Server
 * berechnet jeden Vorschlag neu und bucht nur, was der Fingerabdruck der Anzeige beschreibt.
 */
export async function acceptProposalsCore(orgId: string, actor: string, input: unknown, opts: { now?: Date } = {}): Promise<UiResult<AcceptRowDto[]>> {
  const parsed = acceptProposalsSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: firstError(parsed.error.issues) };
  const rows: AcceptRowDto[] = [];
  for (const { transactionId, fingerprint } of parsed.data.items) {
    try {
      const undo = await acceptBankProposal(orgId, transactionId, fingerprint, actor, { createdBy: "user", onlySure: parsed.data.onlySure, ...(opts.now ? { now: opts.now } : {}) });
      rows.push({ transactionId, ok: true, error: null, undo });
    } catch (e) {
      rows.push({ transactionId, ok: false, error: failure(e, "Vorschlag").error });
    }
  }
  return { ok: true, data: rows };
}

/** Eben Angenommenes zuruecknehmen: je Zahlung einzeln, eine gescheiterte haelt die anderen nicht auf. */
export async function undoAcceptedCore(orgId: string, actor: string, input: unknown, opts: { now?: Date } = {}): Promise<UiResult<AcceptRowDto[]>> {
  const parsed = undoAcceptedSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: firstError(parsed.error.issues) };
  const rows: AcceptRowDto[] = [];
  for (const { transactionId, ...accepted } of parsed.data.items) {
    try {
      await undoAcceptedProposal(orgId, transactionId, accepted, actor, { createdBy: "user", ...(opts.now ? { now: opts.now } : {}) });
      rows.push({ transactionId, ok: true, error: null });
    } catch (e) {
      rows.push({ transactionId, ok: false, error: failure(e, "zurücknehmen").error });
    }
  }
  return { ok: true, data: rows };
}

/** Freie Suche nach offenen Eingangsbelegen für den Zuordnungsdialog (Org-Scope, höchstens 20 Treffer, nur lesend). */
export async function searchIncomingCore(orgId: string, txId: unknown, query: unknown): Promise<UiResult<AssignableIncomingHit[]>> {
  try {
    if (typeof txId !== "string" || typeof query !== "string" || query.trim().length === 0) return { ok: false, error: "Bitte einen Suchbegriff eingeben." };
    if (!(await isAccountingEnabled(dbInternal, orgId))) return { ok: false, error: NOT_ENABLED };
    const tx = await dbInternal.bankTransaction.findFirst({ where: { id: txId, orgId }, select: { direction: true } });
    if (!tx) throw new NotFoundError(NOT_FOUND);
    if (tx.direction !== "DBIT" && tx.direction !== "CRDT") return { ok: true, data: [] };
    return { ok: true, data: await searchAssignableIncoming(orgId, query, tx.direction) };
  } catch (e) {
    return failure(e, "suchen");
  }
}
