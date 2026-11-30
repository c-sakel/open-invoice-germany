/**
 * Gemeinsame Aktionen der Bank- und Kassenschnittstellen. REST (`/api/v1/BankTransaction/{id}/...`,
 * `/api/v1/Accounting/{BankRule,CashBook,...}`) und MCP rufen dieselben Funktionen mit denselben Zod-Schemas auf. Hier liegen
 * die Prüfungen, die nicht in den Domänendiensten stehen (Zuordnung gehört zum Umsatz, Eintrag zum Kassenbuch der URL;
 * fremde oder unbekannte Kennung -> 404) und die Serialisierung. Einen Schalter für die Autobuchung und eine
 * IBAN-Zuordnung zu Geldkonten gibt es hier bewusst nicht (nur in der Oberfläche).
 */
import { z } from "zod";
import { dbInternal } from "@/lib/db";
import { NotFoundError } from "@/domain/errors";
import { assignBankTransaction, undoBankAssignment } from "@/domain/accounting/bank/assign";
import { getBankTransactionAccounting } from "@/domain/accounting/bank/assign-read";
import { getBalanceCheck } from "@/domain/accounting/bank/balance-check";
import { listMoneyAccounts } from "@/domain/accounting/bank/money-accounts";
import { createOwnReceipt, linkReceipt, listMissingReceipts } from "@/domain/accounting/bank/receipts";
import { archiveBankRule, createBankRule, listBankRuleHits, listBankRules, updateBankRule } from "@/domain/accounting/bank/rules";
import { archiveCashBook, createCashBook } from "@/domain/accounting/cash/book";
import { countCash } from "@/domain/accounting/cash/count";
import { addCashEntry, reverseCashEntry } from "@/domain/accounting/cash/entry";
import { listCashBook, listCashBooks } from "@/domain/accounting/cash/read";
import { CASH_BOOK_NOT_FOUND, CASH_ENTRY_NOT_FOUND } from "@/domain/accounting/cash/texts";
import { bankIdempotencyKey, bankRuleSchema, bankRuleUpdateSchema, cashBookSchema } from "@/schemas/bank-accounting";
import {
  bankApiIdSchema,
  bankAssignBodySchema,
  bankReceiptLinkBodySchema,
  bankRuleHitQuerySchema,
  bankRuleListQuerySchema,
  bankUndoBodySchema,
  cashCountBodySchema,
  cashEntryBodySchema,
  cashMonthQuerySchema,
  cashReceiptLinkBodySchema,
  cashReverseBodySchema,
  missingReceiptQuerySchema,
  ownReceiptBodySchema,
} from "@/schemas/bank-accounting-api";
import {
  serializeAssignResult,
  serializeBalanceCheck,
  serializeBankRule,
  serializeBankRuleHit,
  serializeBankTransactionAccounting,
  serializeCashBookSummary,
  serializeCashCount,
  serializeCashEntry,
  serializeCashMonth,
  serializeCreatedCashBook,
  serializeMissingReceipts,
  serializeMoneyAccounts,
  serializeOwnReceipt,
  serializeReceiptLink,
  serializeUndoResult,
} from "@/api/serializers/bank-accounting";

/** Meldung bei fehlendem Idempotency-Key (Pflicht bei allen schreibenden Aufrufen). */
export const BANK_IDEMPOTENCY_REQUIRED = "Idempotency-Key ist bei Buchungen Pflicht.";

const TX_NOT_FOUND = "Bankumsatz nicht gefunden.";
const ASSIGNMENT_NOT_FOUND = "Zuordnung nicht gefunden.";
const RULE_NOT_FOUND = "Regel nicht gefunden.";

export type Channel = "api" | "mcp";

/**
 * Setzt den Idempotenz-Schlüssel in den Rumpf: Der Header (REST) ist Pflicht und zugleich der Schlüssel des Dienstes. Steht im
 * Rumpf ebenfalls einer, muss er gleich sein (sonst 400). Kein Objekt im Rumpf -> der Dienst lehnt es als ungültig ab.
 */
export function withKey(raw: unknown, key: string): unknown {
  if (raw === undefined || raw === null) return { idempotencyKey: key };
  if (typeof raw !== "object" || Array.isArray(raw)) return raw;
  const body = raw as Record<string, unknown>;
  if (body.idempotencyKey !== undefined && body.idempotencyKey !== key) {
    throw new z.ZodError([{ code: "custom", path: ["idempotencyKey"], message: "Idempotenz-Schlüssel: Header und Rumpf weichen ab" }]);
  }
  return { ...body, idempotencyKey: key };
}

/** Autobuchung gibt es nur in der Oberfläche: Felder dazu im Rumpf sind ein Fehler statt still ignoriert zu werden. */
function rejectAutoBook(raw: unknown): void {
  if (raw !== null && typeof raw === "object" && !Array.isArray(raw) && Object.keys(raw).some((k) => k.toLowerCase().startsWith("autobook"))) {
    throw new z.ZodError([{ code: "custom", path: ["autoBook"], message: "Autobuchung: nur in der Oberfläche einstellbar" }]);
  }
}

function checkedId(id: string, message: string): string {
  const r = bankApiIdSchema.safeParse(id);
  if (!r.success) throw new NotFoundError(message);
  return r.data;
}

async function assertTransactionOfOrg(orgId: string, txId: string): Promise<string> {
  const id = checkedId(txId, TX_NOT_FOUND);
  const row = await dbInternal.bankTransaction.findFirst({ where: { id, orgId }, select: { id: true } });
  if (!row) throw new NotFoundError(TX_NOT_FOUND);
  return row.id;
}

async function assertRuleOfOrg(orgId: string, ruleId: string): Promise<string> {
  const id = checkedId(ruleId, RULE_NOT_FOUND);
  const row = await dbInternal.bankRule.findFirst({ where: { id, orgId }, select: { id: true } });
  if (!row) throw new NotFoundError(RULE_NOT_FOUND);
  return row.id;
}

async function assertCashBookOfOrg(orgId: string, cashBookId: string): Promise<string> {
  const id = checkedId(cashBookId, CASH_BOOK_NOT_FOUND);
  const row = await dbInternal.cashBook.findFirst({ where: { id, orgId }, select: { id: true } });
  if (!row) throw new NotFoundError(CASH_BOOK_NOT_FOUND);
  return row.id;
}

// ── Zuordnung eines Bankumsatzes ──

export async function readTransactionAccounting(orgId: string, txId: string) {
  return serializeBankTransactionAccounting(await getBankTransactionAccounting(orgId, await assertTransactionOfOrg(orgId, txId)));
}

export async function assignTransaction(orgId: string, txId: string, raw: unknown, key: string, actor: string, channel: Channel) {
  const id = await assertTransactionOfOrg(orgId, txId);
  const body = bankAssignBodySchema.parse(withKey(raw, key));
  return serializeAssignResult(await assignBankTransaction(orgId, id, body, actor, { createdBy: channel }));
}

export async function undoTransactionAssignment(orgId: string, txId: string, assignmentId: string, raw: unknown, key: string, actor: string) {
  const id = await assertTransactionOfOrg(orgId, txId);
  const body = bankUndoBodySchema.parse(withKey(raw, key));
  // Der Dienst prüft Zuordnung und Umsatz gemeinsam (sonst 404).
  return serializeUndoResult(await undoBankAssignment(orgId, id, { ...body, assignmentId: checkedId(assignmentId, ASSIGNMENT_NOT_FOUND) }, actor));
}

/** Beleg an eine Zuordnung (Kategorie) dieses Umsatzes verknüpfen; gehört die Zuordnung nicht zum Umsatz -> 404. */
export async function linkTransactionReceipt(orgId: string, txId: string, raw: unknown, key: string, actor: string) {
  const id = await assertTransactionOfOrg(orgId, txId);
  const body = bankReceiptLinkBodySchema.parse(withKey(raw, key));
  const own = await dbInternal.bankAssignment.findFirst({ where: { id: body.assignmentId, orgId, transactionId: id, kind: "ASSIGN" }, select: { id: true } });
  if (!own) throw new NotFoundError(ASSIGNMENT_NOT_FOUND);
  return serializeReceiptLink(await linkReceipt(orgId, { assignmentId: body.assignmentId, incomingInvoiceId: body.incomingInvoiceId, idempotencyKey: body.idempotencyKey }, actor));
}

// ── Beleg fehlt, Eigenbeleg ──

export async function readMissingReceipts(orgId: string, raw: unknown) {
  return serializeMissingReceipts(await listMissingReceipts(orgId, missingReceiptQuerySchema.parse(raw)));
}

export async function createOwn(orgId: string, raw: unknown, key: string, actor: string) {
  return serializeOwnReceipt(await createOwnReceipt(orgId, ownReceiptBodySchema.parse(withKey(raw, key)), actor));
}

// ── Geldkonten, Saldo-Abgleich ──

export async function readBalanceCheck(orgId: string) {
  return serializeBalanceCheck(await getBalanceCheck(orgId));
}

export async function readMoneyAccounts(orgId: string) {
  return serializeMoneyAccounts(await listMoneyAccounts(orgId));
}

// ── Bankregeln ──

export async function readBankRules(orgId: string, raw: unknown) {
  const q = bankRuleListQuerySchema.parse(raw);
  return (await listBankRules(orgId, { includeArchived: q.includeArchived === true })).map(serializeBankRule);
}

export async function createRule(orgId: string, raw: unknown, key: string, actor: string) {
  rejectAutoBook(raw);
  const { replayed, ...view } = await createBankRule(orgId, bankRuleSchema.parse(withKey(raw, key)), actor);
  return { ...serializeBankRule(view), replayed };
}

export async function updateRule(orgId: string, ruleId: string, raw: unknown, key: string, actor: string) {
  rejectAutoBook(raw);
  const id = await assertRuleOfOrg(orgId, ruleId);
  const r = await updateBankRule(orgId, id, bankRuleUpdateSchema.parse(withKey(raw, key)), actor);
  return { ...serializeBankRule(r.rule), changed: r.changed, replayed: r.replayed };
}

export async function archiveRule(orgId: string, ruleId: string, key: string, actor: string) {
  bankIdempotencyKey.parse(key); // Format wie bei allen Schreibaufrufen (8 bis 100 Zeichen); die Operation selbst ist zustandsbasiert
  const r = await archiveBankRule(orgId, await assertRuleOfOrg(orgId, ruleId), actor);
  return { ...serializeBankRule(r.rule), changed: r.changed, replayed: r.replayed };
}

export async function readRuleHits(orgId: string, raw: unknown) {
  const q = bankRuleHitQuerySchema.parse(raw);
  if (q.ruleId !== undefined) await assertRuleOfOrg(orgId, q.ruleId);
  if (q.transactionId !== undefined) await assertTransactionOfOrg(orgId, q.transactionId);
  return (await listBankRuleHits(orgId, q)).map(serializeBankRuleHit);
}

// ── Kassenbuch ──

export async function readCashBooks(orgId: string) {
  return (await listCashBooks(orgId)).map(serializeCashBookSummary);
}

export async function createCashBookAction(orgId: string, raw: unknown, key: string, actor: string) {
  return serializeCreatedCashBook(await createCashBook(orgId, cashBookSchema.parse(withKey(raw, key)), actor));
}

/** Kassenbuch archivieren (nur bei Bestand 0, sonst CASH_NOT_EMPTY); schon archiviert = changed false. Zustandsbasiert: der Schlüssel wird nur auf Format geprüft. */
export async function archiveCashBookAction(orgId: string, cashBookId: string, key: string, actor: string) {
  bankIdempotencyKey.parse(key);
  const r = await archiveCashBook(orgId, await assertCashBookOfOrg(orgId, cashBookId), actor);
  return { id: r.id, changed: r.changed };
}

/** Beleg an einen Kategorie-Eintrag des Kassenbuchs verknüpfen; der Eintrag muss zum Kassenbuch der URL gehören, sonst 404. */
export async function linkCashEntryReceipt(orgId: string, cashBookId: string, entryId: string, raw: unknown, key: string, actor: string) {
  const id = await assertCashBookOfOrg(orgId, cashBookId);
  const body = cashReceiptLinkBodySchema.parse(withKey(raw, key));
  const eid = checkedId(entryId, CASH_ENTRY_NOT_FOUND);
  const own = await dbInternal.cashEntry.findFirst({ where: { id: eid, orgId, cashBookId: id }, select: { id: true } });
  if (!own) throw new NotFoundError(CASH_ENTRY_NOT_FOUND);
  return serializeReceiptLink(await linkReceipt(orgId, { cashEntryId: eid, incomingInvoiceId: body.incomingInvoiceId, idempotencyKey: body.idempotencyKey }, actor));
}

export async function readCashEntries(orgId: string, cashBookId: string, raw: unknown) {
  const q = cashMonthQuerySchema.parse(raw);
  return serializeCashMonth(await listCashBook(orgId, await assertCashBookOfOrg(orgId, cashBookId), q));
}

export async function addEntry(orgId: string, cashBookId: string, raw: unknown, key: string, actor: string) {
  const id = await assertCashBookOfOrg(orgId, cashBookId);
  const body = cashEntryBodySchema.parse(withKey(raw, key));
  return serializeCashEntry(await addCashEntry(orgId, { ...body, cashBookId: id }, actor));
}

/** Der Eintrag muss zum Kassenbuch der URL gehören, sonst 404. */
export async function reverseEntry(orgId: string, cashBookId: string, entryId: string, raw: unknown, key: string, actor: string) {
  const id = await assertCashBookOfOrg(orgId, cashBookId);
  const body = cashReverseBodySchema.parse(withKey(raw, key));
  const eid = checkedId(entryId, CASH_ENTRY_NOT_FOUND);
  const own = await dbInternal.cashEntry.findFirst({ where: { id: eid, orgId, cashBookId: id }, select: { id: true } });
  if (!own) throw new NotFoundError(CASH_ENTRY_NOT_FOUND);
  return serializeCashEntry(await reverseCashEntry(orgId, { ...body, cashEntryId: eid }, actor));
}

export async function countCashBook(orgId: string, cashBookId: string, raw: unknown, key: string, actor: string) {
  const id = await assertCashBookOfOrg(orgId, cashBookId);
  const body = cashCountBodySchema.parse(withKey(raw, key));
  return serializeCashCount(await countCash(orgId, { ...body, cashBookId: id }, actor));
}
