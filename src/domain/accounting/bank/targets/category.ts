/**
 * Ziel CATEGORY: Bankumsatz direkt auf eine Kategorie (Gebühr, Zinsen, Privat, Steuerzahlung/-erstattung, Umbuchung).
 * Buchung über `planBankCategoryEntry` (Herkunft BANK, Herkunfts-Id = Zuordnung), Richtung nach D8.
 *
 * Umbuchung (Richtung TRANSFER) mit `counterpartTransactionId` (D5): der Gegenumsatz gehört der Firma, hat die andere
 * Richtung, denselben Betrag wie die Zeile, liegt auf einem anderen Konto mit Geldkonto und ist noch keinem anderen Umsatz
 * zugeordnet. Ausnahme Rückgabe eigener Zahlung: Belastung und Rückgabe (`kind OWN_RETURN`) auf demselben Konto.
 * Fremder oder unbekannter Gegenumsatz -> 404, ungeeigneter -> `COUNTERPART_INVALID`. Je Umsatz genau eine Geldbuchung gegen
 * das Geldtransitkonto; der Transit gleicht sich aus, sobald beide Seiten gebucht sind.
 *
 * Eine Rückgabe eigener Zahlung (`OWN_RETURN`) ist nie Einnahme: nur Kategorien der Richtung TRANSFER.
 * Rücknahme: Generalumkehr der Buchung (Datum nach Spec 3.7), eine mit `bookingMode BANK` verknüpfte Quittung wird gelöst (D6).
 */
import { CATEGORY_DIRECTIONS, LEDGER_KINDS } from "@/schemas/accounting";
import type { BankAssignmentLineInput } from "@/schemas/bank-accounting";
import { NotFoundError } from "@/domain/errors";
import { normalizeIban } from "@/lib/iban";
import { AccountingError } from "../../errors";
import { reverseJournalEntryWithinTx, writeJournalEntryWithinTx } from "../../journal/write";
import { planBankCategoryEntry } from "../../posting/bank";
import type { ManualAccount, ManualCategory } from "../../posting/manual";
import { resolveBankMoneyAccount } from "../money-accounts";
import type { AssignmentRow, TargetHandler, Tx } from "../assign-targets";

type BankCategoryLine = Extract<BankAssignmentLineInput, { target: "CATEGORY" }>;

export interface BankCategoryRef extends ManualCategory {
  name: string;
  receiptRequired: boolean;
}

export interface CategoryContext {
  categories: BankCategoryRef[];
  accounts: ManualAccount[];
}

/** Kategorien (mit Name und Belegpflicht) und Kontenplan der Firma. */
export async function loadCategoryContext(tx: Tx, orgId: string): Promise<CategoryContext> {
  const [cats, accs] = await Promise.all([
    tx.bookingCategory.findMany({
      where: { orgId },
      orderBy: { key: "asc" },
      select: { key: true, name: true, direction: true, defaultTaxCode: true, deductibleBasisPoints: true, receiptRequired: true, archived: true, ledgerAccount: { select: { number: true } } },
    }),
    tx.ledgerAccount.findMany({ where: { orgId }, select: { number: true, kind: true, systemKey: true, archived: true } }),
  ]);
  const categories: BankCategoryRef[] = [];
  for (const c of cats) {
    const direction = CATEGORY_DIRECTIONS.find((d) => d === c.direction);
    if (!direction) continue; // unbekannte Richtung: nicht verwendbar
    categories.push({
      key: c.key,
      name: c.name,
      direction,
      accountNumber: c.ledgerAccount?.number ?? null,
      defaultTaxCode: c.defaultTaxCode,
      deductibleBasisPoints: c.deductibleBasisPoints,
      receiptRequired: c.receiptRequired,
      archived: c.archived,
    });
  }
  const accounts: ManualAccount[] = [];
  for (const a of accs) {
    const kind = LEDGER_KINDS.find((k) => k === a.kind);
    if (kind) accounts.push({ number: a.number, kind, systemKey: a.systemKey, archived: a.archived });
  }
  return { categories, accounts };
}

/** Richtungen ohne Steuerschlüssel (wie der Kategorie-Kern). */
function withoutTax(category: ManualCategory): boolean {
  return category.direction === "PRIVATE" || category.direction === "TRANSFER" || category.direction === "TAX";
}

/** Steuerschlüssel, mit dem eine Zeile gebucht wird (Eingabe oder Standard der Kategorie; ohne Steuer: null). */
export function effectiveTaxCode(category: ManualCategory | undefined, taxCode: string | undefined): string | null {
  if (!category || withoutTax(category)) return null;
  return taxCode ?? category.defaultTaxCode ?? null;
}

/**
 * Ist der Umsatz `txId` schon mit einem anderen Umsatz als `partnerId` gepaart? Gepaart = Gegenumsatz einer aktiven Zuordnung
 * eines anderen Umsatzes, oder eine eigene aktive Zuordnung verweist auf einen anderen Umsatz. Wird für beide Seiten geprüft.
 */
export async function pairedElsewhere(tx: Tx, orgId: string, txId: string, partnerId: string): Promise<boolean> {
  const active = { orgId, kind: "ASSIGN", undoneBy: { is: null } } as const;
  const hit = await tx.bankAssignment.findFirst({
    where: {
      OR: [
        { ...active, counterpartTransactionId: txId, transactionId: { not: partnerId } },
        { ...active, transactionId: txId, counterpartTransactionId: { not: null, notIn: [partnerId] } },
      ],
    },
    select: { id: true },
  });
  return hit !== null;
}

/**
 * Belegung des Gegenumsatzes: offen bzw. teilbelegt mit ausreichendem Rest, oder bereits als Umbuchung (Kategorie der
 * Richtung TRANSFER, gleicher Betrag) ohne Gegenseite bzw. mit Rückverweis auf den eigenen Umsatz zugeordnet.
 * Ignorierte, Rückbuchungs- oder anderweitig (Rechnung, Kategorie) belegte Umsätze sind nicht geeignet.
 */
async function counterpartUsable(
  tx: Tx,
  orgId: string,
  cp: { id: string; status: string; amountCents: number; allocatedCents: number },
  ownId: string,
  amountCents: number,
  transferKeys: readonly string[],
): Promise<boolean> {
  if ((cp.status === "OPEN" || cp.status === "PARTIAL") && cp.amountCents - cp.allocatedCents >= amountCents) return true;
  if (cp.status !== "PARTIAL" && cp.status !== "MATCHED") return false;
  const transfer = await tx.bankAssignment.findFirst({
    where: {
      orgId,
      transactionId: cp.id,
      kind: "ASSIGN",
      undoneBy: { is: null },
      target: "CATEGORY",
      categoryKey: { in: [...transferKeys] },
      amountCents,
      OR: [{ counterpartTransactionId: null }, { counterpartTransactionId: ownId }],
    },
    select: { id: true },
  });
  return transfer !== null;
}

async function assertCounterpart(
  tx: Tx,
  orgId: string,
  own: { id: string; direction: string; kind: string; accountIban: string },
  counterpartId: string,
  amountCents: number,
  transferKeys: readonly string[],
): Promise<void> {
  const cp = await tx.bankTransaction.findFirst({
    where: { id: counterpartId, orgId },
    select: { id: true, direction: true, kind: true, status: true, amountCents: true, allocatedCents: true, currency: true, accountIban: true },
  });
  if (!cp) throw new NotFoundError("Gegenumsatz nicht gefunden.");
  if (cp.id === own.id || cp.direction === own.direction || cp.amountCents !== amountCents || cp.currency !== "EUR") throw new AccountingError("COUNTERPART_INVALID");
  const sameAccount = normalizeIban(cp.accountIban) === normalizeIban(own.accountIban);
  if (sameAccount) {
    // Rückgabe eigener Zahlung: Belastung (DBIT) und Rückgabe (CRDT, OWN_RETURN) auf demselben Konto.
    const credit = own.direction === "CRDT" ? own : cp;
    if (credit.kind !== "OWN_RETURN") throw new AccountingError("COUNTERPART_INVALID");
  } else {
    try {
      await resolveBankMoneyAccount(tx, orgId, cp.accountIban);
    } catch (e) {
      if (e instanceof AccountingError && e.code === "MONEY_ACCOUNT_MISSING") throw new AccountingError("COUNTERPART_INVALID");
      throw e;
    }
  }
  if (!(await counterpartUsable(tx, orgId, cp, own.id, amountCents, transferKeys))) throw new AccountingError("COUNTERPART_INVALID");
  // Beide Seiten: weder der Gegenumsatz noch der eigene Umsatz darf mit einem dritten Umsatz gepaart sein.
  if ((await pairedElsewhere(tx, orgId, cp.id, own.id)) || (await pairedElsewhere(tx, orgId, own.id, cp.id))) throw new AccountingError("COUNTERPART_INVALID");
}

/** Eigene Bankregel der Firma (fremde/unbekannte -> 404). */
async function assertRule(tx: Tx, orgId: string, ruleId: string): Promise<void> {
  const rule = await tx.bankRule.findFirst({ where: { id: ruleId, orgId }, select: { id: true } });
  if (!rule) throw new NotFoundError("Regel nicht gefunden.");
}

export const categoryTarget: TargetHandler<BankCategoryLine> = {
  locks(line) {
    return line.counterpartTransactionId !== undefined ? { bankTransactions: [line.counterpartTransactionId] } : {};
  },
  undoLocks() {
    return {};
  },
  async assign(ctx, line, assignmentId) {
    const { tx, orgId, bankTx } = ctx;
    const { categories, accounts } = await loadCategoryContext(tx, orgId);
    const category = categories.find((c) => c.key === line.categoryKey);
    if (bankTx.kind === "OWN_RETURN" && category !== undefined && category.direction !== "TRANSFER") throw new AccountingError("CATEGORY_UNUSABLE");
    if (line.counterpartTransactionId !== undefined) {
      if (category === undefined || category.direction !== "TRANSFER") throw new AccountingError("COUNTERPART_INVALID");
      const transferKeys = categories.filter((c) => c.direction === "TRANSFER").map((c) => c.key);
      await assertCounterpart(tx, orgId, bankTx, line.counterpartTransactionId, line.amountCents, transferKeys);
    }
    if (line.ruleId !== undefined) await assertRule(tx, orgId, line.ruleId);
    const draft = planBankCategoryEntry({
      direction: bankTx.direction,
      amountCents: line.amountCents,
      day: ctx.day,
      category,
      ...(line.taxCode !== undefined ? { taxCode: line.taxCode } : {}),
      moneyAccount: ctx.moneyAccount,
      accounts,
      taxation: ctx.taxation,
      assignmentId,
      text: ctx.text,
    });
    const res = await writeJournalEntryWithinTx(tx, orgId, draft, { actor: ctx.actor, now: ctx.now });
    return {
      journalEntryId: res.id,
      categoryKey: line.categoryKey,
      taxCode: effectiveTaxCode(category, line.taxCode),
      counterpartTransactionId: line.counterpartTransactionId ?? null,
      ruleId: line.ruleId ?? null,
    };
  },
  async sameAsStored(ctx, line, row) {
    if (row.target !== "CATEGORY" || row.categoryKey !== line.categoryKey) return false;
    if ((line.counterpartTransactionId ?? null) !== row.counterpartTransactionId || (line.ruleId ?? null) !== row.ruleId) return false;
    const { categories } = await loadCategoryContext(ctx.tx, ctx.orgId);
    return effectiveTaxCode(categories.find((c) => c.key === line.categoryKey), line.taxCode) === row.taxCode;
  },
  async undo(ctx, row: AssignmentRow) {
    if (row.journalEntryId === null) throw new AccountingError("ASSIGNMENT_STATE");
    const res = await reverseJournalEntryWithinTx(ctx.tx, ctx.orgId, row.journalEntryId, { actor: ctx.actor, now: ctx.now, reason: ctx.reason });
    // Verknüpfte Quittung (D6) lösen: der Beleg ist danach wieder ungebucht.
    const linked = await ctx.tx.incomingInvoice.findMany({ where: { orgId: ctx.orgId, bookedEntryId: row.journalEntryId, bookingMode: "BANK" }, select: { id: true } });
    if (linked.length > 0) {
      await ctx.tx.incomingInvoice.updateMany({ where: { orgId: ctx.orgId, id: { in: linked.map((l) => l.id) }, bookedEntryId: row.journalEntryId }, data: { bookedEntryId: null, bookingMode: null } });
    }
    return { journalEntryId: res.id, bookingDate: res.bookingDate, shifted: res.shifted, changeLog: { unlinkedReceiptIds: linked.map((l) => l.id) } };
  },
};
