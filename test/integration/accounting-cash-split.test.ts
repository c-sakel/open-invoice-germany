/**
 * Kassenbuch auf mehrere Kategorien und Steuersaetze aufteilen, in einem Schritt einrichten, fotografierten Beleg anhaengen,
 * drucken (PDF) und als Tabelle (CSV) ausgeben. Testjahr 2466.
 */
import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { addCashEntryCore, loadCashReceiptCore, startCashCore } from "@/components/accounting/bank-cash-core";
import { AccountingError } from "@/domain/accounting/errors";
import { addCashEntry, reverseCashEntry } from "@/domain/accounting/cash/entry";
import { cashBookCsv, loadCashExport, renderCashBookPdf } from "@/domain/accounting/cash/export";
import { listCashBook, listCashBooks } from "@/domain/accounting/cash/read";
import { CASH_DETAIL } from "@/domain/accounting/cash/texts";
import { verifyOrgChain } from "@/domain/audit/verify-chain";
import { NotFoundError } from "@/domain/errors";
import { dbInternal } from "@/lib/db";
import { linesOf, mkBankAccountingOrg, type BankAccountingOrg } from "../helpers/bank-accounting";

const NOW = new Date("2466-06-01T08:00:00.000Z");
const opts = { now: NOW };
const key = () => `k-${randomUUID()}`;

let o: BankAccountingOrg;
let other: BankAccountingOrg;
let book: string;

const base = (extra: Record<string, unknown>) => ({ cashBookId: book, date: "2466-05-10", direction: "OUT", amountCents: 3_000, text: "Baumarkt und Bäcker", idempotencyKey: key(), ...extra });
const add = (raw: unknown) => addCashEntry(o.orgId, raw, "tester", opts);
const failure = async (p: Promise<unknown>): Promise<AccountingError> => {
  try {
    await p;
  } catch (e) {
    if (e instanceof AccountingError) return e;
    throw e;
  }
  throw new Error("kein Fehler");
};

const PARTS = [
  { categoryKey: "BUEROBEDARF", taxCode: "VST19", amountCents: 2_380 },
  { categoryKey: "BUEROBEDARF", taxCode: "VST7", amountCents: 620 },
];

/** Beleg ohne lesbare Angaben (Foto) oder mit Betrag. */
async function mkReceipt(orgId: string, grossCents: number | null): Promise<string> {
  const r = await dbInternal.incomingInvoice.create({
    data: {
      orgId,
      receivedAt: NOW,
      channel: "UPLOAD",
      originalFileName: "foto.jpg",
      originalMime: "image/jpeg",
      originalSize: 1,
      originalSha256: randomUUID().replace(/-/g, "").padEnd(64, "a"),
      originalPath: "x/foto.jpg",
      kind: "OTHER",
      createdBy: "t",
      docType: "RECEIPT",
      status: "NEW",
      ...(grossCents === null ? {} : { grossCents, currency: "EUR", issueDate: new Date("2466-05-10T00:00:00.000Z"), number: "Q-1", supplierName: "Muster Baumarkt" }),
    },
    select: { id: true },
  });
  return r.id;
}

beforeAll(async () => {
  o = await mkBankAccountingOrg({ year: 2466, name: "Kasse Teile" });
  other = await mkBankAccountingOrg({ year: 2466, name: "Kasse Fremd" });
}, 120_000);

describe("Einrichtung in einem Schritt", () => {
  it("legt Kassenbuch und Anfangsbestand an; eine Wiederholung trägt nichts doppelt ein", async () => {
    const input = { name: "Kasse", openingCents: 15_000, source: "BANK", idempotencyKey: key() };
    const first = await startCashCore(o.orgId, "tester", input, opts);
    expect(first).toMatchObject({ ok: true, data: { opening: "DONE" } });
    if (!first.ok) throw new Error(first.error);
    book = first.data.id;
    expect(await startCashCore(o.orgId, "tester", input, opts)).toEqual(first);
    const books = await listCashBooks(o.orgId);
    expect(books).toHaveLength(1);
    expect(books[0]!.balanceCents).toBe(15_000);
    const view = await listCashBook(o.orgId, book, { year: 2466, month: 6 });
    expect(view.rows).toHaveLength(1);
    expect(view.rows[0]!.parts.map((p) => p.categoryKey)).toEqual(["UMBUCHUNG"]);
  });

  it("leere Kasse: kein Eintrag; fehlender Betrag wird abgelehnt", async () => {
    expect(await startCashCore(other.orgId, "tester", { name: "Kasse", openingCents: -1, idempotencyKey: key() }, opts)).toMatchObject({ ok: false });
    const r = await startCashCore(other.orgId, "tester", { name: "Kasse", openingCents: 0, idempotencyKey: key() }, opts);
    expect(r).toMatchObject({ ok: true, data: { opening: "DONE" } });
    expect(await dbInternal.cashEntry.count({ where: { orgId: other.orgId } })).toBe(0);
  });
});

describe("Aufteilen", () => {
  it("bucht jeden Teil mit eigener Steuer, das Geld in einer Zeile", async () => {
    await add({ cashBookId: book, date: "2466-05-01", direction: "IN", amountCents: 20_000, categoryKey: "PRIVATEINLAGE", text: "Einlage", idempotencyKey: key() });
    const r = await add(base({ parts: PARTS }));
    const entry = await dbInternal.cashEntry.findUniqueOrThrow({ where: { id: r.id } });
    const lines = await linesOf(entry.journalEntryId);
    expect(lines.reduce((s, [, side, cents]) => s + (side === "D" ? cents : -cents), 0)).toBe(0);
    expect(lines.filter(([, side]) => side === "C").map(([, , cents]) => cents)).toEqual([3_000]);
    // 23,80 brutto = 20,00 + 3,80; 6,20 brutto = 5,79 + 0,41
    expect(lines.filter(([, side]) => side === "D").map(([, , cents]) => cents).sort((a, b) => b - a)).toEqual([2_000, 579, 380, 41]);
    const row = (await listCashBook(o.orgId, book, { year: 2466, month: 5 })).rows.find((x) => x.cashNumber === r.seq)!;
    expect(row.parts.map((p) => [p.taxCode, p.amountCents])).toEqual([
      ["VST19", 2_380],
      ["VST7", 620],
    ]);
  });

  it("Summe, doppelte Angaben und einzelne Teile werden abgelehnt", async () => {
    const wrong = await failure(add(base({ parts: PARTS, amountCents: 3_001 })));
    expect([wrong.code, wrong.details]).toEqual(["VALIDATION", [CASH_DETAIL.PARTS_SUM]]);
    expect((await failure(add(base({ parts: PARTS, categoryKey: "BUEROBEDARF" })))).code).toBe("VALIDATION");
    expect((await failure(add(base({})))).code).toBe("VALIDATION");
    await expect(add(base({ parts: PARTS.slice(0, 1), amountCents: 2_380 }))).rejects.toThrow();
  });

  it("gleicher Schlüssel: Wiederholung liefert den Eintrag, andere Aufteilung ist ein Konflikt", async () => {
    const input = base({ parts: PARTS });
    const first = await add(input);
    expect(await add(input)).toMatchObject({ id: first.id, replayed: true });
    const changed = { ...input, parts: [{ ...PARTS[0]!, amountCents: 2_000 }, { ...PARTS[1]!, amountCents: 1_000 }] };
    expect((await failure(add(changed))).code).toBe("IDEMPOTENCY_CONFLICT");
  });

  it("Storno dreht alle Teile um; die Kette bleibt heil", async () => {
    const r = await add(base({ parts: PARTS }));
    const before = (await listCashBooks(o.orgId))[0]!.balanceCents;
    const back = await reverseCashEntry(o.orgId, { cashEntryId: r.id, reason: "Falscher Betrag erfasst", idempotencyKey: key() }, "tester", opts);
    expect((await listCashBooks(o.orgId))[0]!.balanceCents).toBe(before + 3_000);
    const view = [...(await listCashBook(o.orgId, book, { year: 2466, month: 5 })).rows, ...(await listCashBook(o.orgId, book, { year: 2466, month: 6 })).rows];
    expect(view.find((x) => x.cashNumber === back.seq)).toMatchObject({ reversesNumber: r.seq, inCents: 3_000 });
    expect((await verifyOrgChain(o.orgId, "UI")).valid).toBe(true);
  });
});

describe("Beleg fotografieren", () => {
  it("Foto ohne Angaben: Geschäft, Tag und Betrag kommen aus dem Eintrag, der Beleg hängt danach daran", async () => {
    const receiptId = await mkReceipt(o.orgId, null);
    expect(await loadCashReceiptCore(o.orgId, receiptId)).toMatchObject({ ok: true, data: { grossCents: null, booked: false } });
    const r = await addCashEntryCore(o.orgId, "tester", { ...base({ categoryKey: "BUEROBEDARF" }), receiptId, receiptInfo: { supplierName: "Muster Baumarkt" } }, opts);
    expect(r).toMatchObject({ ok: true });
    expect(r.ok && r.data.receiptProblem).toBeFalsy();
    const row = (await listCashBook(o.orgId, book, { year: 2466, month: 5 })).rows.at(-1)!;
    expect(row.receipt?.id).toBe(receiptId);
    expect(await loadCashReceiptCore(o.orgId, receiptId)).toMatchObject({ ok: true, data: { grossCents: 3_000, supplierName: "Muster Baumarkt", booked: true } });
  });

  it("fehlt der Name, ist trotzdem eingetragen und der Hinweis sagt es", async () => {
    const receiptId = await mkReceipt(o.orgId, null);
    const r = await addCashEntryCore(o.orgId, "tester", { ...base({ categoryKey: "BUEROBEDARF" }), receiptId }, opts);
    expect(r.ok && r.data.receiptProblem).toMatch(/Name des Geschäfts fehlt/);
  });

  it("fremder Beleg ist nicht lesbar und nicht verwendbar", async () => {
    const receiptId = await mkReceipt(other.orgId, 3_000);
    expect(await loadCashReceiptCore(o.orgId, receiptId)).toMatchObject({ ok: false });
    expect(await addCashEntryCore(o.orgId, "tester", { ...base({ categoryKey: "BUEROBEDARF" }), receiptId }, opts)).toMatchObject({ ok: false });
  });
});

describe("Drucken und Tabelle", () => {
  it("CSV mit Kategorien, Steuersätzen und Bestand", async () => {
    const csv = cashBookCsv(await loadCashExport(o.orgId, book, { year: 2466, month: 5 }, NOW));
    const lines = csv.trim().split(/\r?\n/);
    expect(lines[0]).toContain("Bestand");
    expect(lines.find((l) => l.includes("Baumarkt"))).toMatch(/23,80.*6,20.*19 %, 7 %/);
  });

  it("PDF für Monat und Jahr; das Jahr endet beim laufenden Monat", async () => {
    const month = await renderCashBookPdf(await loadCashExport(o.orgId, book, { year: 2466, month: 5 }, NOW));
    expect(Buffer.from(month).subarray(0, 5).toString()).toBe("%PDF-");
    const year = await loadCashExport(o.orgId, book, { year: 2466 }, NOW);
    expect(year.months).toHaveLength(6);
    expect(Buffer.from(await renderCashBookPdf(year)).subarray(0, 5).toString()).toBe("%PDF-");
  });

  it("fremdes Kassenbuch ist nicht gefunden", async () => {
    await expect(loadCashExport(other.orgId, book, { year: 2466, month: 5 }, NOW)).rejects.toBeInstanceOf(NotFoundError);
  });
});
