/**
 * Autobuchung je Regel (D10): Standard AUS, nur ohne Belegpflicht, bis zur Grenze, nach Aktivierung, nie bei konkurrierendem
 * Rechnungs- oder Belegvorschlag, nie in geschlossenen Monaten; gebucht über die Bankzuordnung (Akteur `rule:<id>`), Treffer
 * mit Zuordnung, jede Entscheidung genau einmal. Testjahr 2464.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { dbInternal } from "@/lib/db";
import { assignBankTransaction, undoBankAssignment } from "@/domain/accounting/bank/assign";
import { archiveBankRule, createBankRule, setRuleAutoBook } from "@/domain/accounting/bank/rules";
import { runAccountingSteps } from "@/domain/scheduler/jobs";
import { ruleSuggestions, runAutoBook, runAutoBookJob } from "@/domain/accounting/bank/rule-run";
import { saveIncomingAllocation } from "@/domain/accounting/incoming/allocation";
import { bookIncomingInvoice } from "@/domain/accounting/incoming/book";
import { verifyOrgChain } from "@/domain/audit/verify-chain";
import { mkIncoming } from "../helpers/accounting-incoming";
import { mkPostingInvoice } from "../helpers/posting-fixtures";
import { assignmentsOf, closeMonth, linesOf, mkAccountingTx, mkBankAccountingOrg, txState, type BankAccountingOrg } from "../helpers/bank-accounting";

/** Eingriff zwischen Laden der Regeln und Buchen (vor den Belegvorschlägen des Laufs). */
const hooks = vi.hoisted(() => ({ beforeDebit: null as null | (() => Promise<void>) }));
vi.mock("@/domain/accounting/bank/suggest-debit", async (importOriginal) => {
  const mod = await importOriginal<typeof import("@/domain/accounting/bank/suggest-debit")>();
  return {
    ...mod,
    suggestDebitMatches: async (orgId: string, ids: readonly string[]) => {
      if (hooks.beforeDebit) await hooks.beforeDebit();
      return mod.suggestDebitMatches(orgId, ids);
    },
  };
});

const NOW = new Date("2464-06-01T08:00:00.000Z");
/** Aktivierung vor dem (echten) Importzeitpunkt der Testumsätze. */
const ENABLED_EARLY = new Date("2000-01-01T00:00:00.000Z");
const opts = { now: NOW };
const previousSecret = process.env.AUTH_SECRET;

const hitsOf = (transactionId: string) =>
  dbInternal.bankRuleHit.findMany({ where: { transactionId }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], select: { ruleId: true, outcome: true, reasonCode: true, assignmentId: true } });

/** Firma mit Bankgebühren ohne Belegpflicht (der Kontoauszug ist der Beleg) und aktiver Autoregel „Kontoführung“ bis 10 EUR. */
async function setup(name: string, opt: { autoBook?: boolean; enabledAt?: Date; maxCents?: number } = {}): Promise<{ o: BankAccountingOrg; ruleId: string }> {
  const o = await mkBankAccountingOrg({ year: 2464, name: `${name} ${randomUUID().slice(0, 4)}` });
  await dbInternal.bookingCategory.updateMany({ where: { orgId: o.orgId, key: { in: ["BANKGEBUEHREN", "ZINSERTRAG"] } }, data: { receiptRequired: false } });
  const rule = await createBankRule(o.orgId, { name: "Kontoführung", direction: "DBIT", textContains: "Kontoführung", categoryKey: "BANKGEBUEHREN" }, "tester", opts);
  if (opt.autoBook !== false) {
    await setRuleAutoBook(o.orgId, rule.id, { enabled: true, maxCents: opt.maxCents ?? 1000, confirm: true }, "tester", { now: opt.enabledAt ?? ENABLED_EARLY });
  }
  return { o, ruleId: rule.id };
}

const fee = (o: BankAccountingOrg, amountCents = 490, day = "2464-03-10") =>
  mkAccountingTx(o, { amountCents, day, direction: "DBIT", remittance: "Entgelt Kontoführung 03/2464", counterpartyIban: "GB82WEST12345698765432" });

beforeAll(() => {
  process.env.AUTH_SECRET = previousSecret ?? "test-auth-secret-mindestens-16-zeichen";
});

afterAll(() => {
  if (previousSecret === undefined) delete process.env.AUTH_SECRET;
  else process.env.AUTH_SECRET = previousSecret;
});

describe("Standard AUS", () => {
  it("Regel ohne Autobuchung: nur Vorschlag (SUGGESTED), kein Lauf-Treffer, nichts gebucht", async () => {
    const { o, ruleId } = await setup("Autobuchung aus", { autoBook: false });
    const txId = await fee(o);
    expect((await ruleSuggestions(o.orgId, [txId])).get(txId)).toMatchObject({ ruleId, categoryKey: "BANKGEBUEHREN", autoBook: false });
    expect(await runAutoBook(o.orgId, { now: NOW })).toEqual({ booked: 0, declined: 0, stale: 0, errors: 0 });
    expect(await hitsOf(txId)).toEqual([{ ruleId, outcome: "SUGGESTED", reasonCode: null, assignmentId: null }]);
    expect(await txState(txId)).toEqual({ status: "OPEN", allocatedCents: 0 });
    expect(await assignmentsOf(txId)).toEqual([]);
  }, 60_000);

  it("Buchhaltung aus: nichts (keine Buchung, kein Treffer)", async () => {
    const { o } = await setup("Autobuchung Buchhaltung aus");
    const txId = await fee(o);
    await dbInternal.accountingSettings.update({ where: { orgId: o.orgId }, data: { enabled: false } });
    expect(await runAutoBook(o.orgId, { now: NOW })).toEqual({ booked: 0, declined: 0, stale: 0, errors: 0 });
    expect(await hitsOf(txId)).toEqual([]);
    expect(await txState(txId)).toEqual({ status: "OPEN", allocatedCents: 0 });
  }, 60_000);
});

describe("Autobuchung", () => {
  it("Gebühr 4,90 EUR gebucht über die Bankzuordnung: Akteur rule:<id>, Treffer mit Zuordnung; zweiter Lauf ohne Doppel", async () => {
    const { o, ruleId } = await setup("Autobuchung Gebühr");
    const txId = await fee(o);
    const other = await mkAccountingTx(o, { amountCents: 490, day: "2464-03-10", direction: "DBIT", remittance: "Lastschrift Muster" });
    expect(await runAutoBook(o.orgId, { now: NOW })).toEqual({ booked: 1, declined: 0, stale: 0, errors: 0 });
    expect(await txState(txId)).toEqual({ status: "MATCHED", allocatedCents: 490 });
    const rows = await dbInternal.bankAssignment.findMany({ where: { transactionId: txId }, select: { id: true, kind: true, target: true, categoryKey: true, ruleId: true, createdBy: true, journalEntryId: true, amountCents: true } });
    expect(rows).toEqual([expect.objectContaining({ kind: "ASSIGN", target: "CATEGORY", categoryKey: "BANKGEBUEHREN", ruleId, createdBy: `rule:${ruleId}`, amountCents: 490 })]);
    const a = rows[0]!;
    expect(await linesOf(a.journalEntryId!)).toEqual([
      [4970, "D", 490],
      [o.bank, "C", 490],
    ]);
    const entry = await dbInternal.journalEntry.findUniqueOrThrow({ where: { id: a.journalEntryId! }, select: { origin: true, originId: true, actor: true } });
    expect(entry).toEqual({ origin: "BANK", originId: a.id, actor: `rule:${ruleId}` });
    expect(await hitsOf(txId)).toEqual([{ ruleId, outcome: "AUTO_BOOKED", reasonCode: null, assignmentId: a.id }]);
    const log = await dbInternal.changeLog.findFirstOrThrow({ where: { orgId: o.orgId, entity: "BANK_TRANSACTION", entityId: txId, action: "ASSIGN" }, select: { actor: true, diffJson: true } });
    expect(log.actor).toBe(`rule:${ruleId}`);
    expect(JSON.parse(log.diffJson)).toMatchObject({ channel: "scheduler" });
    // Nicht passender Umsatz: unberührt, kein Treffer.
    expect(await txState(other)).toEqual({ status: "OPEN", allocatedCents: 0 });
    expect(await hitsOf(other)).toEqual([]);

    expect(await runAutoBook(o.orgId, { now: NOW })).toEqual({ booked: 0, declined: 0, stale: 0, errors: 0 });
    expect(await dbInternal.bankAssignment.count({ where: { transactionId: txId } })).toBe(1);
    expect(await hitsOf(txId)).toHaveLength(1);
    expect((await verifyOrgChain(o.orgId, "UI")).valid).toBe(true);
  }, 60_000);

  it("zurückgenommene Autobuchung wird nie erneut automatisch gebucht", async () => {
    const { o } = await setup("Autobuchung Rücknahme");
    const txId = await fee(o);
    await runAutoBook(o.orgId, { now: NOW });
    const a = (await assignmentsOf(txId))[0]!;
    await undoBankAssignment(o.orgId, txId, { assignmentId: a.id, reason: "Falsche Kategorie gewählt", idempotencyKey: `undo-${randomUUID()}` }, "tester", { now: NOW });
    expect(await txState(txId)).toEqual({ status: "OPEN", allocatedCents: 0 });
    expect(await runAutoBook(o.orgId, { now: NOW })).toEqual({ booked: 0, declined: 0, stale: 0, errors: 0 });
    expect(await txState(txId)).toEqual({ status: "OPEN", allocatedCents: 0 });
    expect((await assignmentsOf(txId)).map((r) => r.kind)).toEqual(["ASSIGN", "UNDO"]);
  }, 60_000);

  it("Grund je Fall genau einmal: über Grenze, vor Aktivierung, geschlossener Monat", async () => {
    const { o, ruleId } = await setup("Autobuchung Gründe");
    const over = await fee(o, 1001);
    const atLimit = await fee(o, 1000, "2464-04-02");
    await closeMonth(o.orgId, 2464, 2);
    const closed = await fee(o, 300, "2464-02-10");
    expect(await runAutoBook(o.orgId, { now: NOW })).toEqual({ booked: 1, declined: 2, stale: 0, errors: 0 });
    expect(await hitsOf(over)).toEqual([{ ruleId, outcome: "AUTO_SKIPPED", reasonCode: "OVER_LIMIT", assignmentId: null }]);
    expect(await hitsOf(closed)).toEqual([{ ruleId, outcome: "AUTO_SKIPPED", reasonCode: "PERIOD_CLOSED", assignmentId: null }]);
    expect(await txState(atLimit)).toEqual({ status: "MATCHED", allocatedCents: 1000 });
    expect(await txState(over)).toEqual({ status: "OPEN", allocatedCents: 0 });
    // Zweiter Lauf: keine weiteren Treffer.
    expect(await runAutoBook(o.orgId, { now: NOW })).toEqual({ booked: 0, declined: 0, stale: 0, errors: 0 });
    expect(await hitsOf(over)).toHaveLength(1);
    expect(await hitsOf(closed)).toHaveLength(1);

    const late = await setup("Autobuchung spät", { enabledAt: NOW });
    const before = await fee(late.o);
    expect(await runAutoBook(late.o.orgId, { now: NOW })).toMatchObject({ booked: 0, declined: 1 });
    expect(await hitsOf(before)).toEqual([{ ruleId: late.ruleId, outcome: "AUTO_SKIPPED", reasonCode: "BEFORE_ACTIVATION", assignmentId: null }]);
  }, 120_000);

  it("zwei passende Autoregeln: keine Buchung, Grund an beiden Regeln", async () => {
    const { o, ruleId } = await setup("Autobuchung zwei Regeln");
    const second = await createBankRule(o.orgId, { name: "Gebühren", direction: "DBIT", amountMaxCents: 999, categoryKey: "BANKGEBUEHREN" }, "tester", opts);
    await setRuleAutoBook(o.orgId, second.id, { enabled: true, maxCents: 999, confirm: true }, "tester", { now: ENABLED_EARLY });
    const txId = await fee(o);
    expect(await runAutoBook(o.orgId, { now: NOW })).toMatchObject({ booked: 0, declined: 1 });
    const hits = await hitsOf(txId);
    expect(hits.map((h) => [h.ruleId, h.reasonCode]).sort()).toEqual([[ruleId, "MULTIPLE_AUTO_RULES"], [second.id, "MULTIPLE_AUTO_RULES"]].sort());
    expect(await txState(txId)).toEqual({ status: "OPEN", allocatedCents: 0 });
  }, 60_000);

  it("Belegpflicht nachträglich an der Kategorie: RECEIPT_REQUIRED, nichts gebucht", async () => {
    const { o, ruleId } = await setup("Autobuchung Belegpflicht");
    await dbInternal.bookingCategory.updateMany({ where: { orgId: o.orgId, key: "BANKGEBUEHREN" }, data: { receiptRequired: true } });
    const txId = await fee(o);
    await runAutoBook(o.orgId, { now: NOW });
    expect(await hitsOf(txId)).toEqual([{ ruleId, outcome: "AUTO_SKIPPED", reasonCode: "RECEIPT_REQUIRED", assignmentId: null }]);
    expect(await txState(txId)).toEqual({ status: "OPEN", allocatedCents: 0 });
  }, 60_000);

  it("konkurrierender Rechnungsvorschlag (Ausgangsrechnung, gleicher Betrag): SUGGESTION_EXISTS", async () => {
    const { o } = await setup("Autobuchung Rechnung", { autoBook: false });
    const zins = await createBankRule(o.orgId, { name: "Zinsen", direction: "CRDT", textContains: "Zinsen", categoryKey: "ZINSERTRAG" }, "tester", opts);
    await setRuleAutoBook(o.orgId, zins.id, { enabled: true, maxCents: 50_000, confirm: true }, "tester", { now: ENABLED_EARLY });
    const inv = await mkPostingInvoice(o, new Date("2464-03-01T10:00:00.000Z"));
    const txId = await mkAccountingTx(o, { amountCents: inv.grossCents, day: "2464-03-15", direction: "CRDT", remittance: "Zinsen und Sonstiges" });
    expect(await runAutoBook(o.orgId, { now: NOW })).toMatchObject({ booked: 0, declined: 1 });
    expect(await hitsOf(txId)).toEqual([{ ruleId: zins.id, outcome: "AUTO_SKIPPED", reasonCode: "SUGGESTION_EXISTS", assignmentId: null }]);
    // Ohne konkurrierende Rechnung wird gebucht.
    const plain = await mkAccountingTx(o, { amountCents: 1234, day: "2464-03-15", direction: "CRDT", remittance: "Zinsen 1. Quartal" });
    expect(await runAutoBook(o.orgId, { now: NOW })).toMatchObject({ booked: 1 });
    expect(await txState(plain)).toEqual({ status: "MATCHED", allocatedCents: 1234 });
  }, 120_000);

  it("konkurrierender Belegvorschlag (Eingangsbeleg, gleicher Betrag): SUGGESTION_EXISTS", async () => {
    const { o, ruleId } = await setup("Autobuchung Beleg");
    const docId = await mkIncoming(o.orgId, { issueDate: new Date("2464-03-01T10:00:00.000Z"), grossCents: 595, number: `B-${randomUUID().slice(0, 8)}`, supplierName: "Bankhaus Muster", supplierContactId: null, docType: "INVOICE" });
    await saveIncomingAllocation(o.orgId, docId, { lines: [{ categoryKey: "BUEROBEDARF", netCents: 500, taxCode: "VST19" }] }, "tester", { now: NOW });
    await bookIncomingInvoice(o.orgId, docId, { mode: "OPEN" }, "tester", { now: NOW });
    const txId = await fee(o, 595);
    await runAutoBook(o.orgId, { now: NOW });
    expect(await hitsOf(txId)).toEqual([{ ruleId, outcome: "AUTO_SKIPPED", reasonCode: "SUGGESTION_EXISTS", assignmentId: null }]);
    expect(await txState(txId)).toEqual({ status: "OPEN", allocatedCents: 0 });
  }, 60_000);

  it("Archivieren stoppt Treffer; Abschalten ebenso", async () => {
    const { o, ruleId } = await setup("Autobuchung archiviert");
    await archiveBankRule(o.orgId, ruleId, "tester", opts);
    const txId = await fee(o);
    expect(await runAutoBook(o.orgId, { now: NOW })).toEqual({ booked: 0, declined: 0, stale: 0, errors: 0 });
    expect((await ruleSuggestions(o.orgId, [txId])).size).toBe(0);
    expect(await hitsOf(txId)).toEqual([]);

    const off = await setup("Autobuchung abgeschaltet");
    await setRuleAutoBook(off.o.orgId, off.ruleId, { enabled: false, confirm: true }, "tester", opts);
    const t2 = await fee(off.o);
    expect(await runAutoBook(off.o.orgId, { now: NOW })).toEqual({ booked: 0, declined: 0, stale: 0, errors: 0 });
    expect(await txState(t2)).toEqual({ status: "OPEN", allocatedCents: 0 });
  }, 120_000);

  it("fachliche Ablehnung der Zuordnung wird Grund (einmal): Umsatz ohne Geldkonto -> MONEY_ACCOUNT_MISSING", async () => {
    const { o, ruleId } = await setup("Autobuchung ohne Geldkonto");
    const txId = await mkAccountingTx(o, { amountCents: 490, day: "2464-03-10", direction: "DBIT", accountIban: "DE02300209000106531065", remittance: "Entgelt Kontoführung" });
    expect(await runAutoBook(o.orgId, { now: NOW })).toMatchObject({ booked: 0, declined: 1, errors: 0 });
    expect(await hitsOf(txId)).toEqual([{ ruleId, outcome: "AUTO_SKIPPED", reasonCode: "MONEY_ACCOUNT_MISSING", assignmentId: null }]);
    expect(await runAutoBook(o.orgId, { now: NOW })).toMatchObject({ declined: 0 });
  }, 60_000);

  it("Regel während des Laufs archiviert: Zuordnung zurückgerollt, kein Treffer, nichts gebucht", async () => {
    const { o, ruleId } = await setup("Autobuchung veraltet");
    const txId = await fee(o);
    hooks.beforeDebit = async () => {
      await archiveBankRule(o.orgId, ruleId, "tester", opts);
    };
    try {
      expect(await runAutoBook(o.orgId, { now: NOW })).toEqual({ booked: 0, declined: 0, stale: 1, errors: 0 });
    } finally {
      hooks.beforeDebit = null;
    }
    expect(await txState(txId)).toEqual({ status: "OPEN", allocatedCents: 0 });
    expect(await assignmentsOf(txId)).toEqual([]);
    expect(await hitsOf(txId)).toEqual([]);
    expect(await dbInternal.journalEntry.count({ where: { orgId: o.orgId, origin: "BANK" } })).toBe(0);
  }, 60_000);

  it("Grenze während des Laufs gesenkt: stale, nichts gebucht; nächster Lauf OVER_LIMIT", async () => {
    const { o, ruleId } = await setup("Autobuchung Grenze gesenkt");
    const txId = await fee(o);
    hooks.beforeDebit = async () => {
      await setRuleAutoBook(o.orgId, ruleId, { enabled: true, maxCents: 100, confirm: true }, "tester", { now: ENABLED_EARLY });
    };
    try {
      expect(await runAutoBook(o.orgId, { now: NOW })).toEqual({ booked: 0, declined: 0, stale: 1, errors: 0 });
    } finally {
      hooks.beforeDebit = null;
    }
    expect(await assignmentsOf(txId)).toEqual([]);
    expect(await hitsOf(txId)).toEqual([]);
    await runAutoBook(o.orgId, { now: NOW });
    expect(await hitsOf(txId)).toEqual([{ ruleId, outcome: "AUTO_SKIPPED", reasonCode: "OVER_LIMIT", assignmentId: null }]);
  }, 60_000);

  it("Kategorie während des Laufs mit Belegpflicht versehen: frisch geprüft, stale; nächster Lauf RECEIPT_REQUIRED", async () => {
    const { o, ruleId } = await setup("Autobuchung Kategorie geändert");
    const txId = await fee(o);
    hooks.beforeDebit = async () => {
      await dbInternal.bookingCategory.updateMany({ where: { orgId: o.orgId, key: "BANKGEBUEHREN" }, data: { receiptRequired: true } });
    };
    try {
      expect(await runAutoBook(o.orgId, { now: NOW })).toEqual({ booked: 0, declined: 0, stale: 1, errors: 0 });
    } finally {
      hooks.beforeDebit = null;
    }
    expect(await assignmentsOf(txId)).toEqual([]);
    expect(await dbInternal.journalEntry.count({ where: { orgId: o.orgId, origin: "BANK" } })).toBe(0);
    await runAutoBook(o.orgId, { now: NOW });
    expect(await hitsOf(txId)).toEqual([{ ruleId, outcome: "AUTO_SKIPPED", reasonCode: "RECEIPT_REQUIRED", assignmentId: null }]);
  }, 60_000);

  it("Kategorie während des Laufs archiviert: die Zuordnung lehnt ab (CATEGORY_UNUSABLE), nichts gebucht", async () => {
    const { o, ruleId } = await setup("Autobuchung Kategorie archiviert");
    const txId = await fee(o);
    hooks.beforeDebit = async () => {
      await dbInternal.bookingCategory.updateMany({ where: { orgId: o.orgId, key: "BANKGEBUEHREN" }, data: { archived: true } });
    };
    try {
      expect(await runAutoBook(o.orgId, { now: NOW })).toEqual({ booked: 0, declined: 1, stale: 0, errors: 0 });
    } finally {
      hooks.beforeDebit = null;
    }
    expect(await txState(txId)).toEqual({ status: "OPEN", allocatedCents: 0 });
    expect(await hitsOf(txId)).toEqual([{ ruleId, outcome: "AUTO_SKIPPED", reasonCode: "CATEGORY_UNUSABLE", assignmentId: null }]);
  }, 60_000);

  it("Handzuordnung zwischen Laden und Buchen: genau eine Zuordnung, AUTO_SKIPPED BANK_CONFLICT, keine zweite Buchung", async () => {
    const { o, ruleId } = await setup("Autobuchung Hand dazwischen");
    const txId = await fee(o);
    hooks.beforeDebit = async () => {
      await assignBankTransaction(
        o.orgId,
        txId,
        { expectedAllocatedCents: 0, idempotencyKey: `k-${randomUUID()}`, assignments: [{ target: "CATEGORY", categoryKey: "BANKGEBUEHREN", amountCents: 100 }] },
        "tester",
        { now: NOW, createdBy: "user" },
      );
    };
    try {
      expect(await runAutoBook(o.orgId, { now: NOW })).toEqual({ booked: 0, declined: 1, stale: 0, errors: 0 });
    } finally {
      hooks.beforeDebit = null;
    }
    const rows = await assignmentsOf(txId);
    expect(rows).toEqual([expect.objectContaining({ kind: "ASSIGN", amountCents: 100, createdBy: "tester" })]);
    expect(await txState(txId)).toEqual({ status: "PARTIAL", allocatedCents: 100 });
    expect(await dbInternal.journalEntry.count({ where: { orgId: o.orgId, origin: "BANK" } })).toBe(1);
    expect(await hitsOf(txId)).toEqual([{ ruleId, outcome: "AUTO_SKIPPED", reasonCode: "BANK_CONFLICT", assignmentId: null }]);
  }, 60_000);

  it("Autoregel ohne Richtung mit unpassender Kategorie zählt nicht mit: die passende Regel bucht", async () => {
    const { o, ruleId } = await setup("Autobuchung Richtung");
    const income = await createBankRule(o.orgId, { name: "Zinsen breit", textContains: "Kontoführung", categoryKey: "ZINSERTRAG" }, "tester", opts);
    await setRuleAutoBook(o.orgId, income.id, { enabled: true, maxCents: 1000, confirm: true }, "tester", { now: ENABLED_EARLY });
    const txId = await fee(o);
    expect(await runAutoBook(o.orgId, { now: NOW })).toMatchObject({ booked: 1, declined: 0 });
    expect(await hitsOf(txId)).toEqual([expect.objectContaining({ ruleId, outcome: "AUTO_BOOKED" })]);
  }, 60_000);

  it("Prüfschritt in der Zuordnungs-Transaktion wirft: Buchung, Zuordnung und Umsatz bleiben unverändert", async () => {
    const { o } = await setup("Autobuchung Rollback", { autoBook: false });
    const txId = await fee(o);
    await expect(
      assignBankTransaction(
        o.orgId,
        txId,
        { expectedAllocatedCents: 0, idempotencyKey: `k-${randomUUID()}`, assignments: [{ target: "CATEGORY", categoryKey: "BANKGEBUEHREN", amountCents: 490 }] },
        "tester",
        {
          now: NOW,
          createdBy: "scheduler",
          afterAssignWithinTx: async () => {
            throw new Error("Abbruch im Prüfschritt");
          },
        },
      ),
    ).rejects.toThrow("Abbruch im Prüfschritt");
    expect(await txState(txId)).toEqual({ status: "OPEN", allocatedCents: 0 });
    expect(await assignmentsOf(txId)).toEqual([]);
    expect(await dbInternal.journalEntry.count({ where: { orgId: o.orgId, origin: "BANK" } })).toBe(0);
  }, 60_000);

  it("Grenze je Lauf (limit) und Job über alle Firmen", async () => {
    const { o } = await setup("Autobuchung Limit");
    const ids = [await fee(o, 100), await fee(o, 200), await fee(o, 300)];
    expect(await runAutoBook(o.orgId, { now: NOW, limit: 2 })).toMatchObject({ booked: 2 });
    const job = await runAutoBookJob(NOW);
    expect(job.booked).toBeGreaterThanOrEqual(1);
    expect(job.orgs).toBeGreaterThanOrEqual(1);
    for (const id of ids) expect((await txState(id)).status).toBe("MATCHED");
  }, 60_000);
});

describe("Job accounting", () => {
  it("Buchungslauf und Autobuchung voneinander isoliert, beide im Protokoll", async () => {
    let autoCalls = 0;
    const failingPosting = async () => {
      throw new Error("Buchungslauf kaputt");
    };
    const auto = async () => {
      autoCalls += 1;
      return { booked: 2 };
    };
    await expect(runAccountingSteps(NOW, failingPosting, auto)).rejects.toThrow(/Buchungslauf FEHLER Error: Buchungslauf kaputt; Autobuchung OK \{"booked":2\}/);
    expect(autoCalls).toBe(1);
    const failingAuto = async () => {
      throw new Error("Autobuchung kaputt");
    };
    await expect(runAccountingSteps(NOW, async () => ({ posted: 3 }), failingAuto)).rejects.toThrow(/Buchungslauf OK \{"posted":3\}; Autobuchung FEHLER Error: Autobuchung kaputt/);
    expect(await runAccountingSteps(NOW, async () => ({ posted: 1 }), async () => ({ booked: 0 }), async () => ({ closed: 0 }))).toEqual({ posted: 1, autoBook: { booked: 0 }, autoClose: { closed: 0 } });
  });
});
