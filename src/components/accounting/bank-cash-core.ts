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
import { listCashBooks } from "@/domain/accounting/cash/read";
import { MAX_JOURNAL_CENTS } from "@/domain/accounting/constants";
import { effectiveHeader, INCOMING_DOC_SELECT } from "@/domain/accounting/incoming/read";
import { IncomingWorkflowError } from "@/domain/incoming/errors";
import { updateIncomingInvoice } from "@/domain/incoming/update";
import { berlinDateKey } from "@/lib/berlin-time";
import { dbInternal } from "@/lib/db";
import { setLedgerIban } from "@/domain/accounting/bank/money-accounts";
import { archiveBankRule, createBankRule, setRuleAutoBook, updateBankRule } from "@/domain/accounting/bank/rules";
import { countMissingReceipts, linkReceipt } from "@/domain/accounting/bank/receipts";
import { bankIdempotencyKey, ledgerIbanSchema, bankRuleAutoBookSchema, bankRuleSchema, bankRuleUpdateSchema, cashBookSchema, cashCountSchema, cashEntrySchema, cashReverseSchema } from "@/schemas/bank-accounting";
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

const startCashSchema = cashBookSchema.pick({ name: true }).extend({
  /** Was gerade in der Kasse liegt (0 = leer). */
  openingCents: z.number("Betrag fehlt").int("Betrag fehlt").min(0, "Betrag fehlt").max(MAX_JOURNAL_CENTS, "Betrag zu groß"),
  /** Woher das Geld stammt: vom Bankkonto geholt oder privat hineingelegt. */
  source: z.enum(["BANK", "PRIVATE"]).default("BANK"),
  idempotencyKey: bankIdempotencyKey,
});

export interface StartCashDto {
  id: string;
  /** DONE: eingetragen oder leer. EXISTS: im Konto steht schon ein anderer Betrag, bitte zaehlen. FAILED: Anfangsbestand fehlt noch. */
  opening: "DONE" | "EXISTS" | "FAILED";
}

/** Kasse in einem Schritt einrichten: Kassenbuch und, falls schon Geld darin liegt, der erste Eintrag. */
export async function startCashCore(orgId: string, actor: string, input: unknown, options: NowOption = {}): Promise<UiResult<StartCashDto>> {
  try {
    const v = startCashSchema.parse(input);
    await assertBankCashEnabled(orgId);
    const book = await createCashBook(orgId, { name: v.name, idempotencyKey: v.idempotencyKey }, actor, options);
    // Steht schon Geld im Konto (Einrichtung der Buchhaltung oder Wiederholung dieses Aufrufs), wird nichts noch einmal eingetragen.
    const balance = (await listCashBooks(orgId)).find((b) => b.id === book.id)?.balanceCents ?? 0;
    if (balance !== 0 || v.openingCents === 0) return { ok: true, data: { id: book.id, opening: balance === v.openingCents ? "DONE" : "EXISTS" } };
    try {
      await addCashEntry(
        orgId,
        {
          cashBookId: book.id,
          date: berlinDateKey(options.now ?? new Date()),
          direction: "IN",
          amountCents: v.openingCents,
          categoryKey: v.source === "BANK" ? "UMBUCHUNG" : "PRIVATEINLAGE",
          text: "Anfangsbestand der Kasse",
          idempotencyKey: `${v.idempotencyKey.slice(0, 90)}:start`,
        },
        actor,
        options,
      );
    } catch (e) {
      bankCashFailure(e, "Anfangsbestand");
      return { ok: true, data: { id: book.id, opening: "FAILED" } };
    }
    return { ok: true, data: { id: book.id, opening: "DONE" } };
  } catch (e) {
    return bankCashFailure(e, "Kasse einrichten");
  }
}

/** Was von einem eben hochgeladenen Beleg bekannt ist (Vorbelegung des Formulars). */
export interface CashReceiptDto {
  id: string;
  grossCents: number | null;
  supplierName: string | null;
  number: string | null;
  /** Der Beleg steckt schon in einer Buchung. */
  booked: boolean;
}

export async function loadCashReceiptCore(orgId: string, id: unknown): Promise<UiResult<CashReceiptDto>> {
  try {
    const row = await dbInternal.incomingInvoice.findFirst({ where: { id: z.string().min(1).max(64).parse(id), orgId }, select: { ...INCOMING_DOC_SELECT, bookedEntryId: true } });
    if (!row) throw new NotFoundError("Beleg nicht gefunden.");
    const h = effectiveHeader(row);
    return { ok: true, data: { id: row.id, grossCents: h.grossCents, supplierName: h.supplierName, number: h.number, booked: row.bookedEntryId !== null } };
  } catch (e) {
    return bankCashFailure(e, "Beleg lesen");
  }
}

export interface CashEntryDto {
  id: string;
  seq: number;
  date: string;
  replayed: boolean;
  /** Eingetragen, aber der Beleg konnte nicht angehängt werden (fester Text). */
  receiptProblem?: string;
}

/** Angaben zu einem fotografierten Beleg, den das Programm nicht lesen konnte. */
const receiptInfoSchema = z.object({ supplierName: z.string().trim().min(1).max(200), number: z.string().trim().min(1).max(100).optional() });

/** Foto ohne lesbare Angaben: Händler, Tag und Betrag aus dem Eintrag übernehmen und den Beleg danach anhängen. */
async function attachPhoto(orgId: string, actor: string, receiptId: string, entry: { id: string; date: string; amountCents: number; key: string }, info: unknown): Promise<string | null> {
  try {
    const { supplierName, number } = receiptInfoSchema.parse(info);
    await updateIncomingInvoice(orgId, receiptId, { manual: { supplierName, issueDate: entry.date, grossCents: entry.amountCents, currency: "EUR", ...(number === undefined ? {} : { number }) } }, actor);
    await linkReceipt(orgId, { cashEntryId: entry.id, incomingInvoiceId: receiptId, idempotencyKey: `${entry.key.slice(0, 90)}:beleg` }, actor);
    return null;
  } catch (e) {
    const reason = e instanceof ZodError ? "Der Name des Geschäfts fehlt." : e instanceof IncomingWorkflowError ? e.message : bankCashFailure(e, "Beleg anhängen").error;
    return `Der Beleg ist gespeichert, hängt aber noch nicht am Eintrag. ${reason}`;
  }
}

export async function addCashEntryCore(orgId: string, actor: string, input: unknown, options: NowOption = {}): Promise<UiResult<CashEntryDto>> {
  try {
    const v = cashEntrySchema.parse(input);
    await assertBankCashEnabled(orgId);
    const receipt = v.receiptId === undefined ? null : await loadCashReceiptCore(orgId, v.receiptId);
    const photo = receipt?.ok === true && receipt.data.grossCents === null && !receipt.data.booked ? receipt.data.id : null;
    const r = await addCashEntry(orgId, photo === null ? v : { ...v, receiptId: undefined }, actor, options);
    const problem = photo === null ? null : await attachPhoto(orgId, actor, photo, { id: r.id, date: r.date, amountCents: r.amountCents, key: v.idempotencyKey }, (input as { receiptInfo?: unknown }).receiptInfo);
    return { ok: true, data: { id: r.id, seq: r.seq, date: r.date, replayed: r.replayed, ...(problem === null ? {} : { receiptProblem: problem }) } };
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
