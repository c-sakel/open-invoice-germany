/**
 * Bank 2.0 / Kasse — Guard: Nachweise append-only, nested writes in jeder Tiefe gesperrt, Regel-Autobuchung,
 * Geldkonto des Kassenbuchs und Konto-IBAN nur ueber Dienste (dbInternal). Testjahr 2454.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { dbInternal, prisma } from "@/lib/db";

const YEAR = 2454;
let orgId = "";
let importId = "";
let txId = "";
let tx2Id = "";
let entryId = "";
let invoiceId = "";
let accountId = "";
let ruleId = "";
let cashBookId = "";
let assignmentId = "";
let seq = 0;

async function newEntry(): Promise<string> {
  seq += 1;
  const e = await dbInternal.journalEntry.create({
    data: {
      orgId,
      fiscalYear: YEAR,
      seq,
      documentDate: new Date(`${YEAR}-03-01T00:00:00.000Z`),
      bookingDate: new Date(`${YEAR}-03-01T00:00:00.000Z`),
      text: "Test",
      origin: "BANK",
      originKey: `BANK:guard-${seq}`,
      contentSha256: "a".repeat(64),
      actor: "tester",
    },
    select: { id: true },
  });
  return e.id;
}

function txData(fp: string) {
  return {
    orgId,
    importId,
    accountIban: "DE02120300000000202051",
    fingerprint: fp,
    bookingDate: new Date(`${YEAR}-03-01T00:00:00.000Z`),
    amountCents: 1000,
    currency: "EUR",
    direction: "DBIT",
  };
}

function assignData(extra: Record<string, unknown> = {}) {
  return { orgId, transactionId: txId, kind: "ASSIGN", target: "CATEGORY", amountCents: 100, categoryKey: "BUEROBEDARF", createdBy: "t", ...extra };
}

beforeAll(async () => {
  const org = await dbInternal.organization.create({
    data: { legalName: "Bank-Guard GmbH", addressLine1: "Weg 1", postalCode: "12345", city: "Teststadt" },
    select: { id: true },
  });
  orgId = org.id;
  const imp = await dbInternal.bankStatementImport.create({
    data: { orgId, fileSha256: "f".repeat(64), format: "CAMT053", schemaVersion: "camt.053.001.08", entryCount: 0, importedCount: 0, duplicateCount: 0, skippedCount: 0, createdBy: "t" },
    select: { id: true },
  });
  importId = imp.id;
  txId = (await dbInternal.bankTransaction.create({ data: txData("fp-1"), select: { id: true } })).id;
  tx2Id = (await dbInternal.bankTransaction.create({ data: txData("fp-2"), select: { id: true } })).id;
  entryId = await newEntry();
  invoiceId = (
    await dbInternal.incomingInvoice.create({
      data: { orgId, receivedAt: new Date(), channel: "UPLOAD", originalFileName: "g.pdf", originalMime: "application/pdf", originalSize: 1, originalSha256: "7".repeat(64), originalPath: "incoming/g.pdf", kind: "OTHER", createdBy: "t" },
      select: { id: true },
    })
  ).id;
  accountId = (await dbInternal.ledgerAccount.create({ data: { orgId, number: 1000, name: "Kasse", kind: "MONEY" }, select: { id: true } })).id;
  ruleId = (await dbInternal.bankRule.create({ data: { orgId, name: "R", categoryKey: "BUEROBEDARF", textContains: "abc", createdBy: "t", updatedBy: "t" }, select: { id: true } })).id;
  cashBookId = (await dbInternal.cashBook.create({ data: { orgId, name: "Hauptkasse", ledgerAccountId: accountId, createdBy: "t" }, select: { id: true } })).id;
  assignmentId = (await dbInternal.bankAssignment.create({ data: assignData(), select: { id: true } })).id;
});

describe("Nachweise: alle Schreibzugriffe auf dem geschuetzten Client gesperrt", () => {
  const re = /Bank- und Kassendaten/;

  it("bankAssignment create/createMany/update/updateMany/upsert/delete/deleteMany", async () => {
    await expect(prisma.bankAssignment.create({ data: assignData() })).rejects.toThrow(re);
    await expect(prisma.bankAssignment.createMany({ data: [assignData()] })).rejects.toThrow(re);
    await expect(prisma.bankAssignment.update({ where: { id: assignmentId }, data: { text: "x" } })).rejects.toThrow(re);
    await expect(prisma.bankAssignment.updateMany({ where: { orgId }, data: { text: "x" } })).rejects.toThrow(re);
    await expect(prisma.bankAssignment.upsert({ where: { id: assignmentId }, update: {}, create: assignData() })).rejects.toThrow(re);
    await expect(prisma.bankAssignment.delete({ where: { id: assignmentId } })).rejects.toThrow(re);
    await expect(prisma.bankAssignment.deleteMany({ where: { orgId } })).rejects.toThrow(re);
  });

  it("cashEntry createManyAndReturn/create/update/delete", async () => {
    const je = await newEntry();
    const data = { orgId, cashBookId, seq: 1, entryDate: new Date(), direction: "IN", amountCents: 5, kind: "CATEGORY", text: "t", journalEntryId: je, createdBy: "t" };
    await expect(prisma.cashEntry.createManyAndReturn({ data: [data] })).rejects.toThrow(re);
    await expect(prisma.cashEntry.create({ data })).rejects.toThrow(re);
    await expect(prisma.cashEntry.updateManyAndReturn({ where: { orgId }, data: { text: "x" } })).rejects.toThrow(re);
    await expect(prisma.cashEntry.deleteMany({ where: { orgId } })).rejects.toThrow(re);
  });

  it("cashCount, bankRuleHit, bankStatementBalance", async () => {
    await expect(prisma.cashCount.create({ data: { orgId, cashBookId, countDate: new Date(), countedCents: 0, bookBalanceCents: 0, differenceCents: 0, createdBy: "t" } })).rejects.toThrow(re);
    await expect(prisma.bankRuleHit.create({ data: { orgId, ruleId, transactionId: txId, outcome: "SUGGESTED" } })).rejects.toThrow(re);
    await expect(prisma.bankRuleHit.deleteMany({})).rejects.toThrow(re);
    await expect(
      prisma.bankStatementBalance.create({ data: { orgId, importId, accountIban: "DE02120300000000202051", code: "CLBD", balanceDate: new Date(), amountCents: 1, currency: "EUR" } }),
    ).rejects.toThrow(re);
    await expect(prisma.bankStatementBalance.updateMany({ data: { amountCents: 2 } })).rejects.toThrow(re);
  });

  it("dbInternal darf schreiben", async () => {
    const hit = await dbInternal.bankRuleHit.create({ data: { orgId, ruleId, transactionId: tx2Id, outcome: "SUGGESTED" }, select: { id: true } });
    expect(hit.id).toBeTruthy();
  });
});

describe("Nested writes in jeder Tiefe", () => {
  const re = /Bank- und Kassendaten|unveränderlich|Bankumsatz/;

  it("bankTransaction.update nested assignments.create", async () => {
    await expect(prisma.bankTransaction.update({ where: { id: txId }, data: { assignments: { create: assignData({ transactionId: undefined }) } } as never })).rejects.toThrow();
  });

  it("bankTransaction.create / bankStatementImport.create mit tief verschachtelten Nachweisen", async () => {
    await expect(
      prisma.bankTransaction.create({ data: { ...txData("fp-n1"), assignments: { create: [{ orgId, kind: "ASSIGN", target: "CATEGORY", amountCents: 1, createdBy: "t" }] } } as never }),
    ).rejects.toThrow(re);
    await expect(
      prisma.bankStatementImport.create({
        data: {
          orgId,
          fileSha256: "e".repeat(64),
          format: "CAMT053",
          schemaVersion: "x",
          entryCount: 0,
          importedCount: 0,
          duplicateCount: 0,
          skippedCount: 0,
          createdBy: "t",
          balances: { create: [{ orgId, accountIban: "DE02120300000000202051", code: "CLBD", balanceDate: new Date(), amountCents: 1, currency: "EUR" }] },
        } as never,
      }),
    ).rejects.toThrow(re);
    await expect(
      prisma.bankStatementImport.create({
        data: {
          orgId,
          fileSha256: "d".repeat(64),
          format: "CAMT053",
          schemaVersion: "x",
          entryCount: 0,
          importedCount: 0,
          duplicateCount: 0,
          skippedCount: 0,
          createdBy: "t",
          transactions: { create: [{ ...txData("fp-n2"), orgId: undefined, importId: undefined, assignments: { create: [] } }] },
        } as never,
      }),
    ).rejects.toThrow(re);
  });

  it("incomingInvoice (bankAssignments), journalEntry, ledgerAccount (cashBook), cashBook (entries), bankRule (hits), organization", async () => {
    await expect(prisma.incomingInvoice.update({ where: { id: invoiceId }, data: { bankAssignments: { create: [] } } as never })).rejects.toThrow();
    await expect(prisma.journalEntry.update({ where: { id: entryId }, data: { bankAssignment: { create: {} } } as never })).rejects.toThrow();
    await expect(prisma.ledgerAccount.update({ where: { id: accountId }, data: { cashBook: { update: { archived: true } } } as never })).rejects.toThrow(re);
    await expect(prisma.cashBook.update({ where: { id: cashBookId }, data: { entries: { create: [] } } as never })).rejects.toThrow(re);
    await expect(prisma.bankRule.update({ where: { id: ruleId }, data: { hits: { create: [] } } as never })).rejects.toThrow(re);
    await expect(prisma.organization.update({ where: { id: orgId }, data: { bankAssignments: { create: [] } } as never })).rejects.toThrow(re);
    await expect(prisma.organization.update({ where: { id: orgId }, data: { bankRules: { create: { name: "x", categoryKey: "k", autoBook: true, createdBy: "t", updatedBy: "t" } } } as never })).rejects.toThrow(re);
    await expect(prisma.organization.update({ where: { id: orgId }, data: { cashBooks: { delete: { id: cashBookId } } } as never })).rejects.toThrow(re);
    await expect(
      prisma.organization.update({ where: { id: orgId }, data: { bankTransactions: { update: { where: { id: txId }, data: { assignments: { create: [] } } } } } as never }),
    ).rejects.toThrow(re);
  });
});

describe("Regel, Kassenbuch, Konto-IBAN", () => {
  it("bankRule: Name erlaubt, Autobuchungsfelder/upsert/delete gesperrt", async () => {
    await prisma.bankRule.update({ where: { id: ruleId }, data: { name: "Neu", updatedBy: "t" } });
    await prisma.bankRule.updateMany({ where: { id: ruleId }, data: { archived: true } });
    await prisma.bankRule.update({ where: { id: ruleId }, data: { archived: false } });
    await expect(prisma.bankRule.update({ where: { id: ruleId }, data: { autoBook: true } })).rejects.toThrow(/Regel-Dienst/);
    await expect(prisma.bankRule.updateMany({ data: { autoBookMaxCents: 100 } })).rejects.toThrow(/Regel-Dienst/);
    await expect(prisma.bankRule.update({ where: { id: ruleId }, data: { autoBookEnabledAt: new Date() } })).rejects.toThrow(/Regel-Dienst/);
    await expect(prisma.bankRule.create({ data: { orgId, name: "A", categoryKey: "k", autoBook: true, createdBy: "t", updatedBy: "t" } })).rejects.toThrow(/Regel-Dienst/);
    await expect(prisma.bankRule.upsert({ where: { id: ruleId }, update: {}, create: { orgId, name: "A", categoryKey: "k", createdBy: "t", updatedBy: "t" } })).rejects.toThrow();
    await expect(prisma.bankRule.delete({ where: { id: ruleId } })).rejects.toThrow();
    await expect(prisma.bankRule.deleteMany({ where: { orgId } })).rejects.toThrow();
    // dbInternal darf die Autobuchung setzen (Regel-Dienst)
    await dbInternal.bankRule.update({ where: { id: ruleId }, data: { autoBook: true, autoBookMaxCents: 100, autoBookEnabledAt: new Date() } });
  });

  it("cashBook: Name erlaubt, delete und ledgerAccountId gesperrt", async () => {
    await prisma.cashBook.update({ where: { id: cashBookId }, data: { archived: true } });
    await prisma.cashBook.update({ where: { id: cashBookId }, data: { archived: false } });
    await expect(prisma.cashBook.delete({ where: { id: cashBookId } })).rejects.toThrow(/Bank- und Kassendaten/);
    await expect(prisma.cashBook.deleteMany({ where: { orgId } })).rejects.toThrow(/Bank- und Kassendaten/);
    const other = await dbInternal.ledgerAccount.create({ data: { orgId, number: 1001, name: "Kasse 2", kind: "MONEY" }, select: { id: true } });
    await expect(prisma.cashBook.update({ where: { id: cashBookId }, data: { ledgerAccountId: other.id } })).rejects.toThrow(/Geldkonto/);
    await expect(prisma.cashBook.updateMany({ where: { id: cashBookId }, data: { ledgerAccountId: other.id } })).rejects.toThrow(/Geldkonto/);
    await expect(prisma.cashBook.update({ where: { id: cashBookId }, data: { ledgerAccount: { connect: { id: other.id } } } })).rejects.toThrow(/Geldkonto/);
  });

  it("ledgerAccount.iban auf dem geschuetzten Client gesperrt, Name erlaubt, dbInternal darf", async () => {
    const re = /IBAN nur über den Bank-Dienst/;
    await expect(prisma.ledgerAccount.update({ where: { id: accountId }, data: { iban: "DE02120300000000202051" } })).rejects.toThrow(re);
    await expect(prisma.ledgerAccount.updateMany({ where: { id: accountId }, data: { iban: "DE02120300000000202051" } })).rejects.toThrow(re);
    await expect(prisma.ledgerAccount.create({ data: { orgId, number: 1002, name: "x", kind: "MONEY", iban: "DE02120300000000202051" } })).rejects.toThrow(re);
    await expect(prisma.ledgerAccount.createMany({ data: [{ orgId, number: 1003, name: "x", kind: "MONEY", iban: "DE02120300000000202051" }] })).rejects.toThrow(re);
    await expect(prisma.bankRule.createMany({ data: [{ orgId, name: "M", categoryKey: "k", autoBook: true, createdBy: "t", updatedBy: "t" }] })).rejects.toThrow(/Regel-Dienst/);
    await prisma.ledgerAccount.update({ where: { id: accountId }, data: { name: "Hauptkasse" } });
    await dbInternal.ledgerAccount.update({ where: { id: accountId }, data: { iban: "DE02120300000000202051" } });
  });

  it("bankTransaction.kind nicht aenderbar, bankStatementImport unveraendert", async () => {
    await expect(prisma.bankTransaction.update({ where: { id: txId }, data: { kind: "OWN_RETURN" } })).rejects.toThrow(/kind/);
    await expect(prisma.bankStatementImport.update({ where: { id: importId }, data: { mode: "SUPPLEMENT" } })).rejects.toThrow();
    await expect(prisma.bankStatementImport.updateMany({ data: { debitsIncluded: true } })).rejects.toThrow();
  });
});
