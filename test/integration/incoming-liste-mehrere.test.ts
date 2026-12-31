/**
 * Belegliste: Vorschläge je Zeile und Aktionen für mehrere Belege. „Sichere buchen“ bucht nur ohne Auffälligkeit und lässt
 * alles andere unverändert; jeder Beleg hat sein eigenes Ergebnis. Testjahr 2448, erfundene Werte.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { dbInternal } from "@/lib/db";
import { bookReceiptCore } from "@/components/incoming/incoming-book-core";
import { bookSureCore, markPaidCore, setCategoryCore } from "@/components/incoming/incoming-bulk-core";
import { lastPaymentAccount, loadCategorySuggestions, loadListExtras, type ListRowInput } from "@/components/incoming/incoming-list-core";
import { mkIncoming, systemAccount, type MkIncomingOptions } from "../helpers/accounting-incoming";
import { mkAccountingTx, mkBankAccountingOrg, type BankAccountingOrg } from "../helpers/bank-accounting";

const YEAR = 2448;
const NOW = new Date(`${YEAR}-06-01T08:00:00.000Z`);
const OPTS = { now: NOW };
const previousSecret = process.env.AUTH_SECRET;
let o: BankAccountingOrg;
let n = 0;

const read = (over: Record<string, unknown> = {}) => {
  n += 1;
  return { supplierName: "Bürohaus Muster", supplierVatId: "DE111111125", number: `L-${n}`, issueDate: `${YEAR}-03-${String((n % 28) + 1).padStart(2, "0")}`, currency: "EUR", grossCents: 11_900, ...over };
};
async function receipt(fields: Record<string, unknown> | null, over: Partial<MkIncomingOptions> = {}, status = "OK", source = "PDF_TEXT"): Promise<string> {
  const id = await mkIncoming(o.orgId, { issueDate: null, grossCents: null, number: null, currency: null, supplierName: null, ...over });
  if (fields) {
    const empty = { supplierName: null, supplierVatId: null, number: null, issueDate: null, dueDate: null, currency: null, grossCents: null, netCents: null, taxCents: null, taxes: [], iban: null, docType: null };
    await dbInternal.incomingExtraction.create({ data: { orgId: o.orgId, incomingInvoiceId: id, source, status, trigger: "AUTO", createdBy: "test", suggestionJson: JSON.stringify({ ...empty, ...fields }) }, select: { id: true } });
  }
  return id;
}
const row = (id: string) => dbInternal.incomingInvoice.findUniqueOrThrow({ where: { id }, select: { manualJson: true, bookedEntryId: true, status: true } });
const input = (id: string, over: Partial<ListRowInput> = {}): ListRowInput => ({ id, kind: "OTHER", docType: "INVOICE", status: "NEW", hasManual: false, duplicate: false, booked: false, accounting: true, ...over });
const results = (r: Awaited<ReturnType<typeof bookSureCore>>) => (r.ok ? r.data.map((i) => [i.id, i.ok]) : r.error);
const textOf = (r: Awaited<ReturnType<typeof bookSureCore>>, id: string) => (r.ok ? r.data.find((i) => i.id === id)?.text : r.error);

beforeAll(async () => {
  process.env.AUTH_SECRET = previousSecret ?? "test-auth-secret-mindestens-16-zeichen";
  o = await mkBankAccountingOrg({ year: YEAR, name: "Liste mehrere" });
  for (let i = 0; i < 2; i++) {
    const r = await bookReceiptCore(o.orgId, "u1", await receipt(null), { manual: read(), allocation: { lines: [{ categoryKey: "BUEROBEDARF", netCents: 10_000, taxCode: "VST19" }] }, booking: { mode: "OPEN" }, confirmed: ["NEW_SUPPLIER", "SUGGESTION_UNSURE"] }, OPTS);
    expect(r.ok).toBe(true);
  }
}, 120_000);
afterAll(() => {
  if (previousSecret === undefined) delete process.env.AUTH_SECRET;
  else process.env.AUTH_SECRET = previousSecret;
});

describe("Vorschläge in der Liste", () => {
  it("Erkanntes und Kategorie als Vorschlag, gespeichert wird nichts; gebuchte Belege nennen den offenen Betrag", async () => {
    const id = await receipt(read({ number: "V-1", grossCents: 4_760 }));
    const unknown = await receipt(null);
    const booked = await dbInternal.incomingInvoice.findFirstOrThrow({ where: { orgId: o.orgId, bookedEntryId: { not: null } }, select: { id: true } });
    const rows = [input(id), input(unknown), input(booked.id, { hasManual: true, booked: true })];
    const extras = await loadListExtras(o.orgId, rows);
    expect(extras.rows[id]).toEqual({ suggested: { supplierName: "Bürohaus Muster", number: "V-1", grossCents: 4_760, currency: "EUR" }, category: null, openCents: null });
    expect(extras.rows[unknown]).toEqual({ suggested: null, category: null, openCents: null });
    expect(extras.rows[booked.id]).toMatchObject({ category: "Bürobedarf", openCents: 11_900 });
    const suggestions = await loadCategorySuggestions(o.orgId, rows, extras);
    expect(suggestions).toEqual({ [id]: { name: "Bürobedarf", sure: true } });
    expect((await row(id)).manualJson).toBeNull();
  });
});

describe("Sichere buchen", () => {
  it("bucht nur Belege ohne Auffälligkeit, alle anderen bleiben unverändert und nennen den Grund", async () => {
    const good = await receipt(read());
    const missing = await receipt(null);
    const stranger = await receipt(read({ supplierName: "Ganz Neu", supplierVatId: null }));
    const high = await receipt(read({ grossCents: 99_900 }));
    const shaky = await receipt(read(), {}, "IMPLAUSIBLE");
    const linked = await receipt(read({ number: "ZL-5512", grossCents: 7_140, issueDate: `${YEAR}-04-18` }));
    await mkAccountingTx(o, { amountCents: 7_140, day: `${YEAR}-04-20`, direction: "DBIT", remittance: "Rechnung ZL-5512" });
    const all = [good, missing, stranger, high, shaky, linked, "gibt-es-nicht"];
    const r = await bookSureCore(o.orgId, "u1", [...all, good], OPTS);
    expect(results(r)).toEqual(all.map((id) => [id, id === good]));
    expect(textOf(r, good)).toMatch(/^Gebucht \(Nr\. \d+\/2448\)\.$/);
    expect(textOf(r, missing)).toMatch(/fehlen Angaben/);
    expect(r.ok && r.data.find((i) => i.id === stranger)?.label).toBe("Ganz Neu"); // erkannter Name statt Dateiname
    expect(textOf(r, stranger)).toMatch(/Vorschlag ist unsicher/);
    expect(textOf(r, high)).toMatch(/ungewöhnlich hoch/);
    expect(textOf(r, shaky)).toMatch(/Nicht sicher erkannt/);
    expect(textOf(r, linked)).toMatch(/passende Bankzahlung/);
    for (const id of [missing, stranger, high, shaky, linked]) expect(await row(id)).toMatchObject({ manualJson: null, bookedEntryId: null });
    expect(JSON.parse((await row(good)).manualJson!)).toMatchObject({ grossCents: 11_900 });
    expect(results(await bookSureCore(o.orgId, "u1", [good], OPTS))).toEqual([[good, false]]);
  });

  it("Quittung ohne bekannten Zahlweg bleibt liegen; Eingaben werden geprüft; fremde Firma bucht nichts", async () => {
    const other = await mkBankAccountingOrg({ year: YEAR, name: "Liste fremd" });
    const id = await receipt(read());
    expect(results(await bookSureCore(other.orgId, "u1", [id], OPTS))).toEqual([[id, false]]);
    expect((await row(id)).bookedEntryId).toBeNull();
    expect((await bookSureCore(o.orgId, "u1", [], OPTS)).ok).toBe(false);
    expect((await bookSureCore(o.orgId, "u1", Array.from({ length: 51 }, (_, i) => `x${i}`), OPTS)).ok).toBe(false);
  }, 60_000);
});

describe("Kategorie setzen", () => {
  it("speichert die Kontierung über den Belegbetrag, ohne zu buchen; Aufteilungen und Gebuchtes bleiben", async () => {
    const a = await receipt(read({ grossCents: 5_950 }));
    const split = await receipt(read());
    await dbInternal.incomingAllocation.createMany({ data: [1, 2].map((lineNo) => ({ orgId: o.orgId, incomingInvoiceId: split, lineNo, categoryKey: "BUEROBEDARF", netCents: 5_000, taxCode: "VST19", taxCents: 950, source: "MANUAL", updatedBy: "u1" })) });
    const r = await setCategoryCore(o.orgId, "u1", { ids: [a, split], categoryKey: "SOFTWARE" }, OPTS);
    expect(results(r)).toEqual([[a, true], [split, false]]);
    expect(await dbInternal.incomingAllocation.findMany({ where: { incomingInvoiceId: a }, select: { categoryKey: true, netCents: true, taxCents: true } })).toEqual([{ categoryKey: "SOFTWARE", netCents: 5_000, taxCents: 950 }]);
    expect(await row(a)).toMatchObject({ manualJson: null, bookedEntryId: null });
    // Selbst gesetzte Kategorie und bekannter Lieferant: jetzt sicher.
    expect(results(await bookSureCore(o.orgId, "u1", [a], OPTS))).toEqual([[a, true]]);
    expect(textOf(await setCategoryCore(o.orgId, "u1", { ids: [a], categoryKey: "BUEROBEDARF" }, OPTS), a)).toBe("Ist schon gebucht.");
  });

  it("Bewirtung wird 70/30 geteilt", async () => {
    const id = await receipt(read());
    expect(results(await setCategoryCore(o.orgId, "u1", { ids: [id], categoryKey: "BEWIRTUNG_ABZ" }, OPTS))).toEqual([[id, true]]);
    expect(await dbInternal.incomingAllocation.findMany({ where: { incomingInvoiceId: id }, orderBy: { lineNo: "asc" }, select: { categoryKey: true, netCents: true } })).toEqual([
      { categoryKey: "BEWIRTUNG_ABZ", netCents: 7_000 },
      { categoryKey: "BEWIRTUNG_NICHT_ABZ", netCents: 3_000 },
    ]);
  });
});

describe("Als bezahlt markieren", () => {
  const items = (...ids: string[]) => ids.map((id) => ({ id, idempotencyKey: randomUUID() }));

  it("gebucht und offen: Zahlung über den Rest; ungebucht oder schon bezahlt: Grund; Bankkonto bleibt gesperrt", async () => {
    const [a, open] = [await receipt(read()), await receipt(read({ number: "OFFEN-1" }))];
    // Der Lieferant hat inzwischen zwei Kategorien: nicht mehr sicher, also mit eigener Kontierung.
    expect(textOf(await bookSureCore(o.orgId, "u1", [a], OPTS), a)).toMatch(/Vorschlag ist unsicher/);
    expect(results(await setCategoryCore(o.orgId, "u1", { ids: [a], categoryKey: "BUEROBEDARF" }, OPTS))).toEqual([[a, true]]);
    expect(results(await bookSureCore(o.orgId, "u1", [a], OPTS))).toEqual([[a, true]]);
    // Beleg aus der Zeit nach Beginn der Buchhaltung.
    await dbInternal.incomingInvoice.update({ where: { id: open }, data: { receivedAt: NOW } });
    const privat = await systemAccount(o.orgId, "PRIVATE_DEPOSIT");
    const body = { items: items(a, open), paidOn: `${YEAR}-05-02`, moneyAccountNumber: privat };
    // Konto mit IBAN laeuft ueber den Bankabgleich.
    const bank = await dbInternal.ledgerAccount.findFirstOrThrow({ where: { orgId: o.orgId, iban: { not: null } }, select: { number: true } });
    const blocked = await markPaidCore(o.orgId, "u1", { ...body, items: items(a), moneyAccountNumber: bank.number }, OPTS);
    expect(results(blocked)).toEqual([[a, false]]);
    expect(await dbInternal.incomingPayment.count({ where: { incomingInvoiceId: a } })).toBe(0);

    const r = await markPaidCore(o.orgId, "u1", body, OPTS);
    expect(results(r)).toEqual([[a, true], [open, false]]);
    expect(textOf(r, open)).toMatch(/zuerst buchen/);
    expect(await dbInternal.incomingPayment.findMany({ where: { incomingInvoiceId: a }, select: { amountCents: true, moneyAccountNumber: true } })).toEqual([{ amountCents: 11_900, moneyAccountNumber: privat }]);
    expect(await lastPaymentAccount(o.orgId)).toBe(privat); // Vorbelegung beim naechsten Mal
    expect(textOf(await markPaidCore(o.orgId, "u1", { ...body, items: items(a) }, OPTS), a)).toBe("Ist schon bezahlt.");
    expect((await loadListExtras(o.orgId, [input(a, { booked: true, hasManual: true })])).rows[a].openCents).toBeNull();
  });

  it("Buchhaltung aus: Vermerk über die vorhandenen Schritte, ohne Buchung", async () => {
    await dbInternal.accountingSettings.update({ where: { orgId: o.orgId }, data: { enabled: false } });
    try {
      const id = await receipt(null, { manualJson: JSON.stringify(read()) });
      expect(results(await markPaidCore(o.orgId, "u1", { items: items(id), paidOn: `${YEAR}-05-02` }, OPTS))).toEqual([[id, true]]);
      expect(await row(id)).toMatchObject({ status: "PAID", bookedEntryId: null });
      expect(textOf(await markPaidCore(o.orgId, "u1", { items: items(id), paidOn: `${YEAR}-05-02` }, OPTS), id)).toMatch(/schon als bezahlt/);
      // Ein Zahltag in der Zukunft wird abgelehnt.
      const later = await receipt(null);
      expect(results(await markPaidCore(o.orgId, "u1", { items: items(later), paidOn: `${YEAR}-12-24` }, OPTS))).toEqual([[later, false]]);
    } finally {
      await dbInternal.accountingSettings.update({ where: { orgId: o.orgId }, data: { enabled: true } });
    }
  });
});
