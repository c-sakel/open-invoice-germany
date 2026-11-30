/**
 * Bank 2.0 / Kasse — Schema (SQLite): Eindeutigkeiten, Standardwerte, Fremdschluessel. Testjahr 2454.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { dbInternal } from "@/lib/db";

const YEAR = 2454;
let orgId = "";
let importId = "";
let txId = "";
let seq = 100;

async function entry(): Promise<string> {
  seq += 1;
  const e = await dbInternal.journalEntry.create({
    data: {
      orgId,
      fiscalYear: YEAR,
      seq,
      documentDate: new Date(`${YEAR}-01-01T00:00:00.000Z`),
      bookingDate: new Date(`${YEAR}-01-01T00:00:00.000Z`),
      text: "t",
      origin: "BANK",
      originKey: `S-${seq}`,
      contentSha256: "c".repeat(64),
      actor: "tester",
    },
    select: { id: true },
  });
  return e.id;
}

const assign = (extra: Record<string, unknown> = {}) => ({ orgId, transactionId: txId, kind: "ASSIGN", target: "CATEGORY", amountCents: 100, createdBy: "t", ...extra });

beforeAll(async () => {
  const org = await dbInternal.organization.create({
    data: { legalName: "Bank-Schema GmbH", addressLine1: "Weg 1", postalCode: "12345", city: "Teststadt" },
    select: { id: true },
  });
  orgId = org.id;
  const imp = await dbInternal.bankStatementImport.create({
    data: { orgId, fileSha256: "9".repeat(64), format: "CAMT053", schemaVersion: "x", entryCount: 1, importedCount: 1, duplicateCount: 0, skippedCount: 0, createdBy: "t" },
    select: { id: true, mode: true, debitsIncluded: true, sourceSha256: true, archiveJson: true },
  });
  importId = imp.id;
  expect([imp.mode, imp.debitsIncluded, imp.sourceSha256, imp.archiveJson]).toEqual(["NORMAL", false, null, null]);
  const tx = await dbInternal.bankTransaction.create({
    data: { orgId, importId, accountIban: "DE02120300000000202051", fingerprint: "s-1", bookingDate: new Date(), amountCents: 500, currency: "EUR", direction: "CRDT" },
    select: { id: true, kind: true },
  });
  txId = tx.id;
  expect(tx.kind).toBe("REGULAR");
});

describe("Bank-und-Kasse-Schema", () => {
  it("LedgerAccount.iban: mehrere NULL erlaubt, doppelte IBAN je Firma scheitert", async () => {
    await dbInternal.ledgerAccount.create({ data: { orgId, number: 1200, name: "Bank 1", kind: "MONEY" } });
    await dbInternal.ledgerAccount.create({ data: { orgId, number: 1201, name: "Bank 2", kind: "MONEY" } });
    await dbInternal.ledgerAccount.create({ data: { orgId, number: 1202, name: "Bank 3", kind: "MONEY", iban: "DE02120300000000202051" } });
    await expect(dbInternal.ledgerAccount.create({ data: { orgId, number: 1203, name: "Bank 4", kind: "MONEY", iban: "DE02120300000000202051" } })).rejects.toThrow();
  });

  it("BankAssignment: zweites UNDO auf dieselbe Zuordnung scheitert, Journalbuchung nur einmal", async () => {
    const a = await dbInternal.bankAssignment.create({ data: assign({ journalEntryId: await entry() }) });
    expect(a.incomingPaymentId).toBeNull();
    await dbInternal.bankAssignment.create({ data: assign({ kind: "UNDO", refAssignmentId: a.id }) });
    await expect(dbInternal.bankAssignment.create({ data: assign({ kind: "UNDO", refAssignmentId: a.id }) })).rejects.toThrow();
    await expect(dbInternal.bankAssignment.create({ data: assign({ journalEntryId: a.journalEntryId }) })).rejects.toThrow();
    await expect(dbInternal.bankAssignment.create({ data: assign({ transactionId: "gibt-es-nicht" }) })).rejects.toThrow();
  });

  it("BankStatementBalance: Betrag vorzeichenbehaftet, Fremdschluessel Restrict", async () => {
    const b = await dbInternal.bankStatementBalance.create({
      data: { orgId, importId, accountIban: "DE02120300000000202051", code: "CLBD", balanceDate: new Date(), amountCents: -12345, currency: "EUR" },
    });
    expect(b.amountCents).toBe(-12345);
    await expect(dbInternal.bankStatementImport.delete({ where: { id: importId } })).rejects.toThrow();
  });

  it("BankRule / BankRuleHit: Standardwerte, Treffer je Regel+Umsatz+Ergebnis einmalig", async () => {
    const rule = await dbInternal.bankRule.create({ data: { orgId, name: "R", categoryKey: "K", createdBy: "t", updatedBy: "t" } });
    expect([rule.priority, rule.active, rule.archived, rule.autoBook, rule.autoBookMaxCents]).toEqual([100, true, false, false, null]);
    await dbInternal.bankRuleHit.create({ data: { orgId, ruleId: rule.id, transactionId: txId, outcome: "SUGGESTED" } });
    await expect(dbInternal.bankRuleHit.create({ data: { orgId, ruleId: rule.id, transactionId: txId, outcome: "SUGGESTED" } })).rejects.toThrow();
    await dbInternal.bankRuleHit.create({ data: { orgId, ruleId: rule.id, transactionId: txId, outcome: "AUTO_SKIPPED" } });
    await expect(dbInternal.bankRule.delete({ where: { id: rule.id } })).rejects.toThrow();
  });

  it("CashBook / CashEntry: gleiche seq scheitert, Geldkonto nur einem Kassenbuch, Gegenbuchung nur einmal", async () => {
    const acc = await dbInternal.ledgerAccount.create({ data: { orgId, number: 1000, name: "Kasse", kind: "MONEY" } });
    const book = await dbInternal.cashBook.create({ data: { orgId, name: "Kasse", ledgerAccountId: acc.id, createdBy: "t" } });
    expect([book.currency, book.archived]).toEqual(["EUR", false]);
    await expect(dbInternal.cashBook.create({ data: { orgId, name: "Zweite", ledgerAccountId: acc.id, createdBy: "t" } })).rejects.toThrow();
    const data = (journalEntryId: string, n: number, extra: Record<string, unknown> = {}) => ({
      orgId,
      cashBookId: book.id,
      seq: n,
      entryDate: new Date(),
      direction: "IN",
      amountCents: 10,
      kind: "CATEGORY",
      text: "t",
      journalEntryId,
      createdBy: "t",
      ...extra,
    });
    const first = await dbInternal.cashEntry.create({ data: data(await entry(), 1) });
    await expect(dbInternal.cashEntry.create({ data: data(await entry(), 1) })).rejects.toThrow();
    await dbInternal.cashEntry.create({ data: data(await entry(), 2, { kind: "REVERSAL", reversesCashEntryId: first.id }) });
    await expect(dbInternal.cashEntry.create({ data: data(await entry(), 3, { kind: "REVERSAL", reversesCashEntryId: first.id }) })).rejects.toThrow();
    const count = await dbInternal.cashCount.create({
      data: { orgId, cashBookId: book.id, countDate: new Date(), countedCents: 10, bookBalanceCents: 10, differenceCents: 0, differenceEntryId: first.id, createdBy: "t" },
    });
    expect(count.note).toBeNull();
    await expect(
      dbInternal.cashCount.create({ data: { orgId, cashBookId: book.id, countDate: new Date(), countedCents: 0, bookBalanceCents: 0, differenceCents: 0, differenceEntryId: first.id, createdBy: "t" } }),
    ).rejects.toThrow();
  });
});
