/**
 * Angaben speichern und buchen in einem Aufruf: ohne Auffälligkeit direkt, sonst erst nach Bestätigung; gespeicherte Angaben
 * bleiben bei einem Fehler stehen; Rücknahme mit und ohne Bankzahlung. Testjahr 2447, erfundene Werte.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { dbInternal } from "@/lib/db";
import { bookReceiptCore, loadBookedNotice, previewReceiptCore, saveReceiptCore, undoReceiptBookingCore } from "@/components/incoming/incoming-book-core";
import { loadIncomingPanelCore } from "@/components/incoming/incoming-accounting-core";
import { nextUnrecorded } from "@/components/incoming/incoming-nav";
import { mkIncoming, type MkIncomingOptions } from "../helpers/accounting-incoming";
import { closeMonth, mkAccountingTx, mkBankAccountingOrg, txState, type BankAccountingOrg } from "../helpers/bank-accounting";

const YEAR = 2447;
const NOW = new Date(`${YEAR}-06-01T08:00:00.000Z`);
const OPTS = { now: NOW };
const previousSecret = process.env.AUTH_SECRET;
let o: BankAccountingOrg;
let n = 0;

const receipt = (over: Partial<MkIncomingOptions> = {}, orgId = o.orgId) => mkIncoming(orgId, { issueDate: null, grossCents: null, number: null, currency: null, supplierName: null, ...over });
const manual = (over: Record<string, unknown> = {}) => ({ supplierName: "Bürohaus Muster", supplierVatId: "DE111111125", number: `BM-${(n += 1)}`, issueDate: `${YEAR}-03-${String((n % 28) + 1).padStart(2, "0")}`, grossCents: 11_900, currency: "EUR", ...over });
const lines = (grossCents: number, categoryKey = "BUEROBEDARF") => ({ lines: [{ categoryKey, netCents: Math.round(grossCents / 1.19), taxCode: "VST19" }] });
const book = (id: string, m: Record<string, unknown> | undefined, over: Record<string, unknown> = {}, orgId = o.orgId) =>
  bookReceiptCore(orgId, "u1", id, { ...(m ? { manual: m } : {}), allocation: lines(Number(m?.grossCents ?? 11_900)), booking: { mode: "OPEN" }, ...over }, OPTS);
const codes = (r: Awaited<ReturnType<typeof book>>) => (!r.ok && r.concerns ? r.concerns.map((c) => c.code) : r.ok ? "GEBUCHT" : r.error);
const row = (id: string) => dbInternal.incomingInvoice.findUniqueOrThrow({ where: { id }, select: { manualJson: true, bookedEntryId: true, bookingMode: true } });
const ALL = ["DUPLICATE", "NEW_SUPPLIER", "IBAN_CHANGED", "SUGGESTION_UNSURE", "EXTRACTION_UNSURE", "AMOUNT_DIFFERS", "UNUSUAL_AMOUNT", "TAX_CHECK", "PAYMENT_LINK", "PAYMENT_FOUND"];

async function extraction(id: string, over: Record<string, unknown> = {}, status = "OK"): Promise<void> {
  const empty = { supplierName: null, supplierVatId: null, number: null, issueDate: null, dueDate: null, currency: null, grossCents: null, netCents: null, taxCents: null, taxes: [], iban: null, docType: null };
  await dbInternal.incomingExtraction.create({ data: { orgId: o.orgId, incomingInvoiceId: id, source: "PDF_TEXT", status, trigger: "AUTO", createdBy: "test", suggestionJson: JSON.stringify({ ...empty, ...over }) }, select: { id: true } });
}

beforeAll(async () => {
  process.env.AUTH_SECRET = previousSecret ?? "test-auth-secret-mindestens-16-zeichen";
  o = await mkBankAccountingOrg({ year: YEAR, name: "Ein Schritt" });
  // Bekannter Lieferant: zwei Belege, einmal bestätigt gebucht.
  for (let i = 0; i < 2; i++) expect(codes(await book(await receipt(), manual(), { confirmed: ALL }))).toBe("GEBUCHT");
}, 120_000);
afterAll(() => {
  if (previousSecret === undefined) delete process.env.AUTH_SECRET;
  else process.env.AUTH_SECRET = previousSecret;
});

describe("direkt buchen", () => {
  it("bekannter Lieferant, gleiche Kontierung: ein Aufruf speichert die Angaben und bucht", async () => {
    const id = await receipt();
    const m = manual();
    expect(codes(await book(id, m))).toBe("GEBUCHT");
    const after = await row(id);
    expect(JSON.parse(after.manualJson!)).toMatchObject(m);
    expect(after.bookingMode).toBe("OPEN");
    // Zweiter Klick: keine zweite Buchung.
    const again = await book(id, m, { confirmed: ALL });
    expect(again.ok).toBe(false);
    expect((await row(id)).bookedEntryId).toBe(after.bookedEntryId);
  });

  it("vor dem Speichern: Vorschlag und Bankzahlung zu den Angaben im Formular, geschrieben wird nichts", async () => {
    const id = await receipt();
    const m = manual({ number: "VS-900", issueDate: `${YEAR}-03-10`, grossCents: 45_67 });
    const tx = await mkAccountingTx(o, { amountCents: 45_67, day: `${YEAR}-03-14`, direction: "DBIT", remittance: "VS-900" });
    const r = await previewReceiptCore(o.orgId, id, m);
    expect(r).toMatchObject({ ok: true, data: { dto: { view: { header: { grossCents: 45_67 }, suggestion: [{ categoryKey: "BUEROBEDARF", taxCode: "VST19" }], suggestionCheck: { sure: true, supplierKnown: true } } }, payments: { preselected: tx } } });
    expect((await row(id)).manualJson).toBeNull();
    // Ohne die Angaben gibt es weder das eine noch das andere.
    expect((await loadIncomingPanelCore(o.orgId, id, OPTS))?.view.suggestion).toEqual([]);

    // Kennt das Formular die Zahlung noch nicht, wird nach ihr gefragt statt „offen“ zu buchen.
    const asked = await book(id, m);
    expect(codes(asked)).toEqual(["PAYMENT_FOUND"]);
    expect(!asked.ok && asked.concerns ? asked.payments?.preselected : null).toBe(tx);
    const payment = { transactionId: tx, amountCents: 45_67, skontoCents: 0, expectedAllocatedCents: 0, idempotencyKey: randomUUID() };
    expect(codes(await book(id, m, { payment }))).toEqual(["PAYMENT_LINK"]);
    expect(codes(await book(id, m, { payment, confirmed: ["PAYMENT_LINK"] }))).toBe("GEBUCHT");
    expect(await loadBookedNotice(o.orgId, id)).toMatchObject({ linked: true });

    // Rückgängig nimmt Buchung und Verknüpfung zurück.
    expect(await undoReceiptBookingCore(o.orgId, "u1", id, OPTS)).toEqual({ ok: true, data: null });
    expect((await row(id)).bookedEntryId).toBeNull();
    expect((await txState(tx))?.status).toBe("OPEN");
  });
});

describe("Auffälligkeiten", () => {
  const ask = async (m: Record<string, unknown>, over: Record<string, unknown> = {}, before?: (id: string) => Promise<void>) => {
    const id = await receipt();
    await before?.(id);
    const r = await book(id, m, over);
    // Die Angaben sind gespeichert, gebucht ist nichts.
    if (!r.ok) expect(await row(id)).toMatchObject({ manualJson: expect.stringContaining(String(m.supplierName)), bookedEntryId: null });
    return codes(r);
  };

  it("neuer Lieferant und unsicherer Vorschlag", async () => {
    expect(await ask(manual({ supplierName: "Neu und Unbekannt", supplierVatId: undefined }))).toEqual(["NEW_SUPPLIER", "SUGGESTION_UNSURE"]);
  });

  it("Dublette: gleiche Nummer; ohne Nummer gleicher Tag und Betrag", async () => {
    const m = manual();
    expect(await ask(m)).toBe("GEBUCHT");
    // Andere Nummer am selben Tag zum selben Preis ist kein doppelter Beleg.
    expect(await ask({ ...m, number: "ANDERE-1" })).toBe("GEBUCHT");
    expect(await ask({ ...m, issueDate: `${YEAR}-04-01` })).toEqual(["DUPLICATE"]);
    expect(await ask({ ...m, number: undefined })).toEqual(["DUPLICATE"]);
    expect(await ask({ ...m, number: undefined, issueDate: `${YEAR}-04-11` })).toBe("GEBUCHT");
  });

  it("ungewöhnliche Höhe, andere IBAN, abweichender Betrag, unsichere Erkennung", async () => {
    expect(await ask(manual({ grossCents: 119_000 }))).toEqual(["UNUSUAL_AMOUNT"]);
    expect(await ask(manual({ iban: "DE89370400440532013000", ibanConfirmed: true }))).toBe("GEBUCHT");
    expect(await ask(manual({ iban: "DE02120300000000202051", ibanConfirmed: false }))).toEqual(["IBAN_CHANGED"]);
    expect(await ask(manual(), {}, (id) => extraction(id, { grossCents: 19_900 }))).toEqual(["AMOUNT_DIFFERS"]);
    expect(await ask(manual(), {}, (id) => extraction(id, { supplierName: "Bürohaus Muster" }, "IMPLAUSIBLE"))).toEqual(["EXTRACTION_UNSURE"]);
    expect(await ask(manual(), {}, (id) => extraction(id, { grossCents: 11_900 }))).toBe("GEBUCHT");
  });

  it("Bewirtung ohne 70/30-Teilung wird genannt", async () => {
    expect(await ask(manual(), { allocation: lines(11_900, "BEWIRTUNG_ABZ") })).toEqual(["TAX_CHECK"]);
  });
});

describe("Fehler und Rücknahme", () => {
  it("scheitert das Buchen, bleiben die Angaben und die Meldung sagt es", async () => {
    const p = await mkBankAccountingOrg({ year: YEAR, name: "Ein Schritt zu" });
    const id = await receipt({}, p.orgId);
    await closeMonth(p.orgId, YEAR, 3);
    const wrong = await book(id, manual(), { allocation: lines(5_000), confirmed: ALL }, p.orgId);
    expect(wrong).toMatchObject({ ok: false, saved: true });
    expect(codes(wrong)).toMatch(/gebucht wurde nichts/);
    expect(await row(id)).toMatchObject({ manualJson: expect.any(String), bookedEntryId: null });
    // Ungültige Angaben: Es wird gar nichts gespeichert.
    const other = await receipt({}, p.orgId);
    expect(codes(await book(other, manual({ number: undefined, grossCents: 25_001 }), {}, p.orgId))).toMatch(/über 250 €/);
    expect((await row(other)).manualJson).toBeNull();
  }, 60_000);

  it("Rückgängig storniert; danach ist der Beleg wieder offen und die Meldung verschwindet", async () => {
    const id = await receipt();
    expect(codes(await book(id, manual()))).toBe("GEBUCHT");
    const entry = (await row(id)).bookedEntryId!;
    expect(await loadBookedNotice(o.orgId, id)).toMatchObject({ id, label: expect.stringMatching(/^Bürohaus Muster, 119,00/), linked: false });
    expect(await undoReceiptBookingCore(o.orgId, "u1", id, OPTS)).toEqual({ ok: true, data: null });
    expect(await row(id)).toMatchObject({ bookedEntryId: null, manualJson: expect.any(String) });
    // Journal bleibt vollständig: Storno statt Löschen.
    expect(await dbInternal.journalEntry.count({ where: { orgId: o.orgId, OR: [{ id: entry }, { reversesEntryId: entry }] } })).toBe(2);
    expect(await loadBookedNotice(o.orgId, id)).toBeNull();
    expect((await undoReceiptBookingCore(o.orgId, "u1", id, OPTS)).ok).toBe(false);
  });

  it("nur speichern: Angaben auch ohne Kontierung; fremde Firma kommt an nichts heran", async () => {
    const id = await receipt();
    expect(await saveReceiptCore(o.orgId, "u1", id, { manual: manual() }, OPTS)).toEqual({ ok: true, data: { allocated: false } });
    expect(await saveReceiptCore(o.orgId, "u1", id, { allocation: lines(11_900) }, OPTS)).toEqual({ ok: true, data: { allocated: true } });
    const foreign = await mkBankAccountingOrg({ year: YEAR, name: "Ein Schritt fremd" });
    const before = await row(id);
    expect((await book(id, manual({ supplierName: "Fremd" }), { confirmed: ALL }, foreign.orgId)).ok).toBe(false);
    expect((await previewReceiptCore(foreign.orgId, id, manual())).ok).toBe(false);
    expect((await undoReceiptBookingCore(foreign.orgId, "u1", id, OPTS)).ok).toBe(false);
    expect(await loadBookedNotice(foreign.orgId, id)).toBeNull();
    expect(await row(id)).toEqual(before);
  }, 60_000);
});

it("Buchhaltung aus: der nächste Beleg ohne Angaben, am Ende von vorn", async () => {
  const p = await mkBankAccountingOrg({ year: YEAR, name: "Ein Schritt ohne Buchhaltung" });
  const mk = async (day: number, over: Partial<MkIncomingOptions> = {}) => {
    const id = await receipt(over, p.orgId);
    const receivedAt = new Date(Date.UTC(YEAR, 4, day));
    await dbInternal.incomingInvoice.update({ where: { id }, data: { receivedAt }, select: { id: true } });
    return { id, receivedAt };
  };
  const [a, , c] = [await mk(1), await mk(2, { manualJson: JSON.stringify(manual()) }), await mk(3)];
  await mk(4, { docType: "OTHER" });
  expect(await nextUnrecorded(p.orgId, c)).toBe(a.id);
  expect(await nextUnrecorded(p.orgId, a)).toBe(c.id);
}, 60_000);
