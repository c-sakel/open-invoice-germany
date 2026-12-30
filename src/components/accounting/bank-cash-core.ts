/**
 * Kern der Server-Actions fuer Kassenbuch, Geldkonten und Bankregeln: dieselben Domainfunktionen und Zod-Schemas wie
 * REST/MCP, mit festen Texten fuer die Oberflaeche. Organisation und Akteur kommen vom Aufrufer (Sitzung); die
 * Freigabe der Buchhaltung wird hier serverseitig noch einmal geprueft. Autobuchung schaltet nur diese Oberflaeche
 * (Bestaetigung Pflicht, Obergrenze Pflicht); Anlegen und Aendern ignorieren Autobuchungsfelder (Zod verwirft unbekannte
 * Felder). Unbekannte Fehler gehen nur ueber describeError ins Protokoll.
 */
import { z, ZodError } from "zod";
import { describeError } from "@/lib/safe-error";
import { NotFoundError } from "@/domain/errors";
import { AccountingError } from "@/domain/accounting/errors";
import { getAccountingSettings } from "@/domain/accounting/settings";
import { archiveCashBook, createCashBook } from "@/domain/accounting/cash/book";
import { addCashEntry, reverseCashEntry } from "@/domain/accounting/cash/entry";
import { countCash } from "@/domain/accounting/cash/count";
import { setLedgerIban } from "@/domain/accounting/bank/money-accounts";
import { archiveBankRule, createBankRule, setRuleAutoBook, updateBankRule } from "@/domain/accounting/bank/rules";
import { countMissingReceipts } from "@/domain/accounting/bank/receipts";
import { ledgerIbanSchema, bankRuleAutoBookSchema, bankRuleSchema, bankRuleUpdateSchema, cashBookSchema, cashCountSchema, cashEntrySchema, cashReverseSchema } from "@/schemas/bank-accounting";
import { bankCashErrorMessage, NOT_FOUND_TEXT } from "./bank-cash-ui";
import { GENERIC_ACCOUNTING_ERROR } from "./accounting-ui";
import { firstError } from "@/lib/forms/issue-text";

export type UiResult<T> = { ok: true; data: T } | { ok: false; error: string };

interface NowOption {
  now?: Date;
}

export function bankCashFailure(e: unknown, what: string): { ok: false; error: string } {
  if (e instanceof ZodError) return { ok: false, error: firstError(e.issues) };
  if (e instanceof AccountingError) return { ok: false, error: bankCashErrorMessage(e.code, e.details) };
  if (e instanceof NotFoundError) return { ok: false, error: NOT_FOUND_TEXT };
  console.error(`Buchhaltung ${what}:`, describeError(e));
  return { ok: false, error: GENERIC_ACCOUNTING_ERROR };
}

/** Serverseitige Sperre: nur bei eingerichteter UND eingeschalteter Buchhaltung. */
export async function assertBankCashEnabled(orgId: string): Promise<void> {
  const s = await getAccountingSettings(orgId);
  if (!s.setupCompletedAt) throw new AccountingError("NOT_SET_UP");
  if (!s.enabled) throw new AccountingError("NOT_ENABLED");
}

/* ---------- Kassenbuch ---------- */

export async function createCashBookCore(orgId: string, actor: string, input: unknown, options: NowOption = {}): Promise<UiResult<{ id: string; name: string }>> {
  try {
    const v = cashBookSchema.parse(input);
    await assertBankCashEnabled(orgId);
    const r = await createCashBook(orgId, v, actor, options);
    return { ok: true, data: { id: r.id, name: r.name } };
  } catch (e) {
    return bankCashFailure(e, "Kassenbuch anlegen");
  }
}

const cashBookIdSchema = z.object({ cashBookId: z.string("Kassenbuch fehlt").trim().min(1, "Kassenbuch fehlt").max(64, "Kassenbuch fehlt") });

export async function archiveCashBookCore(orgId: string, actor: string, input: unknown, options: NowOption = {}): Promise<UiResult<{ changed: boolean }>> {
  try {
    const v = cashBookIdSchema.parse(input);
    await assertBankCashEnabled(orgId);
    const r = await archiveCashBook(orgId, v.cashBookId, actor, options);
    return { ok: true, data: { changed: r.changed } };
  } catch (e) {
    return bankCashFailure(e, "Kassenbuch archivieren");
  }
}

export interface CashEntryDto {
  id: string;
  seq: number;
  date: string;
  replayed: boolean;
}

export async function addCashEntryCore(orgId: string, actor: string, input: unknown, options: NowOption = {}): Promise<UiResult<CashEntryDto>> {
  try {
    const v = cashEntrySchema.parse(input);
    await assertBankCashEnabled(orgId);
    const r = await addCashEntry(orgId, v, actor, options);
    return { ok: true, data: { id: r.id, seq: r.seq, date: r.date, replayed: r.replayed } };
  } catch (e) {
    return bankCashFailure(e, "Kassenbucheintrag");
  }
}

export async function reverseCashEntryCore(orgId: string, actor: string, input: unknown, options: NowOption = {}): Promise<UiResult<CashEntryDto>> {
  try {
    const v = cashReverseSchema.parse(input);
    await assertBankCashEnabled(orgId);
    const r = await reverseCashEntry(orgId, v, actor, options);
    return { ok: true, data: { id: r.id, seq: r.seq, date: r.date, replayed: r.replayed } };
  } catch (e) {
    return bankCashFailure(e, "Kassenstorno");
  }
}

export interface CashCountDto {
  id: string;
  bookBalanceCents: number;
  countedCents: number;
  differenceCents: number;
  differenceSeq: number | null;
  replayed: boolean;
}

export async function countCashCore(orgId: string, actor: string, input: unknown, options: NowOption = {}): Promise<UiResult<CashCountDto>> {
  try {
    const v = cashCountSchema.parse(input);
    await assertBankCashEnabled(orgId);
    const r = await countCash(orgId, v, actor, options);
    return { ok: true, data: { id: r.id, bookBalanceCents: r.bookBalanceCents, countedCents: r.countedCents, differenceCents: r.differenceCents, differenceSeq: r.differenceSeq, replayed: r.replayed } };
  } catch (e) {
    return bankCashFailure(e, "Kassensturz");
  }
}

/* ---------- Geldkonten ---------- */

const ibanInputSchema = z.object({
  accountNumber: z.number("Konto: ganze Zahl").int("Konto: ganze Zahl").min(1, "Konto: ganze Zahl").max(99_999_999, "Konto: ganze Zahl"),
  iban: ledgerIbanSchema,
  /** Bestaetigung der Zuordnung (die IBAN ist nach der ersten Buchung gesperrt). */
  confirm: z.literal(true, "Bestätigung erforderlich"),
});

export async function setLedgerIbanCore(orgId: string, actor: string, input: unknown, options: NowOption = {}): Promise<UiResult<{ ibanMasked: string | null; changed: boolean }>> {
  try {
    const v = ibanInputSchema.parse(input);
    await assertBankCashEnabled(orgId);
    const r = await setLedgerIban(orgId, { accountNumber: v.accountNumber, iban: v.iban }, actor, options);
    return { ok: true, data: { ibanMasked: r.ibanMasked, changed: r.changed } };
  } catch (e) {
    return bankCashFailure(e, "IBAN zuordnen");
  }
}

/* ---------- Bankregeln ---------- */

const ruleIdSchema = z.object({ ruleId: z.string("Regel fehlt").trim().min(1, "Regel fehlt").max(64, "Regel fehlt") });

export async function createBankRuleCore(orgId: string, actor: string, input: unknown, options: NowOption = {}): Promise<UiResult<{ id: string; replayed: boolean }>> {
  try {
    const v = bankRuleSchema.parse(input);
    await assertBankCashEnabled(orgId);
    const r = await createBankRule(orgId, v, actor, options);
    return { ok: true, data: { id: r.id, replayed: r.replayed } };
  } catch (e) {
    return bankCashFailure(e, "Regel anlegen");
  }
}

export async function updateBankRuleCore(orgId: string, actor: string, input: unknown, options: NowOption = {}): Promise<UiResult<{ id: string; changed: boolean }>> {
  try {
    const { ruleId } = ruleIdSchema.parse(input);
    const v = bankRuleUpdateSchema.parse(input);
    await assertBankCashEnabled(orgId);
    const r = await updateBankRule(orgId, ruleId, v, actor, options);
    return { ok: true, data: { id: r.rule.id, changed: r.changed } };
  } catch (e) {
    return bankCashFailure(e, "Regel ändern");
  }
}

export async function archiveBankRuleCore(orgId: string, actor: string, input: unknown, options: NowOption = {}): Promise<UiResult<{ changed: boolean }>> {
  try {
    const { ruleId } = ruleIdSchema.parse(input);
    await assertBankCashEnabled(orgId);
    const r = await archiveBankRule(orgId, ruleId, actor, options);
    return { ok: true, data: { changed: r.changed } };
  } catch (e) {
    return bankCashFailure(e, "Regel archivieren");
  }
}

export async function setRuleAutoBookCore(orgId: string, actor: string, input: unknown, options: NowOption = {}): Promise<UiResult<{ autoBook: boolean; changed: boolean }>> {
  try {
    const { ruleId } = ruleIdSchema.parse(input);
    const v = bankRuleAutoBookSchema.parse(input);
    await assertBankCashEnabled(orgId);
    const r = await setRuleAutoBook(orgId, ruleId, v, actor, options);
    return { ok: true, data: { autoBook: r.rule.autoBook, changed: r.changed } };
  } catch (e) {
    return bankCashFailure(e, "Autobuchung");
  }
}

/* ---------- Zaehler der Navigation ---------- */

/** Zaehler "Belege fehlen" (Belegpflicht ohne Beleg); `enabled: false`, solange die Buchhaltung nicht eingeschaltet ist. */
export async function missingReceiptsCountCore(orgId: string, options: NowOption = {}): Promise<{ enabled: boolean; count: number }> {
  const s = await getAccountingSettings(orgId);
  if (!s.setupCompletedAt || !s.enabled) return { enabled: false, count: 0 };
  return { enabled: true, count: await countMissingReceipts(orgId, 0, options.now ?? new Date()) };
}
