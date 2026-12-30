/**
 * „Beleg fehlt“: Liste (Belegpflicht ohne Beleg), Vorschläge, Verknüpfen an Bankzuordnung und Kasseneintrag, Rücknahme löst den
 * Beleg, Eigenbeleg als archiviertes PDF (OWN_RECEIPT, Kanal FORM), Benachrichtigung einmal je Tag. Testjahr 2466.
 */
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import { promises as fsp } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { dbInternal } from "@/lib/db";
import { resetRateLimits } from "@/lib/rate-limit";
import { archiveRoot } from "@/lib/archive/storage";
import { AccountingError } from "@/domain/accounting/errors";
import { NotFoundError } from "@/domain/errors";
import { assignBankTransaction, undoBankAssignment } from "@/domain/accounting/bank/assign";
import { countMissingReceipts, createOwnReceipt, linkReceipt, listMissingReceipts, RECEIPT_INPUT_TAX_HINT, RECEIPT_MISMATCH_HINT } from "@/domain/accounting/bank/receipts";
import { saveIncomingAllocation } from "@/domain/accounting/incoming/allocation";
import { createCashBook } from "@/domain/accounting/cash/book";
import { addCashEntry, reverseCashEntry } from "@/domain/accounting/cash/entry";
import { runNotificationsJob } from "@/domain/notifications/job";
import { verifyOrgChain } from "@/domain/audit/verify-chain";
import { mkIncoming } from "../helpers/accounting-incoming";
import { TEST_IBANS, mkAccountingTx, mkBankAccountingOrg, type BankAccountingOrg } from "../helpers/bank-accounting";

const NOW = new Date("2466-06-01T08:00:00.000Z");
const opts = { now: NOW, createdBy: "user" as const };
const key = () => `k-${randomUUID()}`;
const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");

let o: BankAccountingOrg;
let other: BankAccountingOrg;
let off: BankAccountingOrg;
let cashBook: string;
let tmp = "";
const previous = { dir: process.env.ARCHIVE_DIR, validation: process.env.INCOMING_VALIDATION, secret: process.env.AUTH_SECRET };

const code = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
  } catch (e) {
    if (e instanceof AccountingError) return e.code;
    if (e instanceof NotFoundError) return "NOT_FOUND";
    throw e;
  }
  return "OK";
};

/** Bankumsatz am Tag und Zuordnung auf eine Kategorie; liefert die Zuordnungs-Id. */
async function assigned(
  org: BankAccountingOrg,
  categoryKey: string,
  amountCents: number,
  day: string,
  direction: "DBIT" | "CRDT" = "DBIT",
  extra: { counterpartyIban?: string; remittance?: string; taxCode?: string } = {},
): Promise<{ txId: string; assignmentId: string; journalEntryId: string }> {
  const { taxCode, ...txExtra } = extra;
  const txId = await mkAccountingTx(org, { amountCents, day, direction, ...txExtra });
  const r = await assignBankTransaction(
    org.orgId,
    txId,
    { expectedAllocatedCents: 0, idempotencyKey: key(), assignments: [{ target: "CATEGORY", categoryKey, amountCents, ...(taxCode === undefined ? {} : { taxCode }) }] },
    "tester",
    opts,
  );
  const a = r.assignments[0]!;
  return { txId, assignmentId: a.id, journalEntryId: a.journalEntryId ?? "" };
}

const receipt = (org: BankAccountingOrg, gross: number, issue: string, extra: Partial<Parameters<typeof mkIncoming>[1]> = {}) => mkIncoming(org.orgId, { issueDate: new Date(`${issue}T10:00:00.000Z`), grossCents: gross, ...extra });

const list = (org = o, raw: { cursor?: string; limit?: number } = {}) => listMissingReceipts(org.orgId, raw, { now: NOW });
const idsOf = async (org = o): Promise<string[]> => (await list(org, { limit: 100 })).rows.map((r) => r.id);

beforeAll(async () => {
  tmp = await fsp.mkdtemp(path.join(os.tmpdir(), "bank-missing-receipts-"));
  process.env.ARCHIVE_DIR = tmp;
  process.env.INCOMING_VALIDATION = "off";
  process.env.AUTH_SECRET = process.env.AUTH_SECRET ?? "test-secret-fuer-fehlende-belege-0123456";
  o = await mkBankAccountingOrg({ year: 2466, name: "Belegfehlt Haupt" });
  other = await mkBankAccountingOrg({ year: 2466, name: "Belegfehlt Fremd" });
  off = await mkBankAccountingOrg({ year: 2466, enabled: false, name: "Belegfehlt Aus" });
  cashBook = (await createCashBook(o.orgId, { name: "Kasse Beleg" }, "tester", { now: NOW })).id;
  // Einlage, damit Barausgaben den Bestand nicht unterschreiten.
  await addCashEntry(o.orgId, { cashBookId: cashBook, date: "2466-01-10", direction: "IN", amountCents: 1_000_000, categoryKey: "PRIVATEINLAGE", text: "Einlage", idempotencyKey: key() }, "tester", { now: NOW });
}, 120_000);

afterAll(async () => {
  if (previous.dir === undefined) delete process.env.ARCHIVE_DIR;
  else process.env.ARCHIVE_DIR = previous.dir;
  if (previous.validation === undefined) delete process.env.INCOMING_VALIDATION;
  else process.env.INCOMING_VALIDATION = previous.validation;
  if (previous.secret === undefined) delete process.env.AUTH_SECRET;
  else process.env.AUTH_SECRET = previous.secret;
  await fsp.rm(tmp, { recursive: true, force: true });
});

beforeEach(() => resetRateLimits());

describe("Liste fehlender Belege", () => {
  it("zeigt Belegpflicht ohne Beleg, nicht Kategorien ohne Pflicht oder Firmenfremdes", async () => {
    const need = await assigned(o, "BUEROBEDARF", 5950, "2466-05-20");
    const noNeed = await assigned(o, "PRIVATENTNAHME", 1000, "2466-05-21");
    const interest = await assigned(o, "ZINSERTRAG", 300, "2466-05-22", "CRDT");
    const foreign = await assigned(other, "BUEROBEDARF", 5950, "2466-05-20");
    const page = await list();
    expect(page.enabled).toBe(true);
    const ids = page.rows.map((r) => r.id);
    expect(ids).toContain(need.assignmentId);
    expect(ids).not.toContain(noNeed.assignmentId);
    expect(ids).not.toContain(interest.assignmentId);
    expect(ids).not.toContain(foreign.assignmentId);
    const row = page.rows.find((r) => r.id === need.assignmentId)!;
    expect(row).toMatchObject({ source: "BANK", transactionId: need.txId, cashBookId: null, day: "2466-05-20", direction: "OUT", amountCents: 5950, counterparty: "Gegenpartei Muster", categoryKey: "BUEROBEDARF", categoryName: "Bürobedarf", ageDays: 12 });
    expect(page.rows.every((r) => r.categoryKey !== "PRIVATENTNAHME")).toBe(true);
  });

  it("nimmt Kasseneinträge mit Belegpflicht auf, nicht stornierte oder Stornoeinträge", async () => {
    const mk = (amountCents: number, date: string) =>
      addCashEntry(o.orgId, { cashBookId: cashBook, date, direction: "OUT", amountCents, categoryKey: "BUEROBEDARF", text: "Bürobedarf bar", idempotencyKey: key() }, "tester", { now: NOW });
    const kept = await mk(2380, "2466-05-10");
    const reversedOrig = await mk(1190, "2466-05-11");
    const rev = await reverseCashEntry(o.orgId, { cashEntryId: reversedOrig.id, reason: "Falsch erfasst, bitte stornieren", idempotencyKey: key() }, "tester", { now: NOW });
    const ids = await idsOf();
    expect(ids).toContain(kept.id);
    expect(ids).not.toContain(reversedOrig.id);
    expect(ids).not.toContain(rev.id);
    const row = (await list(o, { limit: 100 })).rows.find((r) => r.id === kept.id)!;
    expect(row).toMatchObject({ source: "CASH", transactionId: null, cashBookId: cashBook, day: "2466-05-10", direction: "OUT", amountCents: 2380, categoryName: "Bürobedarf" });
  });

  it("Buchhaltung aus -> leer; Paginierung über beide Quellen ohne Doppelte und Lücken", async () => {
    expect(await listMissingReceipts(off.orgId, {}, { now: NOW })).toEqual({ enabled: false, rows: [], nextCursor: null });
    const p = await createCashBook(other.orgId, { name: "Kasse Seiten" }, "tester", { now: NOW });
    await addCashEntry(other.orgId, { cashBookId: p.id, date: "2466-01-02", direction: "IN", amountCents: 100_000, categoryKey: "PRIVATEINLAGE", text: "Einlage", idempotencyKey: key() }, "tester", { now: NOW });
    const expected: string[] = await idsOf(other); // bereits vorhandene (Firmenfremd-Fall aus dem ersten Test)
    for (let i = 0; i < 3; i += 1) expected.push((await assigned(other, "BUEROBEDARF", 100 + i, `2466-04-0${i + 1}`)).assignmentId);
    for (let i = 0; i < 3; i += 1) {
      expected.push((await addCashEntry(other.orgId, { cashBookId: p.id, date: `2466-04-0${i + 1}`, direction: "OUT", amountCents: 200 + i, categoryKey: "BUEROBEDARF", text: "Bar", idempotencyKey: key() }, "tester", { now: NOW })).id);
    }
    const seen: string[] = [];
    let cursor: string | undefined;
    let pages = 0;
    do {
      const page = await list(other, { limit: 2, ...(cursor === undefined ? {} : { cursor }) });
      expect(page.rows.length).toBeLessThanOrEqual(2);
      seen.push(...page.rows.map((r) => r.id));
      cursor = page.nextCursor ?? undefined;
      pages += 1;
    } while (cursor !== undefined && pages < 10);
    expect([...seen].sort()).toEqual([...expected].sort());
    expect(new Set(seen).size).toBe(seen.length);
    // älteste zuerst
    const days = (await list(other, { limit: 100 })).rows.map((r) => r.day);
    expect([...days].sort()).toEqual(days);
    expect(await code(list(other, { cursor: "kein-cursor" }))).toBe("VALIDATION");
  });
});

describe("Vorschläge", () => {
  it("nur ungebuchte, passende, bestätigbare Belege; höchstens drei; Gutschrift nicht bei Ausgabe; Datum und Firma", async () => {
    const t = await assigned(o, "BUEROBEDARF", 7777, "2466-05-15", "DBIT", { remittance: "Rechnung RN-4711 Papier", counterpartyIban: TEST_IBANS.C });
    const best = await receipt(o, 7777, "2466-05-14", { number: "RN-4711", supplierName: "Papierhaus Nordlicht KG" });
    await dbInternal.incomingInvoice.update({
      where: { id: best },
      data: { paymentJson: JSON.stringify({ means: [{ code: "58", iban: TEST_IBANS.C, bic: null, accountName: null, cardLast4: null, mandateRef: null }], terms: null, dueDate: null, remittance: null }) },
      select: { id: true },
    });
    const plain1 = await receipt(o, 7777, "2466-05-01");
    const plain2 = await receipt(o, 7777, "2466-05-13");
    const plain3 = await receipt(o, 7777, "2466-05-12");
    const wrongGross = await receipt(o, 7778, "2466-05-14");
    const far = await receipt(o, 7777, "2466-02-01"); // > 30 Tage vom Buchungstag
    const credit = await receipt(o, 7777, "2466-05-14", { docType: "CREDIT_NOTE" });
    const foreign = await receipt(other, 7777, "2466-05-14");
    const foreignCurrency = await receipt(o, 7777, "2466-05-14", { currency: "USD" });
    const rejected = await receipt(o, 7777, "2466-05-14", { status: "REJECTED" });
    const row = (await list(o, { limit: 100 })).rows.find((r) => r.id === t.assignmentId)!;
    const sug = row.suggestions.map((s) => s.incomingInvoiceId);
    expect(sug).toHaveLength(3);
    expect(sug[0]).toBe(best);
    expect(row.suggestions[0]).toMatchObject({ number: "RN-4711", supplierName: "Papierhaus Nordlicht KG", issueDate: "2466-05-14", grossCents: 7777 });
    expect(row.suggestions[0]!.reasons).toEqual(expect.arrayContaining(["NUMBER", "IBAN", "AMOUNT"]));
    for (const bad of [wrongGross, far, credit, foreign, foreignCurrency, rejected]) expect(sug).not.toContain(bad);
    for (const s of sug) expect([best, plain1, plain2, plain3]).toContain(s);
    // verknüpfter Beleg verschwindet aus den Vorschlägen anderer Zeilen
    const t2 = await assigned(o, "BUEROBEDARF", 7777, "2466-05-16");
    await linkReceipt(o.orgId, { assignmentId: t.assignmentId, incomingInvoiceId: best, idempotencyKey: key() }, "tester", { now: NOW });
    const row2 = (await list(o, { limit: 100 })).rows.find((r) => r.id === t2.assignmentId)!;
    expect(row2.suggestions.map((s) => s.incomingInvoiceId)).not.toContain(best);
  });

  it("Einnahme (Gutschrift des Lieferanten) schlägt nur Gutschriften vor", async () => {
    const t = await assigned(o, "EINNAHME_19", 4242, "2466-05-18", "CRDT");
    const credit = await receipt(o, 4242, "2466-05-17", { docType: "CREDIT_NOTE" });
    const invoice = await receipt(o, 4242, "2466-05-17");
    const row = (await list(o, { limit: 100 })).rows.find((r) => r.id === t.assignmentId)!;
    expect(row.direction).toBe("IN");
    expect(row.suggestions.map((s) => s.incomingInvoiceId)).toEqual([credit]);
    expect(row.suggestions.map((s) => s.incomingInvoiceId)).not.toContain(invoice);
  });
});

describe("Beleg verknüpfen", () => {
  it("Bankzuordnung: Beleg gebucht BANK, aus der Liste verschwunden, ChangeLog LINK, Replay ohne neue Zeile", async () => {
    const a = await assigned(o, "BUEROBEDARF", 3570, "2466-05-25");
    const r = await receipt(o, 3570, "2466-05-24");
    const res = await linkReceipt(o.orgId, { assignmentId: a.assignmentId, incomingInvoiceId: r, idempotencyKey: key() }, "tester", { now: NOW });
    expect(res).toEqual({ incomingInvoiceId: r, mode: "BANK", journalEntryId: a.journalEntryId, replayed: false });
    expect(await dbInternal.incomingInvoice.findUniqueOrThrow({ where: { id: r }, select: { bookedEntryId: true, bookingMode: true, bookedBy: true, bookedAt: true } })).toEqual({ bookedEntryId: a.journalEntryId, bookingMode: "BANK", bookedBy: "tester", bookedAt: NOW });
    expect(await idsOf()).not.toContain(a.assignmentId);
    const logs = await dbInternal.changeLog.findMany({ where: { orgId: o.orgId, entity: "INCOMING_INVOICE", entityId: r, action: "LINK" }, select: { diffJson: true } });
    expect(logs).toHaveLength(1);
    expect(JSON.parse(logs[0]!.diffJson)).toEqual({ mode: "BANK", assignmentId: a.assignmentId, journalEntryId: a.journalEntryId });
    const again = await linkReceipt(o.orgId, { assignmentId: a.assignmentId, incomingInvoiceId: r, idempotencyKey: key() }, "tester", { now: NOW });
    expect(again.replayed).toBe(true);
    expect(await dbInternal.changeLog.count({ where: { orgId: o.orgId, entity: "INCOMING_INVOICE", entityId: r, action: "LINK" } })).toBe(1);
  });

  it("abweichendes Brutto wird mit Hinweis abgelehnt; zweiter Beleg, gebuchter Beleg, Gutschrift bei Ausgabe, Fremdes", async () => {
    const a = await assigned(o, "BUEROBEDARF", 1999, "2466-05-26");
    const wrong = await receipt(o, 2000, "2466-05-25");
    try {
      await linkReceipt(o.orgId, { assignmentId: a.assignmentId, incomingInvoiceId: wrong, idempotencyKey: key() }, "tester", { now: NOW });
      throw new Error("erwartet RECEIPT_AMOUNT_MISMATCH");
    } catch (e) {
      expect(e).toBeInstanceOf(AccountingError);
      expect((e as AccountingError).code).toBe("RECEIPT_AMOUNT_MISMATCH");
      expect((e as AccountingError).details).toEqual([RECEIPT_MISMATCH_HINT]);
      expect(RECEIPT_MISMATCH_HINT).toBe("Zuordnung zurücknehmen und Beleg kontiert buchen.");
    }
    expect(await dbInternal.incomingInvoice.findUniqueOrThrow({ where: { id: wrong }, select: { bookedEntryId: true } })).toEqual({ bookedEntryId: null });
    const ok = await receipt(o, 1999, "2466-05-25");
    const second = await receipt(o, 1999, "2466-05-25");
    await linkReceipt(o.orgId, { assignmentId: a.assignmentId, incomingInvoiceId: ok, idempotencyKey: key() }, "tester", { now: NOW });
    expect(await code(linkReceipt(o.orgId, { assignmentId: a.assignmentId, incomingInvoiceId: second, idempotencyKey: key() }, "tester", { now: NOW }))).toBe("ASSIGNMENT_STATE");
    const b = await assigned(o, "BUEROBEDARF", 1999, "2466-05-27");
    expect(await code(linkReceipt(o.orgId, { assignmentId: b.assignmentId, incomingInvoiceId: ok, idempotencyKey: key() }, "tester", { now: NOW }))).toBe("INCOMING_BOOKED");
    const credit = await receipt(o, 1999, "2466-05-25", { docType: "CREDIT_NOTE" });
    expect(await code(linkReceipt(o.orgId, { assignmentId: b.assignmentId, incomingInvoiceId: credit, idempotencyKey: key() }, "tester", { now: NOW }))).toBe("VALIDATION");
    const foreignReceipt = await receipt(other, 1999, "2466-05-25");
    expect(await code(linkReceipt(o.orgId, { assignmentId: b.assignmentId, incomingInvoiceId: foreignReceipt, idempotencyKey: key() }, "tester", { now: NOW }))).toBe("NOT_FOUND");
    const foreignAssignment = await assigned(other, "BUEROBEDARF", 1999, "2466-05-27");
    expect(await code(linkReceipt(o.orgId, { assignmentId: foreignAssignment.assignmentId, incomingInvoiceId: second, idempotencyKey: key() }, "tester", { now: NOW }))).toBe("NOT_FOUND");
    expect(await code(linkReceipt(o.orgId, { assignmentId: "gibt-es-nicht", incomingInvoiceId: second, idempotencyKey: key() }, "tester", { now: NOW }))).toBe("NOT_FOUND");
    expect(await code(linkReceipt(off.orgId, { assignmentId: b.assignmentId, incomingInvoiceId: second, idempotencyKey: key() }, "tester", { now: NOW }))).toBe("NOT_ENABLED");
    expect(await code(linkReceipt(o.orgId, { assignmentId: b.assignmentId, cashEntryId: "x", incomingInvoiceId: second, idempotencyKey: key() }, "tester", { now: NOW }))).toBe("VALIDATION");
  });

  it("Rücknahme der Zuordnung löst den Beleg; der Beleg ist wieder verknüpfbar", async () => {
    const a = await assigned(o, "BUEROBEDARF", 4400, "2466-05-23");
    const r = await receipt(o, 4400, "2466-05-22");
    await linkReceipt(o.orgId, { assignmentId: a.assignmentId, incomingInvoiceId: r, idempotencyKey: key() }, "tester", { now: NOW });
    const u = await undoBankAssignment(o.orgId, a.txId, { assignmentId: a.assignmentId, reason: "Falsch zugeordnet, Rücknahme", idempotencyKey: key() }, "tester", { now: NOW });
    // Wie beim Kassenstorno: alle Buchungsfelder geleert, ChangeLog UNLINK am Beleg mit Verweis auf Zuordnung und Rücknahme.
    expect(await dbInternal.incomingInvoice.findUniqueOrThrow({ where: { id: r }, select: { bookedEntryId: true, bookingMode: true, bookedAt: true, bookedBy: true } })).toEqual({
      bookedEntryId: null,
      bookingMode: null,
      bookedAt: null,
      bookedBy: null,
    });
    const unlink = await dbInternal.changeLog.findMany({ where: { orgId: o.orgId, entity: "INCOMING_INVOICE", entityId: r, action: "UNLINK" }, select: { diffJson: true } });
    expect(unlink.map((l) => JSON.parse(l.diffJson))).toEqual([{ mode: "BANK", assignmentId: a.assignmentId, undoAssignmentId: u.undoAssignmentId, journalEntryId: a.journalEntryId }]);
    const undoLog = await dbInternal.changeLog.findFirstOrThrow({ where: { orgId: o.orgId, entity: "BANK_TRANSACTION", entityId: a.txId, action: "UNDO" }, select: { diffJson: true } });
    expect(JSON.parse(undoLog.diffJson)).toMatchObject({ unlinkedReceiptIds: [r] });
    expect(await idsOf()).not.toContain(a.assignmentId); // zurückgenommen -> nicht mehr offen
    expect(await code(linkReceipt(o.orgId, { assignmentId: a.assignmentId, incomingInvoiceId: r, idempotencyKey: key() }, "tester", { now: NOW }))).toBe("ASSIGNMENT_STATE");
    const again = await assigned(o, "BUEROBEDARF", 4400, "2466-05-23");
    expect((await linkReceipt(o.orgId, { assignmentId: again.assignmentId, incomingInvoiceId: r, idempotencyKey: key() }, "tester", { now: NOW })).mode).toBe("BANK");
  });

  it("Kasseneintrag: Beleg gebucht CASH; stornierter Eintrag und Fremdes abgelehnt; Storno löst den Beleg", async () => {
    const e = await addCashEntry(o.orgId, { cashBookId: cashBook, date: "2466-05-12", direction: "OUT", amountCents: 1500, categoryKey: "BUEROBEDARF", text: "Bar", idempotencyKey: key() }, "tester", { now: NOW });
    const r = await receipt(o, 1500, "2466-05-12", { docType: "RECEIPT" });
    const res = await linkReceipt(o.orgId, { cashEntryId: e.id, incomingInvoiceId: r, idempotencyKey: key() }, "tester", { now: NOW });
    expect(res).toMatchObject({ mode: "CASH", journalEntryId: e.journalEntryId, replayed: false });
    expect(await dbInternal.incomingInvoice.findUniqueOrThrow({ where: { id: r }, select: { bookedEntryId: true, bookingMode: true } })).toEqual({ bookedEntryId: e.journalEntryId, bookingMode: "CASH" });
    expect(await idsOf()).not.toContain(e.id);
    expect(await code(linkReceipt(o.orgId, { cashEntryId: e.id, incomingInvoiceId: await receipt(o, 1500, "2466-05-12"), idempotencyKey: key() }, "tester", { now: NOW }))).toBe("ASSIGNMENT_STATE");
    await reverseCashEntry(o.orgId, { cashEntryId: e.id, reason: "Eintrag war falsch, stornieren", idempotencyKey: key() }, "tester", { now: NOW });
    expect(await dbInternal.incomingInvoice.findUniqueOrThrow({ where: { id: r }, select: { bookedEntryId: true } })).toEqual({ bookedEntryId: null });
    expect(await code(linkReceipt(o.orgId, { cashEntryId: e.id, incomingInvoiceId: r, idempotencyKey: key() }, "tester", { now: NOW }))).toBe("ASSIGNMENT_STATE");
    expect(await code(linkReceipt(other.orgId, { cashEntryId: e.id, incomingInvoiceId: r, idempotencyKey: key() }, "tester", { now: NOW }))).toBe("NOT_FOUND");
  });
});

describe("Eigenbeleg", () => {
  const form = (a: { amountCents: number; assignmentId?: string; cashEntryId?: string; idempotencyKey?: string; reason?: string; payee?: string; date?: string; categoryKey?: string }) => ({
    date: a.date ?? "2466-05-28",
    amountCents: a.amountCents,
    payee: a.payee ?? "Kiosk am Eck",
    reason: a.reason ?? "Kassenbon verloren, bar bezahlt",
    categoryKey: a.categoryKey ?? "BUEROBEDARF",
    idempotencyKey: a.idempotencyKey ?? key(),
    ...(a.assignmentId === undefined ? {} : { assignmentId: a.assignmentId }),
    ...(a.cashEntryId === undefined ? {} : { cashEntryId: a.cashEntryId }),
  });

  it("legt ein PDF write-once ab (SHA-256), OWN_RECEIPT/FORM, Kopfdaten von Hand, verknüpft an die Zuordnung", async () => {
    const a = await assigned(o, "BUEROBEDARF", 1234, "2466-05-28", "DBIT", { taxCode: "NO_VST" });
    const res = await createOwnReceipt(o.orgId, form({ amountCents: 1234, assignmentId: a.assignmentId, reason: "Kassenbon-GEHEIM verloren" }), "tester", { now: NOW });
    expect(res.replayed).toBe(false);
    expect(res.link).toEqual({ requested: true, linked: true, mode: "BANK", journalEntryId: a.journalEntryId, code: null });
    const row = await dbInternal.incomingInvoice.findUniqueOrThrow({ where: { id: res.incomingInvoiceId } });
    expect(row).toMatchObject({ docType: "OWN_RECEIPT", channel: "FORM", originalMime: "application/pdf", kind: "OTHER", status: "NEW", bookedEntryId: a.journalEntryId, bookingMode: "BANK", validationStatus: "NOT_APPLICABLE", createdBy: "tester" });
    expect(row.originalFileName).toMatch(/^eigenbeleg-[0-9a-f]{12}-[0-9a-f]{12}\.pdf$/);
    const stored = fs.readFileSync(path.join(archiveRoot(), row.originalPath));
    expect(stored.subarray(0, 5).toString("latin1")).toBe("%PDF-");
    expect(sha(stored)).toBe(row.originalSha256);
    expect(res.sha256).toBe(row.originalSha256);
    expect(row.originalSize).toBe(stored.length);
    expect(JSON.parse(row.manualJson ?? "{}")).toMatchObject({ supplierName: "Kiosk am Eck", issueDate: "2466-05-28", grossCents: 1234, currency: "EUR" });
    expect(await idsOf()).not.toContain(a.assignmentId);
    // ChangeLog: Annahme + Erfassung, ohne Grundtext
    const logs = await dbInternal.changeLog.findMany({ where: { orgId: o.orgId, entity: "INCOMING_INVOICE", entityId: res.incomingInvoiceId }, select: { action: true, diffJson: true } });
    expect(logs.map((l) => l.action).sort()).toEqual(["LINK", "OWN_RECEIPT", "RECEIVE"]);
    expect(JSON.stringify(logs)).not.toContain("GEHEIM");
    expect(logs.find((l) => l.action === "RECEIVE")).toBeDefined();
    expect(JSON.parse(logs.find((l) => l.action === "RECEIVE")!.diffJson)).toMatchObject({ channel: "FORM", docType: "OWN_RECEIPT", sha256: row.originalSha256 });
  });

  it("ohne Ziel nur ablegen; mit Kasseneintrag verknüpfen; Verknüpfungsfehler getrennt gemeldet", async () => {
    const plain = await createOwnReceipt(o.orgId, form({ amountCents: 555 }), "tester", { now: NOW });
    expect(plain.link).toEqual({ requested: false, linked: false, mode: null, journalEntryId: null, code: null });
    const e = await addCashEntry(o.orgId, { cashBookId: cashBook, date: "2466-05-28", direction: "OUT", amountCents: 880, categoryKey: "BUEROBEDARF", taxCode: "NO_VST", text: "Bar", idempotencyKey: key() }, "tester", { now: NOW });
    const viaCash = await createOwnReceipt(o.orgId, form({ amountCents: 880, cashEntryId: e.id }), "tester", { now: NOW });
    expect(viaCash.link).toMatchObject({ requested: true, linked: true, mode: "CASH", journalEntryId: e.journalEntryId });
    expect(await dbInternal.incomingInvoice.findUniqueOrThrow({ where: { id: viaCash.incomingInvoiceId }, select: { bookingMode: true } })).toEqual({ bookingMode: "CASH" });
  });

  it("Idempotenz: gleicher Schlüssel und Inhalt -> derselbe Beleg; anderer Inhalt -> Konflikt; später verknüpfbar", async () => {
    const idem = key();
    const first = await createOwnReceipt(o.orgId, form({ amountCents: 777, idempotencyKey: idem }), "tester", { now: NOW });
    const before = await dbInternal.incomingInvoice.count({ where: { orgId: o.orgId, docType: "OWN_RECEIPT" } });
    const later = await createOwnReceipt(o.orgId, form({ amountCents: 777, idempotencyKey: idem }), "tester", { now: new Date("2466-06-03T10:00:00.000Z") });
    expect(later).toMatchObject({ incomingInvoiceId: first.incomingInvoiceId, replayed: true, sha256: first.sha256 });
    expect(await dbInternal.incomingInvoice.count({ where: { orgId: o.orgId, docType: "OWN_RECEIPT" } })).toBe(before);
    expect(await code(createOwnReceipt(o.orgId, form({ amountCents: 778, idempotencyKey: idem }), "tester", { now: NOW }))).toBe("IDEMPOTENCY_CONFLICT");
    expect(await code(createOwnReceipt(o.orgId, form({ amountCents: 777, idempotencyKey: idem, reason: "Anderer Grund hier genannt" }), "tester", { now: NOW }))).toBe("IDEMPOTENCY_CONFLICT");
    // gleicher Schlüssel in anderer Firma ist unabhängig
    const other1 = await createOwnReceipt(other.orgId, form({ amountCents: 777, idempotencyKey: idem }), "tester", { now: NOW });
    expect(other1.incomingInvoiceId).not.toBe(first.incomingInvoiceId);
    // Wiederholung mit Ziel holt die Verknüpfung nach
    const a = await assigned(o, "BUEROBEDARF", 777, "2466-05-29", "DBIT", { taxCode: "NO_VST" });
    const relink = await createOwnReceipt(o.orgId, form({ amountCents: 777, idempotencyKey: idem, assignmentId: a.assignmentId }), "tester", { now: NOW });
    expect(relink.replayed).toBe(true);
    expect(relink.link).toMatchObject({ linked: true, mode: "BANK" });
    // Wiederholung nach vollem Erfolg (gleicher Schlüssel, gleiches Ziel): Replay statt ASSIGNMENT_STATE
    const retry = await createOwnReceipt(o.orgId, form({ amountCents: 777, idempotencyKey: idem, assignmentId: a.assignmentId }), "tester", { now: NOW });
    expect(retry).toMatchObject({ incomingInvoiceId: first.incomingInvoiceId, replayed: true });
    expect(retry.link).toMatchObject({ linked: true, mode: "BANK", code: null });
  });

  it("gleichzeitig gleiche Anfrage ergibt genau einen Beleg", async () => {
    const idem = key();
    const results = await Promise.allSettled([1, 2].map(() => createOwnReceipt(o.orgId, form({ amountCents: 321, idempotencyKey: idem }), "tester", { now: NOW })));
    const ok = results.flatMap((r) => (r.status === "fulfilled" ? [r.value.incomingInvoiceId] : []));
    expect(ok.length).toBeGreaterThanOrEqual(1);
    expect(new Set(ok).size).toBe(1);
    expect(await dbInternal.incomingInvoice.count({ where: { orgId: o.orgId, originalFileName: { startsWith: "eigenbeleg-" }, manualJson: { contains: "\"grossCents\":321" } } })).toBe(1);
  });

  it("legt bei ungeeignetem Ziel nichts ab: Betrag, Fremdes, Einnahme, zurückgenommen, Datum, Kategorie, Buchhaltung aus", async () => {
    const count = () => dbInternal.incomingInvoice.count({ where: { orgId: o.orgId, docType: "OWN_RECEIPT" } });
    const a = await assigned(o, "BUEROBEDARF", 2468, "2466-05-28");
    const before = await count();
    await expect(createOwnReceipt(o.orgId, form({ amountCents: 2469, assignmentId: a.assignmentId }), "tester", { now: NOW })).rejects.toMatchObject({ code: "RECEIPT_AMOUNT_MISMATCH", details: [RECEIPT_MISMATCH_HINT] });
    const foreign = await assigned(other, "BUEROBEDARF", 2468, "2466-05-28");
    expect(await code(createOwnReceipt(o.orgId, form({ amountCents: 2468, assignmentId: foreign.assignmentId }), "tester", { now: NOW }))).toBe("NOT_FOUND");
    expect(await code(createOwnReceipt(o.orgId, form({ amountCents: 2468, cashEntryId: "gibt-es-nicht" }), "tester", { now: NOW }))).toBe("NOT_FOUND");
    const income = await assigned(o, "EINNAHME_19", 2468, "2466-05-28", "CRDT");
    expect(await code(createOwnReceipt(o.orgId, form({ amountCents: 2468, assignmentId: income.assignmentId }), "tester", { now: NOW }))).toBe("VALIDATION");
    const undone = await assigned(o, "BUEROBEDARF", 2468, "2466-05-28");
    await undoBankAssignment(o.orgId, undone.txId, { assignmentId: undone.assignmentId, reason: "Falsch zugeordnet, Rücknahme", idempotencyKey: key() }, "tester", { now: NOW });
    expect(await code(createOwnReceipt(o.orgId, form({ amountCents: 2468, assignmentId: undone.assignmentId }), "tester", { now: NOW }))).toBe("ASSIGNMENT_STATE");
    expect(await code(createOwnReceipt(o.orgId, form({ amountCents: 2468, date: "2466-06-02" }), "tester", { now: NOW }))).toBe("BOOKING_DATE_INVALID");
    expect(await code(createOwnReceipt(o.orgId, form({ amountCents: 2468, categoryKey: "GIBT_ES_NICHT" }), "tester", { now: NOW }))).toBe("CATEGORY_UNUSABLE");
    expect(await code(createOwnReceipt(o.orgId, { ...form({ amountCents: 2468 }), reason: "kurz" }, "tester", { now: NOW }))).toBe("VALIDATION");
    expect(await code(createOwnReceipt(off.orgId, form({ amountCents: 2468 }), "tester", { now: NOW }))).toBe("NOT_ENABLED");
    expect(await count()).toBe(before);
  });
});

describe("Eigenbeleg nie mit Vorsteuer (§ 15 Abs. 1 Nr. 1 UStG)", () => {
  const ownForm = (amountCents: number, target: { assignmentId?: string; cashEntryId?: string } = {}) => ({
    date: "2466-05-28",
    amountCents,
    payee: "Parkautomat Mitte",
    reason: "Automat ohne Quittung, bar bezahlt",
    categoryKey: "BUEROBEDARF",
    idempotencyKey: key(),
    ...target,
  });
  const ownCount = () => dbInternal.incomingInvoice.count({ where: { orgId: o.orgId, docType: "OWN_RECEIPT" } });

  it("Bank: Eigenbeleg an Zuordnung mit Vorsteuer abgelehnt (anlegen und verknüpfen), ohne Vorsteuer erlaubt", async () => {
    const vst = await assigned(o, "BUEROBEDARF", 11_900, "2466-05-27");
    const before = await ownCount();
    await expect(createOwnReceipt(o.orgId, ownForm(11_900, { assignmentId: vst.assignmentId }), "tester", { now: NOW })).rejects.toMatchObject({ code: "OWN_RECEIPT_INPUT_TAX", details: [RECEIPT_INPUT_TAX_HINT] });
    expect(await ownCount()).toBe(before); // nichts abgelegt
    const own = await createOwnReceipt(o.orgId, ownForm(11_900), "tester", { now: NOW });
    await expect(linkReceipt(o.orgId, { assignmentId: vst.assignmentId, incomingInvoiceId: own.incomingInvoiceId, idempotencyKey: key() }, "tester", { now: NOW })).rejects.toMatchObject({
      code: "OWN_RECEIPT_INPUT_TAX",
      details: [RECEIPT_INPUT_TAX_HINT],
    });
    expect(await dbInternal.incomingInvoice.findUniqueOrThrow({ where: { id: own.incomingInvoiceId }, select: { bookedEntryId: true } })).toEqual({ bookedEntryId: null });
    expect(await idsOf()).toContain(vst.assignmentId); // weiter „Beleg fehlt“
    // Eine echte Rechnung darf dieselbe Buchung belegen.
    const invoice = await receipt(o, 11_900, "2466-05-26");
    expect((await linkReceipt(o.orgId, { assignmentId: vst.assignmentId, incomingInvoiceId: invoice, idempotencyKey: key() }, "tester", { now: NOW })).replayed).toBe(false);
    // Ohne Vorsteuer (NO_VST, nicht abziehbar) ist der Eigenbeleg zulässig.
    for (const taxCode of ["NO_VST", "VST_NICHT_ABZ"]) {
      const free = await assigned(o, "BUEROBEDARF", 11_900, "2466-05-27", "DBIT", { taxCode });
      expect((await linkReceipt(o.orgId, { assignmentId: free.assignmentId, incomingInvoiceId: (await createOwnReceipt(o.orgId, ownForm(11_900), "tester", { now: NOW })).incomingInvoiceId, idempotencyKey: key() }, "tester", { now: NOW })).mode).toBe("BANK");
    }
  });

  it("Kasse: Eintrag mit Eigenbeleg nur ohne Vorsteuer; Verknüpfen an Eintrag mit Vorsteuer abgelehnt", async () => {
    const own = await createOwnReceipt(o.orgId, ownForm(2_380), "tester", { now: NOW });
    const entry = (taxCode?: string, receiptId?: string) =>
      addCashEntry(
        o.orgId,
        { cashBookId: cashBook, date: "2466-05-27", direction: "OUT", amountCents: 2_380, categoryKey: "BUEROBEDARF", ...(taxCode ? { taxCode } : {}), ...(receiptId ? { receiptId } : {}), text: "Bar", idempotencyKey: key() },
        "tester",
        { now: NOW },
      );
    const seqBefore = await dbInternal.cashEntry.count({ where: { cashBookId: cashBook } });
    expect(await code(entry(undefined, own.incomingInvoiceId))).toBe("OWN_RECEIPT_INPUT_TAX"); // Standard der Kategorie: VST19
    expect(await code(entry("VST7", own.incomingInvoiceId))).toBe("OWN_RECEIPT_INPUT_TAX");
    expect(await dbInternal.cashEntry.count({ where: { cashBookId: cashBook } })).toBe(seqBefore); // nichts gebucht
    const ok = await entry("NO_VST", own.incomingInvoiceId);
    expect(ok.receiptId).toBe(own.incomingInvoiceId);
    // Bestehender Eintrag mit Vorsteuer: Verknüpfen abgelehnt.
    const withVst = await entry();
    const own2 = await createOwnReceipt(o.orgId, ownForm(2_380), "tester", { now: NOW });
    expect(await code(linkReceipt(o.orgId, { cashEntryId: withVst.id, incomingInvoiceId: own2.incomingInvoiceId, idempotencyKey: key() }, "tester", { now: NOW }))).toBe("OWN_RECEIPT_INPUT_TAX");
    expect(await code(createOwnReceipt(o.orgId, ownForm(2_380, { cashEntryId: withVst.id }), "tester", { now: NOW }))).toBe("OWN_RECEIPT_INPUT_TAX");
  });

  it("Beleg mit weniger Umsatzsteuer als gebucht wird abgelehnt (Bank und Kasse); bekannt aus Datei oder Erfassung", async () => {
    const gross = 11_900;
    const link = (assignmentId: string, incomingInvoiceId: string) => linkReceipt(o.orgId, { assignmentId, incomingInvoiceId, idempotencyKey: key() }, "tester", { now: NOW });
    const manual = (extra: Record<string, unknown>) => JSON.stringify({ supplierName: "Lieferant Muster", number: "M-1", issueDate: "2466-05-26", grossCents: gross, currency: "EUR", ibanConfirmed: false, ...extra });
    const booked = await assigned(o, "BUEROBEDARF", gross, "2466-05-27", "DBIT", { taxCode: "VST19" });
    const none = await receipt(o, gross, "2466-05-26", { taxCents: 0 });
    await expect(link(booked.assignmentId, none)).rejects.toMatchObject({ code: "RECEIPT_TAX_MISMATCH", details: ["Zuordnung zurücknehmen und Beleg kontiert buchen."] });
    for (const extra of [{ taxCents: 779 }, { taxes: [{ rateBasisPoints: 700, netCents: 11_121, taxCents: 779 }] }]) {
      expect(await code(link(booked.assignmentId, await receipt(o, gross, "2466-05-26", { manualJson: manual(extra) })))).toBe("RECEIPT_TAX_MISMATCH");
    }
    expect((await link(booked.assignmentId, await receipt(o, gross, "2466-05-26", { taxCents: 1_899 }))).replayed).toBe(false); // Rundung
    // Ohne Vorsteuer oder mit § 13b gebucht: ein Beleg ohne Steuer passt.
    for (const [category, taxCode] of [["BUEROBEDARF", "NO_VST"], ["FREMDLEISTUNG_13B_EU", "RC13B_EU"]]) {
      const free = await assigned(o, category, gross, "2466-05-27", "DBIT", { taxCode });
      expect((await link(free.assignmentId, await receipt(o, gross, "2466-05-26", { taxCents: 0 }))).mode).toBe("BANK");
    }

    const entry = (receiptId?: string, taxCode?: string) =>
      addCashEntry(o.orgId, { cashBookId: cashBook, date: "2466-05-27", direction: "OUT", amountCents: gross, categoryKey: "BUEROBEDARF", ...(taxCode ? { taxCode } : {}), ...(receiptId ? { receiptId } : {}), text: "Bar", idempotencyKey: key() }, "tester", { now: NOW });
    expect(await code(entry(none))).toBe("RECEIPT_TAX_MISMATCH");
    const later = await entry();
    expect(await code(linkReceipt(o.orgId, { cashEntryId: later.id, incomingInvoiceId: none, idempotencyKey: key() }, "tester", { now: NOW }))).toBe("RECEIPT_TAX_MISMATCH");
    expect((await entry(none, "NO_VST")).receiptId).toBe(none);
  });

  it("Kontierung eines Eigenbelegs nur mit Schlüsseln ohne Vorsteuer; Kategorie kommt bei Verknüpfung aus der Buchung", async () => {
    const own = await createOwnReceipt(o.orgId, ownForm(1_190), "tester", { now: NOW });
    for (const taxCode of ["VST19", "VST7", "RC13B_EU", "IGE19"]) {
      expect(await code(saveIncomingAllocation(o.orgId, own.incomingInvoiceId, { lines: [{ categoryKey: "BUEROBEDARF", netCents: 1_000, taxCode }] }, "tester", { now: NOW }))).toBe("OWN_RECEIPT_INPUT_TAX");
    }
    expect((await saveIncomingAllocation(o.orgId, own.incomingInvoiceId, { lines: [{ categoryKey: "BUEROBEDARF", netCents: 1_190, taxCode: "NO_VST" }] }, "tester", { now: NOW })).lines).toHaveLength(1);
    // Kategorie aus der Buchung: ohne Angabe übernommen, abweichende Angabe abgelehnt.
    const free = await assigned(o, "BUEROBEDARF", 1_190, "2466-05-27", "DBIT", { taxCode: "NO_VST" });
    const { categoryKey: _omit, ...withoutCategory } = ownForm(1_190, { assignmentId: free.assignmentId });
    void _omit;
    expect(await code(createOwnReceipt(o.orgId, { ...withoutCategory, categoryKey: "PRIVATENTNAHME" }, "tester", { now: NOW }))).toBe("VALIDATION");
    const linked = await createOwnReceipt(o.orgId, withoutCategory, "tester", { now: NOW });
    expect(linked.link).toMatchObject({ linked: true, mode: "BANK" });
    const log = await dbInternal.changeLog.findFirstOrThrow({ where: { orgId: o.orgId, entity: "INCOMING_INVOICE", entityId: linked.incomingInvoiceId, action: "OWN_RECEIPT" }, select: { diffJson: true } });
    expect(JSON.parse(log.diffJson)).toMatchObject({ categoryKey: "BUEROBEDARF" });
    expect(JSON.parse(log.diffJson)).not.toHaveProperty("taxCode");
    // Ohne Ziel bleibt die Kategorie Pflicht.
    const { categoryKey: _c, ...noTarget } = ownForm(1_190);
    void _c;
    expect(await code(createOwnReceipt(o.orgId, noTarget, "tester", { now: NOW }))).toBe("VALIDATION");
  });
});

describe("Benachrichtigung und Kette", () => {
  it("zählt nur Buchungen ab 7 Tagen ohne Beleg; eine Meldung je Tag ohne Beträge und Namen", async () => {
    const n = await mkBankAccountingOrg({ year: 2466, name: "Belegfehlt Meldung" });
    await assigned(n, "BUEROBEDARF", 9911, "2466-05-20"); // alt (12 Tage)
    const edge = await assigned(n, "BUEROBEDARF", 9922, "2466-05-25"); // genau 7 Tage
    await assigned(n, "BUEROBEDARF", 9933, "2466-05-26"); // 6 Tage
    const linked = await assigned(n, "BUEROBEDARF", 9944, "2466-05-10");
    await linkReceipt(n.orgId, { assignmentId: linked.assignmentId, incomingInvoiceId: await receipt(n, 9944, "2466-05-09"), idempotencyKey: key() }, "tester", { now: NOW });
    await assigned(n, "PRIVATENTNAHME", 9955, "2466-04-01"); // ohne Pflicht
    expect(await countMissingReceipts(n.orgId, 7, NOW)).toBe(2);
    expect(edge.assignmentId).toBeTruthy();

    const first = await runNotificationsJob(NOW, { orgId: n.orgId });
    expect(first.byType.RECEIPT_MISSING).toBe(1);
    const again = await runNotificationsJob(new Date("2466-06-01T15:00:00.000Z"), { orgId: n.orgId });
    expect(again.byType.RECEIPT_MISSING ?? 0).toBe(0);
    const next = await runNotificationsJob(new Date("2466-06-02T08:00:00.000Z"), { orgId: n.orgId });
    expect(next.byType.RECEIPT_MISSING).toBe(1);
    const notes = await dbInternal.notification.findMany({ where: { orgId: n.orgId, type: "RECEIPT_MISSING" }, orderBy: { createdAt: "asc" }, select: { title: true, body: true, link: true, dedupeKey: true } });
    expect(notes).toHaveLength(2);
    expect(notes[0]!.title).toBe("2 Buchungen ohne Beleg seit mindestens 7 Tagen");
    expect(notes[1]!.title).toContain("3 Buchungen"); // am 02.06. ist auch der 26.05. sieben Tage alt
    for (const note of notes) expect(JSON.stringify(note)).not.toMatch(/99\d\d|Gegenpartei|Muster/);
    expect(notes.every((x) => x.link === "/buchhaltung/belege-fehlen")).toBe(true);
    expect(notes.map((x) => x.dedupeKey)).toEqual(["RECEIPT_MISSING:2466-06-01", "RECEIPT_MISSING:2466-06-02"]);
  });

  it("ohne offene Belege oder bei Buchhaltung aus keine Meldung; abgewählter Typ schweigt", async () => {
    const quiet = await mkBankAccountingOrg({ year: 2466, name: "Belegfehlt Still" });
    expect((await runNotificationsJob(NOW, { orgId: quiet.orgId })).byType.RECEIPT_MISSING ?? 0).toBe(0);
    expect(await countMissingReceipts(off.orgId, 7, NOW)).toBe(0);
    const muted = await mkBankAccountingOrg({ year: 2466, name: "Belegfehlt Stumm" });
    await assigned(muted, "BUEROBEDARF", 100, "2466-05-01");
    const { saveNotificationSettings, ALL_NOTIFICATION_TYPES } = await import("@/domain/notifications/settings");
    await saveNotificationSettings(muted.orgId, { enabledTypes: ALL_NOTIFICATION_TYPES.filter((t) => t !== "RECEIPT_MISSING"), emailDigest: false });
    expect((await runNotificationsJob(NOW, { orgId: muted.orgId })).byType.RECEIPT_MISSING ?? 0).toBe(0);
  });

  it("Kette der Firma bleibt gültig", async () => {
    expect((await verifyOrgChain(o.orgId, "UI")).valid).toBe(true);
  });
});
