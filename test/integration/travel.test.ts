/**
 * Fahrten und Reisen: speichern, aendern, als Eigenbeleg buchen (Konten, keine Vorsteuer, Privateinlage), jeder Eintrag nur
 * einmal, Periodenabschluss, Storno mit Freigabe, Mandantentrennung, Ergaenzung eines aelteren Kontenrahmens.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { dbInternal } from "@/lib/db";
import { AccountingError } from "@/domain/accounting/errors";
import { reverseIncomingBooking } from "@/domain/accounting/incoming/book";
import { closePeriod } from "@/domain/accounting/period";
import { bookTravelEntries, releaseTravelReceipt } from "@/domain/travel/book";
import { deleteTravelEntry, getTravelEntry, lastDrive, listTravelEntries, saveTravelEntry } from "@/domain/travel/entries";
import { NotFoundError, ValidationError } from "@/domain/errors";
import { setupAccountingOrg } from "../helpers/accounting";

const NOW = new Date("2026-06-20T10:00:00.000Z");
const opts = { now: NOW };
let orgId: string;
let otherOrg: string;

const drive = (over: Record<string, unknown> = {}) => ({ kind: "DRIVE", day: "2026-05-04", fromPlace: "Musterstadt", toPlace: "Beispielort", purpose: "Kundentermin", km: 45, roundTrip: true, ...over });
const trip = (over: Record<string, unknown> = {}) => ({ kind: "TRIP", day: "2026-05-11", startTime: "07:30", endDay: "2026-05-13", endTime: "18:00", toPlace: "Messestadt", purpose: "Messe", ...over });
const save = async (raw: unknown, org = orgId) => (await saveTravelEntry(org, raw, "test")).ids;

async function linesOf(receiptId: string) {
  const r = await dbInternal.incomingInvoice.findUniqueOrThrow({ where: { id: receiptId }, select: { bookedEntryId: true } });
  const lines = await dbInternal.journalLine.findMany({ where: { entryId: r.bookedEntryId! }, orderBy: { lineNo: "asc" } });
  return lines.map((l) => [l.accountNumber, l.side, l.amountCents, l.taxCode]);
}

beforeAll(async () => {
  orgId = (await setupAccountingOrg({ year: 2026, enabled: true, name: "Reise Test" })).orgId;
  otherOrg = (await setupAccountingOrg({ year: 2026, enabled: true, name: "Reise Fremd" })).orgId;
});

describe("Einträge", () => {
  it("Betrag rechnet der Server; ändern und löschen, solange frei; letzte Fahrt als Vorlage", async () => {
    const [id] = await save(drive({ day: "2026-04-01", amountCents: 999_999 }));
    expect(await getTravelEntry(orgId, id!)).toMatchObject({ amountCents: 2700, state: "OPEN" });
    await saveTravelEntry(orgId, drive({ day: "2026-04-01", km: 10, roundTrip: false }), "test", id);
    expect((await lastDrive(orgId))?.amountCents).toBe(300);
    await deleteTravelEntry(orgId, id!);
    expect(await getTravelEntry(orgId, id!)).toBeNull();
  });
  it("Reise über den Jahreswechsel wird geteilt, je Jahr mit seinen Tagen", async () => {
    const ids = await save(trip({ day: "2026-12-30", endDay: "2027-01-02", meals: { "2027-01-01": ["B"] } }));
    expect(ids).toHaveLength(2);
    expect((await getTravelEntry(orgId, ids[0]!))?.amountCents).toBe(1400 + 2800);
    expect((await getTravelEntry(orgId, ids[1]!))?.amountCents).toBe(2800 - 560 + 1400);
    await expect(saveTravelEntry(orgId, trip(), "test", ids[0])).rejects.toBeInstanceOf(ValidationError);
    expect((await listTravelEntries(orgId, 2027)).map((r) => r.id)).toContain(ids[1]);
  });
  it("Jahr ohne Sätze, unter 8 Stunden und fremder Kunde werden abgelehnt", async () => {
    await expect(save(drive({ day: "2031-01-05" }))).rejects.toThrow(/2031/);
    await expect(save(trip({ endDay: "2026-05-11", endTime: "12:00" }))).rejects.toThrow(/8 Stunden/);
    const c = await dbInternal.customer.create({ data: { orgId: otherOrg, name: "Fremd", addressLine1: "Weg 1", postalCode: "12345", city: "Teststadt" } });
    await expect(save(drive({ customerId: c.id }))).rejects.toBeInstanceOf(NotFoundError);
  });
});

describe("Als Eigenbeleg buchen", () => {
  it("ein Beleg je Monat: 4590 und 4674 an Privateinlage 1890, ohne Vorsteuer, Datei im Archiv", async () => {
    const ids = [...(await save(drive())), ...(await save(trip({ meals: { "2026-05-12": ["B"] } })))];
    const res = await bookTravelEntries(orgId, { ids }, "test", opts);
    expect(res).toMatchObject({ totalCents: 2700 + 1400 + 2240 + 1400, replayed: false });
    expect(await linesOf(res.receiptId)).toEqual([[4590, "D", 2700, "NO_VST"], [4674, "D", 5040, "NO_VST"], [1890, "C", 7740, null]]);
    const receipt = await dbInternal.incomingInvoice.findUniqueOrThrow({ where: { id: res.receiptId } });
    expect(receipt).toMatchObject({ docType: "OWN_RECEIPT", channel: "FORM", bookingMode: "PAID", originalMime: "application/pdf" });
    expect(JSON.parse(receipt.manualJson!)).toMatchObject({ issueDate: "2026-05-13", grossCents: 7740 });
    // Gebucht: nicht mehr aenderbar, nicht loeschbar, zweiter Klick liefert denselben Beleg.
    await expect(saveTravelEntry(orgId, drive({ km: 1 }), "test", ids[0])).rejects.toBeInstanceOf(ValidationError);
    await expect(deleteTravelEntry(orgId, ids[0]!)).rejects.toBeInstanceOf(ValidationError);
    expect(await bookTravelEntries(orgId, { ids }, "test", opts)).toMatchObject({ receiptId: res.receiptId, replayed: true });
    const [extra] = await save(drive({ day: "2026-05-20" }));
    await expect(bookTravelEntries(orgId, { ids: [...ids, extra] }, "test", opts)).rejects.toBeInstanceOf(ValidationError);
  });

  it("zwei gleichzeitige Klicks ergeben einen Beleg", async () => {
    const ids = await save(drive({ day: "2026-03-03" }));
    const res = await Promise.all([bookTravelEntries(orgId, { ids }, "test", opts), bookTravelEntries(orgId, { ids }, "test", opts)]);
    expect(res[0].receiptId).toBe(res[1].receiptId);
    expect(await dbInternal.incomingInvoice.count({ where: { orgId, originalFileName: { startsWith: "reisekosten-2026-03" } } })).toBe(1);
  });

  it("nur ein Monat je Beleg, nichts aus der Zukunft, nichts Fremdes", async () => {
    const a = await save(drive({ day: "2026-02-03" }));
    const b = await save(drive({ day: "2026-04-03" }));
    await expect(bookTravelEntries(orgId, { ids: [...a, ...b] }, "test", opts)).rejects.toThrow(/desselben Monats/);
    const c = await save(drive({ day: "2026-06-21" }));
    await expect(bookTravelEntries(orgId, { ids: c }, "test", opts)).rejects.toThrow(/Zukunft/);
    await expect(bookTravelEntries(otherOrg, { ids: a }, "test", opts)).rejects.toBeInstanceOf(NotFoundError);
    await expect(deleteTravelEntry(otherOrg, a[0]!)).rejects.toBeInstanceOf(NotFoundError);
    await expect(saveTravelEntry(otherOrg, drive(), "test", a[0])).rejects.toBeInstanceOf(NotFoundError);
  });

  it("abgeschlossener Monat: nichts wird gebucht oder verknüpft; mit späterem Buchungstag geht es", async () => {
    const org = (await setupAccountingOrg({ year: 2026, enabled: true, name: "Reise Periode" })).orgId;
    const ids = await save(drive({ day: "2026-01-15" }), org);
    await closePeriod(org, 2026, 1, "test", opts);
    const err = await bookTravelEntries(org, { ids }, "test", opts).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AccountingError);
    expect((err as AccountingError).code).toBe("PERIOD_CLOSED");
    expect(await dbInternal.incomingInvoice.count({ where: { orgId: org } })).toBe(0);
    expect((await getTravelEntry(org, ids[0]!))?.state).toBe("OPEN");
    const ok = await bookTravelEntries(org, { ids, bookingDate: "2026-02-01" }, "test", opts);
    expect(ok.replayed).toBe(false);
  });

  it("nach Storno wieder freigeben und neu buchen; der alte Beleg bleibt abgelehnt im Archiv", async () => {
    const ids = await save(drive({ day: "2026-04-10" }));
    const first = await bookTravelEntries(orgId, { ids }, "test", opts);
    await expect(releaseTravelReceipt(orgId, first.receiptId, "test", opts)).rejects.toThrow(/stornieren/);
    await reverseIncomingBooking(orgId, first.receiptId, { reason: "Falsch eingetragen" }, "test", opts);
    expect((await getTravelEntry(orgId, ids[0]!))?.state).toBe("REVERSED");
    await expect(releaseTravelReceipt(otherOrg, first.receiptId, "test", opts)).rejects.toBeInstanceOf(NotFoundError);
    expect(await releaseTravelReceipt(orgId, first.receiptId, "test", opts)).toBe(1);
    expect((await dbInternal.incomingInvoice.findUniqueOrThrow({ where: { id: first.receiptId } })).status).toBe("REJECTED");
    const second = await bookTravelEntries(orgId, { ids }, "test", opts);
    expect(second.receiptId).not.toBe(first.receiptId);
  });

  it("älterer Kontenrahmen ohne die neue Kategorie wird beim Buchen ergänzt", async () => {
    const org = (await setupAccountingOrg({ year: 2026, enabled: true, chart: "SKR04", name: "Reise Alt" })).orgId;
    await dbInternal.bookingCategory.deleteMany({ where: { orgId: org, key: "KFZ_PRIVATFAHRZEUG" } });
    await dbInternal.ledgerAccount.deleteMany({ where: { orgId: org, number: 6590 } });
    const ids = await save(drive(), org);
    const res = await bookTravelEntries(org, { ids }, "test", opts);
    expect(await linesOf(res.receiptId)).toEqual([[6590, "D", 2700, "NO_VST"], [2180, "C", 2700, null]]);
  });

  it("ohne eingeschaltete Buchhaltung klare Ablehnung", async () => {
    const org = (await setupAccountingOrg({ year: 2026, enabled: false, name: "Reise Aus" })).orgId;
    const ids = await save(drive(), org);
    const err = await bookTravelEntries(org, { ids }, "test", opts).catch((e: unknown) => e);
    expect((err as AccountingError).code).toBe("NOT_ENABLED");
  });
});
