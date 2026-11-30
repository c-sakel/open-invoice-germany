/**
 * Kassenbuch: Einnahme/Ausgabe, kein negativer Bestand (auch rückdatiert), lückenlose Nummern, Storno durch Gegeneintrag,
 * Kassensturz, Beleg-Verknüpfung, Handbuchung nur über das Kassenbuch, Idempotenz, Kette. Testjahr 2465.
 */
import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { dbInternal } from "@/lib/db";
import { AccountingError } from "@/domain/accounting/errors";
import { NotFoundError } from "@/domain/errors";
import { archiveCashBook, createCashBook } from "@/domain/accounting/cash/book";
import { addCashEntry, reverseCashEntry } from "@/domain/accounting/cash/entry";
import { countCash } from "@/domain/accounting/cash/count";
import { listCashBook, listCashBooks } from "@/domain/accounting/cash/read";
import { CASH_BOOK_NOTICE } from "@/domain/accounting/cash/texts";
import { createManualEntry, reverseJournalEntry } from "@/domain/accounting/manual-entry";
import { verifyOrgChain } from "@/domain/audit/verify-chain";
import { accountBalance, closeMonth, linesOf, mkBankAccountingOrg, mkMoneyAccount, type BankAccountingOrg } from "../helpers/bank-accounting";

const NOW = new Date("2465-06-01T08:00:00.000Z");
const opts = { now: NOW };
const key = () => `k-${randomUUID()}`;

let o: BankAccountingOrg;
let other: BankAccountingOrg;
let bookA: string; // Konto 1000 (Systemkonto Kasse)
let bookB: string; // Konto 1010 (Rückdatierung)
let bookC: string; // Konto 1020 (Zählung)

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

const entry = (cashBookId: string, date: string, direction: "IN" | "OUT", amountCents: number, categoryKey: string, extra: Record<string, unknown> = {}) => ({
  cashBookId,
  date,
  direction,
  amountCents,
  categoryKey,
  text: "Kassenbuchung Muster",
  idempotencyKey: key(),
  ...extra,
});
const add = (raw: unknown, org = o) => addCashEntry(org.orgId, raw, "tester", opts);
const deposit = (book: string, date: string, cents: number) => add(entry(book, date, "IN", cents, "PRIVATEINLAGE"));
const spend = (book: string, date: string, cents: number) => add(entry(book, date, "OUT", cents, "PRIVATENTNAHME"));

async function mkReceipt(orgId: string, grossCents: number, docType = "RECEIPT"): Promise<string> {
  const r = await dbInternal.incomingInvoice.create({
    data: {
      orgId,
      receivedAt: NOW,
      channel: "UPLOAD",
      originalFileName: "q.pdf",
      originalMime: "application/pdf",
      originalSize: 1,
      originalSha256: randomUUID().replace(/-/g, "").padEnd(64, "a"),
      originalPath: "x/q.pdf",
      kind: "OTHER",
      createdBy: "t",
      docType,
      status: "NEW",
      issueDate: new Date("2465-03-01T00:00:00.000Z"),
      currency: "EUR",
      grossCents,
      number: "Q-1",
    },
    select: { id: true },
  });
  return r.id;
}

beforeAll(async () => {
  o = await mkBankAccountingOrg({ year: 2465, name: "Kassenbuch Haupt" });
  other = await mkBankAccountingOrg({ year: 2465, name: "Kassenbuch Fremd" });
  bookA = (await createCashBook(o.orgId, { name: "Ladenkasse" }, "tester", opts)).id;
  await mkMoneyAccount(o.orgId, 1010, null);
  await mkMoneyAccount(o.orgId, 1020, null);
  bookB = (await createCashBook(o.orgId, { name: "Rückdatierung", accountNumber: 1010 }, "tester", opts)).id;
  bookC = (await createCashBook(o.orgId, { name: "Zählung", accountNumber: 1020 }, "tester", opts)).id;
}, 120_000);

describe("Kassenbuch anlegen und archivieren", () => {
  it("ohne Kontonummer dient das Systemkonto Kasse; Konto, Name und Fremdes", async () => {
    const books = await listCashBooks(o.orgId);
    expect(books.find((b) => b.id === bookA)).toMatchObject({ accountNumber: 1000, name: "Ladenkasse", archived: false, balanceCents: 0 });
    expect(await code(createCashBook(o.orgId, { name: "Nochmal", accountNumber: 1000 }, "t", opts))).toBe("VALIDATION"); // Konto belegt
    expect(await code(createCashBook(o.orgId, { name: "Ladenkasse", accountNumber: 1200 }, "t", opts))).toBe("VALIDATION"); // Name belegt (und Bank)
    expect(await code(createCashBook(o.orgId, { name: "Bank", accountNumber: o.bank }, "t", opts))).toBe("VALIDATION"); // Bankkonto
    expect(await code(createCashBook(o.orgId, { name: "Unbekannt", accountNumber: 99999 }, "t", opts))).toBe("ACCOUNT_UNKNOWN");
    expect(await code(createCashBook(o.orgId, { name: "" }, "t", opts))).toBe("VALIDATION");
    expect(await listCashBooks(other.orgId)).toEqual([]);
  });

  it("archivieren nur bei Bestand 0; danach keine Einträge mehr", async () => {
    const acc = await mkMoneyAccount(o.orgId, 1030, null);
    const b = await createCashBook(o.orgId, { name: "Archivkasse", accountNumber: acc }, "t", opts);
    await deposit(b.id, "2465-03-01", 5000);
    try {
      await archiveCashBook(o.orgId, b.id, "t", opts);
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(AccountingError);
      expect((e as AccountingError).code).toBe("CASH_NOT_EMPTY");
    }
    await spend(b.id, "2465-03-02", 5000);
    expect(await archiveCashBook(o.orgId, b.id, "t", opts)).toEqual({ id: b.id, changed: true });
    expect(await archiveCashBook(o.orgId, b.id, "t", opts)).toEqual({ id: b.id, changed: false });
    expect(await code(deposit(b.id, "2465-03-03", 100))).toBe("CASH_BOOK_ARCHIVED");
    expect(await code(archiveCashBook(other.orgId, b.id, "t", opts))).toBe("NOT_FOUND");
  });
});

describe("Einnahme und Ausgabe", () => {
  it("Einlage und Betriebsausgabe: Nummern 1, 2; Journal und Bestand stimmen", async () => {
    const a = await deposit(bookA, "2465-03-01", 50000);
    expect(a).toMatchObject({ seq: 1, direction: "IN", amountCents: 50000, kind: "CATEGORY", date: "2465-03-01", replayed: false });
    expect((await linesOf(a.journalEntryId)).find((l) => l[0] === 1000)).toEqual([1000, "D", 50000]);
    const b = await add(entry(bookA, "2465-03-02", "OUT", 11900, "BUEROBEDARF"));
    expect(b.seq).toBe(2);
    const lines = await linesOf(b.journalEntryId);
    expect(lines).toContainEqual([1000, "C", 11900]);
    expect(lines).toContainEqual([4930, "D", 10000]);
    expect(await accountBalance(o.orgId, 1000)).toBe(38100);
    const list = await listCashBook(o.orgId, bookA, { year: 2465, month: 3 });
    expect(list.notice).toBe(CASH_BOOK_NOTICE);
    expect(list.rows.map((r) => [r.cashNumber, r.inCents, r.outCents, r.balanceCents])).toEqual([
      [1, 50000, 0, 50000],
      [2, 0, 11900, 38100],
    ]);
    expect(list.closingCents).toBe(38100);
    expect((await listCashBook(o.orgId, bookA, { year: 2465, month: 4 })).openingCents).toBe(38100);
  });

  it("Ausgabe über den Bestand -> CASH_NEGATIVE mit Tag; Nummern bleiben lückenlos", async () => {
    let details: readonly string[] = [];
    try {
      await spend(bookA, "2465-03-03", 999_999);
    } catch (e) {
      if (e instanceof AccountingError) details = e.details;
      expect(e).toMatchObject({ code: "CASH_NEGATIVE" });
    }
    expect(details).toEqual(["DAY:2465-03-03"]);
    const c = await spend(bookA, "2465-03-03", 1000);
    expect(c.seq).toBe(3);
    const seqs = (await dbInternal.cashEntry.findMany({ where: { cashBookId: bookA }, orderBy: { seq: "asc" }, select: { seq: true } })).map((e) => e.seq);
    expect(seqs).toEqual([1, 2, 3]);
  });

  it("rückdatierte Ausgabe, die einen späteren Tag negativ macht, wird abgelehnt", async () => {
    await deposit(bookB, "2465-03-01", 10000);
    await spend(bookB, "2465-03-10", 8000);
    let day = "";
    try {
      await spend(bookB, "2465-03-05", 5000);
    } catch (e) {
      day = e instanceof AccountingError ? (e.details[0] ?? "") : "";
      expect(e).toMatchObject({ code: "CASH_NEGATIVE" });
    }
    expect(day).toBe("DAY:2465-03-10");
    // 1000 am 05.03. lässt den 10.03. bei 1000 (>= 0)
    const ok = await spend(bookB, "2465-03-05", 1000);
    expect(ok.seq).toBe(3);
    expect(await accountBalance(o.orgId, 1010)).toBe(1000);
    // Einlage an einem Tag mit negativem Bestand ist immer erlaubt; die rückdatierte Einlage verbessert
    const list = await listCashBook(o.orgId, bookB, { year: 2465, month: 3 });
    expect(list.negativeDays).toEqual([]);
  });

  it("Richtung, Kategorie, Tag, Betrag und Kasse geprüft", async () => {
    expect(await code(add(entry(bookA, "2465-03-04", "IN", 100, "BUEROBEDARF")))).toBe("BANK_DIRECTION_MISMATCH");
    expect(await code(add(entry(bookA, "2465-03-04", "IN", 100, "GIBT_ES_NICHT")))).toBe("CATEGORY_UNUSABLE");
    expect(await code(deposit(bookA, "2465-06-03", 100))).toBe("BOOKING_DATE_INVALID"); // nach heute
    expect(await code(deposit(bookA, "2465-02-30", 100))).toBe("VALIDATION");
    expect(await code(add(entry(bookA, "2465-03-04", "IN", 0, "PRIVATEINLAGE")))).toBe("VALIDATION");
    expect(await code(add(entry(bookA, "2465-03-04", "IN", 2_147_483_648, "PRIVATEINLAGE")))).toBe("VALIDATION");
    expect(await code(deposit("fremde-id", "2465-03-04", 100))).toBe("NOT_FOUND");
    expect(await code(add(entry(bookA, "2465-03-04", "IN", 100, "PRIVATEINLAGE"), other))).toBe("NOT_FOUND"); // Kasse einer anderen Firma
  });

  it("Replay liefert denselben Eintrag, anderer Inhalt -> IDEMPOTENCY_CONFLICT; Firmen getrennt", async () => {
    const raw = entry(bookA, "2465-03-06", "IN", 700, "PRIVATEINLAGE");
    const first = await add(raw);
    const again = await add(raw);
    expect(again).toMatchObject({ id: first.id, seq: first.seq, replayed: true });
    expect(await dbInternal.cashEntry.count({ where: { cashBookId: bookA } })).toBe(first.seq);
    expect(await code(add({ ...raw, amountCents: 701 }))).toBe("IDEMPOTENCY_CONFLICT");
    expect(await code(add({ ...raw, text: "anderer Text" }))).toBe("IDEMPOTENCY_CONFLICT");
    expect(await dbInternal.journalEntry.count({ where: { orgId: o.orgId, origin: "CASH", originId: first.id } })).toBe(1);
  });

  it("Buchhaltung aus -> NOT_ENABLED, auch für Anlegen", async () => {
    await dbInternal.accountingSettings.update({ where: { orgId: other.orgId }, data: { enabled: false }, select: { orgId: true } });
    expect(await code(createCashBook(other.orgId, { name: "Aus" }, "t", opts))).toBe("NOT_ENABLED");
    await dbInternal.accountingSettings.update({ where: { orgId: other.orgId }, data: { enabled: true }, select: { orgId: true } });
  });
});

describe("Storno durch Gegeneintrag", () => {
  it("neue Nummer, Journal-Storno, doppelt/Storno-Storno abgelehnt, Replay", async () => {
    const e = await spend(bookA, "2465-03-07", 2000);
    const before = await accountBalance(o.orgId, 1000);
    const rk = key();
    const rev = await reverseCashEntry(o.orgId, { cashEntryId: e.id, reason: "Falsch erfasst Testgrund", idempotencyKey: rk }, "tester", opts);
    expect(rev).toMatchObject({ kind: "REVERSAL", direction: "IN", amountCents: 2000, replayed: false });
    expect(rev.seq).toBe(e.seq + 1);
    expect(await accountBalance(o.orgId, 1000)).toBe(before + 2000);
    const j = await dbInternal.journalEntry.findFirstOrThrow({ where: { id: rev.journalEntryId }, select: { reversesEntryId: true } });
    expect(j.reversesEntryId).toBe(e.journalEntryId);
    const again = await reverseCashEntry(o.orgId, { cashEntryId: e.id, reason: "Falsch erfasst Testgrund", idempotencyKey: rk }, "tester", opts);
    expect(again).toMatchObject({ id: rev.id, replayed: true });
    expect(await code(reverseCashEntry(o.orgId, { cashEntryId: e.id, reason: "Falsch erfasst Testgrund", idempotencyKey: key() }, "t", opts))).toBe("ALREADY_REVERSED");
    expect(await code(reverseCashEntry(o.orgId, { cashEntryId: rev.id, reason: "Storno vom Storno hier", idempotencyKey: key() }, "t", opts))).toBe("REVERSAL_OF_REVERSAL");
    expect(await code(reverseCashEntry(o.orgId, { cashEntryId: e.id, reason: "anderer Grund hier", idempotencyKey: rk }, "t", opts))).toBe("IDEMPOTENCY_CONFLICT");
    expect(await code(reverseCashEntry(other.orgId, { cashEntryId: e.id, reason: "Fremde Firma hier", idempotencyKey: key() }, "t", opts))).toBe("NOT_FOUND");
  });

  it("Storno einer Einnahme, die der Bestand nicht mehr deckt -> CASH_NEGATIVE", async () => {
    const acc = await mkMoneyAccount(o.orgId, 1040, null);
    const b = await createCashBook(o.orgId, { name: "Storno Bestand", accountNumber: acc }, "t", opts);
    const inn = await deposit(b.id, "2465-03-01", 5000);
    await spend(b.id, "2465-03-02", 4000);
    expect(await code(reverseCashEntry(o.orgId, { cashEntryId: inn.id, reason: "Einnahme zurücknehmen", idempotencyKey: key() }, "t", opts))).toBe("CASH_NEGATIVE");
  });

  it("Storno löst die Beleg-Verknüpfung", async () => {
    const receipt = await mkReceipt(o.orgId, 11900);
    const e = await add(entry(bookA, "2465-03-08", "OUT", 11900, "BUEROBEDARF", { receiptId: receipt }));
    expect(e.receiptId).toBe(receipt);
    expect(await dbInternal.incomingInvoice.findUniqueOrThrow({ where: { id: receipt }, select: { bookedEntryId: true, bookingMode: true } })).toEqual({ bookedEntryId: e.journalEntryId, bookingMode: "CASH" });
    await reverseCashEntry(o.orgId, { cashEntryId: e.id, reason: "Beleg war falsch", idempotencyKey: key() }, "t", opts);
    expect(await dbInternal.incomingInvoice.findUniqueOrThrow({ where: { id: receipt }, select: { bookedEntryId: true, bookingMode: true, bookedAt: true, bookedBy: true } })).toEqual({ bookedEntryId: null, bookingMode: null, bookedAt: null, bookedBy: null });
    expect(await dbInternal.changeLog.count({ where: { orgId: o.orgId, entity: "INCOMING_INVOICE", entityId: receipt, action: "UNLINK" } })).toBe(1);
  });
});

describe("Beleg verknüpfen (D6)", () => {
  it("Brutto muss dem Betrag entsprechen; ein Beleg nur einmal; fremder Beleg 404; Replay mit Beleg", async () => {
    const receipt = await mkReceipt(o.orgId, 5000);
    expect(await code(add(entry(bookA, "2465-03-09", "OUT", 4999, "BUEROBEDARF", { receiptId: receipt })))).toBe("RECEIPT_AMOUNT_MISMATCH");
    const raw = entry(bookA, "2465-03-09", "OUT", 5000, "BUEROBEDARF", { receiptId: receipt });
    const e = await add(raw);
    expect(await add(raw)).toMatchObject({ id: e.id, replayed: true, receiptId: receipt });
    expect(await code(add({ ...raw, idempotencyKey: key() }))).toBe("INCOMING_BOOKED");
    const foreign = await mkReceipt(other.orgId, 100);
    expect(await code(add(entry(bookA, "2465-03-09", "OUT", 100, "BUEROBEDARF", { receiptId: foreign })))).toBe("NOT_FOUND");
    const credit = await mkReceipt(o.orgId, 300, "CREDIT_NOTE");
    expect(await code(add(entry(bookA, "2465-03-09", "OUT", 300, "BUEROBEDARF", { receiptId: credit })))).toBe("VALIDATION");
    const rows = (await listCashBook(o.orgId, bookA, { year: 2465, month: 3 })).rows;
    expect(rows.find((r) => r.cashNumber === e.seq)?.receipt?.id).toBe(receipt);
  });

  it("ein abgelehnter Eintrag verbraucht weder Nummer noch Beleg", async () => {
    const receipt = await mkReceipt(o.orgId, 100);
    const before = await dbInternal.cashEntry.count({ where: { cashBookId: bookA } });
    expect(await code(add(entry(bookA, "2465-03-09", "IN", 100, "PRIVATEINLAGE", { receiptId: receipt })))).toBe("VALIDATION"); // Einnahme nur mit Gutschrift
    expect(await code(add(entry(bookA, "2465-03-09", "OUT", 99_999_999, "BUEROBEDARF", { receiptId: receipt })))).toBe("RECEIPT_AMOUNT_MISMATCH");
    expect(await dbInternal.cashEntry.count({ where: { cashBookId: bookA } })).toBe(before);
    expect((await dbInternal.incomingInvoice.findUniqueOrThrow({ where: { id: receipt }, select: { bookedEntryId: true } })).bookedEntryId).toBeNull();
  });
});

describe("Kassensturz", () => {
  it("ohne Differenz nur CashCount; mit Differenz nur mit Kategorie als COUNT_DIFF-Eintrag", async () => {
    await deposit(bookC, "2465-03-01", 20000);
    const none = await countCash(o.orgId, { cashBookId: bookC, date: "2465-03-02", countedCents: 20000, idempotencyKey: key() }, "t", opts);
    expect(none).toMatchObject({ bookBalanceCents: 20000, differenceCents: 0, differenceEntryId: null, replayed: false });
    expect(await dbInternal.cashCount.count({ where: { cashBookId: bookC } })).toBe(1);

    const short = { cashBookId: bookC, date: "2465-03-03", countedCents: 19000, idempotencyKey: key() };
    expect(await code(countCash(o.orgId, short, "t", opts))).toBe("CASH_DIFF_CATEGORY_REQUIRED");
    expect(await dbInternal.cashCount.count({ where: { cashBookId: bookC } })).toBe(1); // nichts hinterlassen
    const r = await countCash(o.orgId, { ...short, differenceCategoryKey: "PRIVATENTNAHME", note: "Zählung Muster" }, "t", opts);
    expect(r).toMatchObject({ bookBalanceCents: 20000, differenceCents: -1000, replayed: false });
    expect(r.differenceSeq).toBe(2);
    const diff = await dbInternal.cashEntry.findFirstOrThrow({ where: { id: r.differenceEntryId ?? "" }, select: { kind: true, direction: true, amountCents: true, categoryKey: true } });
    expect(diff).toEqual({ kind: "COUNT_DIFF", direction: "OUT", amountCents: 1000, categoryKey: "PRIVATENTNAHME" });
    expect(await accountBalance(o.orgId, 1020)).toBe(19000);

    const over = await countCash(o.orgId, { cashBookId: bookC, date: "2465-03-04", countedCents: 19500, differenceCategoryKey: "PRIVATEINLAGE", idempotencyKey: key() }, "t", opts);
    expect(over).toMatchObject({ differenceCents: 500 });
    expect(await dbInternal.cashEntry.findFirstOrThrow({ where: { id: over.differenceEntryId ?? "" }, select: { direction: true } })).toEqual({ direction: "IN" });
    // Differenz ohne passende Richtung der Kategorie
    expect(await code(countCash(o.orgId, { cashBookId: bookC, date: "2465-03-05", countedCents: 100, differenceCategoryKey: "PRIVATEINLAGE", idempotencyKey: key() }, "t", opts))).toBe("BANK_DIRECTION_MISMATCH");
  });

  it("Replay, Konflikt, Zukunft, fremde Kasse", async () => {
    const raw = { cashBookId: bookC, date: "2465-03-06", countedCents: 19500, idempotencyKey: key() };
    const first = await countCash(o.orgId, raw, "t", opts);
    expect(first.differenceCents).toBe(0);
    expect(await countCash(o.orgId, raw, "t", opts)).toMatchObject({ id: first.id, replayed: true });
    expect(await code(countCash(o.orgId, { ...raw, countedCents: 19400 }, "t", opts))).toBe("IDEMPOTENCY_CONFLICT");
    expect(await code(countCash(o.orgId, { ...raw, idempotencyKey: key(), date: "2465-07-01" }, "t", opts))).toBe("BOOKING_DATE_INVALID");
    expect(await code(countCash(other.orgId, { ...raw, idempotencyKey: key() }, "t", opts))).toBe("NOT_FOUND");
  });
});

describe("Kassendifferenz ohne Steuer", () => {
  it("Fehlbetrag auf Aufwandskategorie mit Vorsteuer und Mehrbetrag auf Erlöskategorie buchen ohne Steuer", async () => {
    const short = await countCash(o.orgId, { cashBookId: bookC, date: "2465-03-07", countedCents: 18310, differenceCategoryKey: "BUEROBEDARF", idempotencyKey: key() }, "t", opts);
    expect(short.differenceCents).toBe(-1190);
    const e1 = await dbInternal.cashEntry.findFirstOrThrow({ where: { id: short.differenceEntryId ?? "" }, select: { journalEntryId: true, taxCode: true } });
    expect(e1.taxCode).toBeNull();
    expect(await linesOf(e1.journalEntryId)).toEqual([[4930, "D", 1190], [1020, "C", 1190]]);
    const over = await countCash(o.orgId, { cashBookId: bookC, date: "2465-03-08", countedCents: 19500, differenceCategoryKey: "EINNAHME_19", idempotencyKey: key() }, "t", opts);
    expect(over.differenceCents).toBe(1190);
    const e2 = await dbInternal.cashEntry.findFirstOrThrow({ where: { id: over.differenceEntryId ?? "" }, select: { journalEntryId: true, taxCode: true } });
    expect(e2.taxCode).toBeNull();
    expect(await linesOf(e2.journalEntryId)).toEqual([[1020, "D", 1190], [8400, "C", 1190]]);
    const vat = await dbInternal.journalLine.findMany({ where: { entryId: { in: [e1.journalEntryId, e2.journalEntryId] }, OR: [{ taxCode: { not: null } }, { vatKz: { not: null } }] }, select: { id: true } });
    expect(vat).toEqual([]);
  });

  it("Differenz-Id kollidiert nicht mit einem Eintrag gleichen Schlüssels", async () => {
    const k = `kollision-${randomUUID()}`;
    await countCash(o.orgId, { cashBookId: bookC, date: "2465-03-09", countedCents: 19400, differenceCategoryKey: "PRIVATENTNAHME", idempotencyKey: k }, "t", opts);
    const r = await add(entry(bookC, "2465-03-09", "IN", 100, "PRIVATEINLAGE", { idempotencyKey: `diff:${k}` }));
    expect(r.replayed).toBe(false);
  });
});

describe("Storno am tatsächlichen Datum, Kassenkonto aus den Einstellungen, Altbuchungen", () => {
  it("Storno bei geschlossenem Monat wird am verschobenen Tag geprüft", async () => {
    const p = await mkBankAccountingOrg({ year: 2465, name: "Kassenbuch Verschoben" });
    const b = (await createCashBook(p.orgId, { name: "Kasse" }, "t", opts)).id;
    const inn = await add(entry(b, "2465-03-01", "IN", 5000, "PRIVATEINLAGE"), p);
    await add(entry(b, "2465-03-02", "OUT", 4000, "PRIVATENTNAHME"), p);
    await closeMonth(p.orgId, 2465, 3);
    await add(entry(b, "2465-04-01", "IN", 10000, "PRIVATEINLAGE"), p);
    const rev = await reverseCashEntry(p.orgId, { cashEntryId: inn.id, reason: "Storno nach Abschluss", idempotencyKey: key() }, "t", opts);
    expect(rev.date).toBe("2465-04-01");
    expect(await accountBalance(p.orgId, 1000)).toBe(6000);
  });

  it("Standard-Kassenbuch folgt dem Kassenkonto der Einstellungen; fehlt oder weicht es ab -> CASH_ACCOUNT_MISMATCH", async () => {
    const p = await mkBankAccountingOrg({ year: 2465, name: "Kassenbuch Einstellung" });
    await dbInternal.datevSettings.update({ where: { orgId: p.orgId }, data: { cashAccount: null }, select: { orgId: true } });
    expect(await code(createCashBook(p.orgId, { name: "Standard" }, "t", opts))).toBe("CASH_ACCOUNT_MISMATCH");
    await dbInternal.datevSettings.update({ where: { orgId: p.orgId }, data: { cashAccount: 1005 }, select: { orgId: true } });
    expect(await code(createCashBook(p.orgId, { name: "Standard", accountNumber: 1000 }, "t", opts))).toBe("CASH_ACCOUNT_MISMATCH");
    await dbInternal.datevSettings.update({ where: { orgId: p.orgId }, data: { cashAccount: 1000 }, select: { orgId: true } });
    expect((await createCashBook(p.orgId, { name: "Standard" }, "t", opts)).accountNumber).toBe(1000);
  });

  it("Storno einer Alt-Handbuchung auf dem Konto eines Kassenbuchs wird geprüft; nacktes Systemkonto bleibt frei", async () => {
    const p = await mkBankAccountingOrg({ year: 2465, name: "Kassenbuch Altbuchung" });
    const man = (extra: Record<string, unknown>) => createManualEntry(p.orgId, { date: "2465-03-01", text: "Alt", reason: "Testbegründung hier", idempotencyKey: key(), ...extra }, "t", opts);
    // ohne Kassenbuch ist das Systemkonto Kasse für Handbuchungen frei
    const old = await man({ mode: "CATEGORY", categoryKey: "PRIVATEINLAGE", flow: "IN", grossCents: 5000, moneyAccountNumber: 1000 });
    const b = (await createCashBook(p.orgId, { name: "Kasse" }, "t", opts)).id;
    await add(entry(b, "2465-03-02", "OUT", 3000, "PRIVATENTNAHME"), p);
    expect(await code(reverseJournalEntry(p.orgId, old.id, { reason: "Alt zurücknehmen Test" }, "t", opts))).toBe("CASH_NEGATIVE");
    expect(await accountBalance(p.orgId, 1000)).toBe(2000);
  });
});

describe("Handbuchung mit Kassenkonto", () => {
  const manual = (extra: Record<string, unknown>) =>
    createManualEntry(o.orgId, { date: "2465-03-10", text: "Handbuchung Muster", reason: "Testbegründung hier", idempotencyKey: key(), ...extra }, "tester", opts);

  it("Konto eines Kassenbuchs -> CASH_VIA_CASHBOOK (beide Arten, beide Seiten); andere Geldkonten frei", async () => {
    expect(await code(manual({ mode: "CATEGORY", categoryKey: "PRIVATENTNAHME", flow: "OUT", grossCents: 100, moneyAccountNumber: 1000 }))).toBe("CASH_VIA_CASHBOOK");
    expect(await code(manual({ mode: "ACCOUNTS", debitAccount: 1000, creditAccount: 1200, amountCents: 100 }))).toBe("CASH_VIA_CASHBOOK");
    expect(await code(manual({ mode: "ACCOUNTS", debitAccount: 1200, creditAccount: 1010, amountCents: 100 }))).toBe("CASH_VIA_CASHBOOK");
    expect(await code(manual({ mode: "CATEGORY", categoryKey: "PRIVATENTNAHME", flow: "OUT", grossCents: 100, moneyAccountNumber: o.bank }))).toBe("OK");
  });
});

describe("Kette", () => {
  it("ChangeLog-Kette gültig; Protokoll ohne Texte", async () => {
    expect((await verifyOrgChain(o.orgId, "UI")).valid).toBe(true);
    const log = await dbInternal.changeLog.findMany({ where: { orgId: o.orgId, entity: "CASH_ENTRY", action: "CREATE" }, select: { diffJson: true } });
    expect(log.length).toBeGreaterThan(3);
    expect(log.every((l) => !String(l.diffJson).includes("Kassenbuchung Muster"))).toBe(true);
  });
});
