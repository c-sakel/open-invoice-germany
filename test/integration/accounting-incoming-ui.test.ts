/**
 * Eingangsseite, Oberfläche: Kern der Actions (Kontierung, Buchen, Storno, Zahlungen), Panel-Daten, Sitzungs- und
 * Ursprungsprüfung der Actions, Summenabweichung, privat bezahlt. Testjahr 2451.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { dbInternal } from "@/lib/db";
import { setupAccountingOrg, type AccountingTestOrg } from "../helpers/accounting";
import { bookedIncomingFixture, grossOf, mkIncoming, systemAccount } from "../helpers/accounting-incoming";
import { bookCore, loadIncomingPanelCore, recordPaymentCore, reverseBookingCore, reversePaymentCore, saveAllocationCore, saveAndBookCore } from "@/components/incoming/incoming-accounting-core";
import { bookingQueue, bookingQueueStart, incomingNeighbors, nextOpenIncoming, queueNextOpen } from "@/components/incoming/incoming-nav";
import { ALLOCATION_CHANGED_HINT, bookIncomingInvoice } from "@/domain/accounting/incoming/book";
import type { AllocationLineInput } from "@/schemas/accounting-incoming";

const session = vi.hoisted(() => ({ userId: null as string | null, orgId: "", site: "same-origin" as string }));
vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams(), useRouter: () => ({ refresh: () => {} }), notFound: () => { throw new Error("notFound"); } }));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined }), headers: async () => new Headers({ host: "localhost:3000", "sec-fetch-site": session.site }) }));
vi.mock("@/lib/auth/server", () => ({ getCurrentUserId: async () => session.userId }));
vi.mock("@/lib/auth/viewer-access", async (orig) => {
  const real = await orig<typeof import("@/lib/auth/viewer-access")>();
  return { ...real, pageRights: async () => real.rightsFor("INHABER") };
});
vi.mock("@/lib/org", () => ({ getActiveOrg: async () => ({ id: session.orgId }) }));

const YEAR = 2451;
const ISSUE = new Date(Date.UTC(YEAR, 2, 10, 10));
const LINES: AllocationLineInput[] = [{ categoryKey: "BUEROBEDARF", netCents: 10000, taxCode: "VST19", text: "Papier" }];
const GROSS = 11900;

let org: AccountingTestOrg;
let orgId: string;
let now: Date;

beforeAll(async () => {
  org = await setupAccountingOrg({ year: YEAR, enabled: true, name: "Eingang Oberfläche" });
  orgId = org.orgId;
  now = org.now;
  session.orgId = orgId;
});

afterAll(() => {
  vi.useRealTimers();
});

async function invoice(over: Partial<Parameters<typeof mkIncoming>[1]> = {}, o = orgId): Promise<string> {
  return mkIncoming(o, { issueDate: ISSUE, grossCents: GROSS, ...over });
}

describe("Panel-Daten", () => {
  it("aus bei ausgeschalteter Buchhaltung, sonst mit Kategorien, Steuerschlüsseln und Geldkonten", async () => {
    const off = await setupAccountingOrg({ year: YEAR, enabled: false, name: "Eingang aus" });
    const offId = await mkIncoming(off.orgId, { issueDate: ISSUE, grossCents: GROSS });
    expect(await loadIncomingPanelCore(off.orgId, offId, { now: off.now })).toBeNull();

    const id = await invoice();
    const dto = await loadIncomingPanelCore(orgId, id, { now });
    expect(dto).not.toBeNull();
    if (!dto) return;
    expect(dto.categories.map((c) => c.key)).toContain("BUEROBEDARF");
    expect(dto.categories.every((c) => c.name.length > 0)).toBe(true);
    expect(dto.taxCodes.map((t) => t.code)).toEqual(expect.arrayContaining(["VST19", "VST7", "EUST", "RC13B_EU"]));
    expect(dto.taxCodes.every((t) => !t.code.startsWith("UST"))).toBe(true);
    const keys = dto.moneyAccounts.map((a) => a.systemKey);
    expect(keys).toEqual(expect.arrayContaining(["BANK", "CASH"]));
    expect(dto.view.booking).toBeNull();
    expect(dto.view.header.grossCents).toBe(GROSS);
    expect(dto.today).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it("fremde Firma und unbekannte Id ergeben NotFound", async () => {
    await expect(loadIncomingPanelCore(orgId, "unbekannt", { now })).rejects.toThrow("Eingangsrechnung nicht gefunden.");
  });
});

describe("Kontierung, Buchen, Storno, Zahlung über den Kern", () => {
  it("Speichern, Buchen offen, Zahlung mit Idempotenz, Storno gesperrt, dann frei", async () => {
    const id = await invoice();
    expect(await saveAllocationCore(orgId, "u1", id, { lines: LINES }, { now })).toEqual({ ok: true, data: { lineCount: 1 } });
    const booked = await bookCore(orgId, "u1", id, { mode: "OPEN" }, { now });
    expect(booked.ok).toBe(true);
    const dto = await loadIncomingPanelCore(orgId, id, { now });
    expect(dto?.view.booking?.mode).toBe("OPEN");
    expect(dto?.view.openCents).toBe(GROSS);
    expect(dto?.view.allocation.lines).toHaveLength(1);

    const bank = await systemAccount(orgId, "BANK");
    const key = "3f1c2a9e-5b7d-4e8a-9c1d-2b3a4c5d6e7f";
    const pay = { amountCents: 5000, skontoCents: 0, paidAt: `${YEAR}-03-12`, moneyAccountNumber: bank, idempotencyKey: key };
    const p1 = await recordPaymentCore(orgId, "u1", id, pay, { now });
    expect(p1).toEqual({ ok: true, data: { openCents: GROSS - 5000, replayed: false } });
    const again = await recordPaymentCore(orgId, "u1", id, pay, { now });
    expect(again).toEqual({ ok: true, data: { openCents: GROSS - 5000, replayed: true } });
    expect(await dbInternal.incomingPayment.count({ where: { incomingInvoiceId: id } })).toBe(1);

    const blocked = await reverseBookingCore(orgId, "u1", id, { reason: "Falsche Rechnung gebucht" }, { now });
    expect(blocked).toEqual({ ok: false, error: "Es gibt bereits Zahlungen zu dieser Eingangsrechnung." });

    const payments = (await loadIncomingPanelCore(orgId, id, { now }))?.view.payments ?? [];
    expect(payments).toHaveLength(1);
    const rev = await reversePaymentCore(orgId, "u1", id, payments[0].id, { reason: "Zahlung irrtümlich erfasst" }, { now });
    expect(rev.ok).toBe(true);
    const storno = await reverseBookingCore(orgId, "u1", id, { reason: "Falsche Rechnung gebucht" }, { now });
    expect(storno.ok).toBe(true);
    const after = await loadIncomingPanelCore(orgId, id, { now });
    expect(after?.view.booking).toBeNull();
  });

  it("Zahlungsstorno nur für Zahlungen dieses Belegs", async () => {
    const a = await bookedIncomingFixture({ orgId, year: YEAR, lines: LINES, mode: "OPEN" });
    const b = await bookedIncomingFixture({ orgId, year: YEAR, lines: LINES, mode: "OPEN" });
    const bank = await systemAccount(orgId, "BANK");
    expect((await recordPaymentCore(orgId, "u1", a.incomingId, { amountCents: 1000, paidAt: `${YEAR}-03-12`, moneyAccountNumber: bank }, { now })).ok).toBe(true);
    const pay = await dbInternal.incomingPayment.findFirst({ where: { incomingInvoiceId: a.incomingId }, select: { id: true } });
    const wrong = await reversePaymentCore(orgId, "u1", b.incomingId, pay?.id, { reason: "Zahlung irrtümlich erfasst" }, { now });
    expect(wrong).toEqual({ ok: false, error: "Zahlung nicht gefunden." });
    expect(await dbInternal.incomingPayment.count({ where: { incomingInvoiceId: a.incomingId } })).toBe(1);
  });

  it("Summenabweichung: Buchen mit festem Text abgelehnt, nichts gebucht", async () => {
    const id = await invoice({ grossCents: GROSS + 100 });
    expect((await saveAllocationCore(orgId, "u1", id, { lines: LINES }, { now })).ok).toBe(true);
    const before = await dbInternal.journalEntry.count({ where: { orgId } });
    expect(await bookCore(orgId, "u1", id, { mode: "OPEN" }, { now })).toEqual({ ok: false, error: "Die Kontierung stimmt nicht mit dem Rechnungsbetrag überein." });
    expect(await dbInternal.journalEntry.count({ where: { orgId } })).toBe(before);
    const dto = await loadIncomingPanelCore(orgId, id, { now });
    expect(dto?.view.blockers).toContain("ALLOCATION_SUM_MISMATCH");
  });

  it("ungültige Eingaben ergeben feste Schema-Texte statt Serverfehler", async () => {
    const id = await invoice();
    expect(await saveAllocationCore(orgId, "u1", id, { lines: [] }, { now })).toEqual({ ok: false, error: "Mindestens 1 Zeile" });
    expect(await saveAllocationCore(orgId, "u1", "", { lines: LINES }, { now })).toEqual({ ok: false, error: "Ungültiger Beleg." });
    expect(await bookCore(orgId, "u1", id, { mode: "PAID" }, { now })).toEqual({ ok: false, error: "Geldkonto: bei Buchung als bezahlt Pflicht" });
  });

  it("privat bezahlt: Einlagekonto als Geldkonto bucht Aufwand gegen Einlage", async () => {
    const id = await invoice();
    await saveAllocationCore(orgId, "u1", id, { lines: LINES }, { now });
    const deposit = await systemAccount(orgId, "PRIVATE_DEPOSIT");
    const dto = await loadIncomingPanelCore(orgId, id, { now });
    expect(dto?.moneyAccounts.some((a) => a.systemKey === "PRIVATE_DEPOSIT")).toBe(true);
    expect((await bookCore(orgId, "u1", id, { mode: "PAID", moneyAccountNumber: deposit }, { now })).ok).toBe(true);
    const row = await dbInternal.incomingInvoice.findFirst({ where: { id }, select: { bookedEntryId: true } });
    const lines = await dbInternal.journalLine.findMany({ where: { entryId: row?.bookedEntryId ?? "" }, select: { accountNumber: true, side: true, amountCents: true } });
    expect(lines.find((l) => l.side === "C" && l.accountNumber === deposit)?.amountCents).toBe(grossOf(LINES));
  });

  it("Zahlung über das Einlagekonto: bei Rechnung erlaubt, bei Gutschrift abgelehnt", async () => {
    const deposit = await systemAccount(orgId, "PRIVATE_DEPOSIT");
    const inv = await bookedIncomingFixture({ orgId, year: YEAR, lines: LINES, mode: "OPEN" });
    const ok = await recordPaymentCore(orgId, "u1", inv.incomingId, { amountCents: 4000, paidAt: `${YEAR}-03-12`, moneyAccountNumber: deposit }, { now });
    expect(ok.ok).toBe(true);
    const row = await dbInternal.incomingPayment.findFirst({ where: { incomingInvoiceId: inv.incomingId }, select: { journalEntryId: true } });
    const lines = await dbInternal.journalLine.findMany({ where: { entryId: row?.journalEntryId ?? "" }, select: { accountNumber: true, side: true, amountCents: true } });
    expect(lines.find((l) => l.side === "C")).toMatchObject({ accountNumber: deposit, amountCents: 4000 });

    const credit = await bookedIncomingFixture({ orgId, year: YEAR, lines: LINES, mode: "OPEN", docType: "CREDIT_NOTE" });
    const bad = await recordPaymentCore(orgId, "u1", credit.incomingId, { amountCents: 4000, paidAt: `${YEAR}-03-12`, moneyAccountNumber: deposit }, { now });
    expect(bad).toEqual({ ok: false, error: "Die Eingabe ist ungültig." });
    expect(await dbInternal.incomingPayment.count({ where: { incomingInvoiceId: credit.incomingId } })).toBe(0);

    const cn = await invoice({ docType: "CREDIT_NOTE" });
    await saveAllocationCore(orgId, "u1", cn, { lines: LINES }, { now });
    expect(await bookCore(orgId, "u1", cn, { mode: "PAID", moneyAccountNumber: deposit }, { now })).toEqual({ ok: false, error: "Die Eingabe ist ungültig." });
  });

  it("Firma ohne Berechtigung: fremder Beleg wird nicht gefunden", async () => {
    const other = await setupAccountingOrg({ year: YEAR, enabled: true, name: "Eingang fremd" });
    const id = await invoice();
    expect(await saveAllocationCore(other.orgId, "u1", id, { lines: LINES }, { now: other.now })).toEqual({ ok: false, error: "Eingangsrechnung nicht gefunden." });
  });
});

describe("Speichern und buchen in einem Schritt", () => {
  const counts = async (id: string) => ({
    allocations: await dbInternal.incomingAllocation.count({ where: { incomingInvoiceId: id } }),
    entries: await dbInternal.journalEntry.count({ where: { orgId, originKey: { startsWith: `INCOMING:${id}` } } }),
  });

  it("speichert und bucht genau die übergebene Kontierung", async () => {
    const id = await invoice();
    const r = await saveAndBookCore(orgId, "u1", id, { lines: LINES }, { mode: "OPEN" }, { now });
    expect(r).toMatchObject({ ok: true, data: { fiscalYear: YEAR } });
    expect(await counts(id)).toEqual({ allocations: 1, entries: 1 });
  });

  it("scheitert das Buchen, bleibt die Kontierung und die Meldung sagt es", async () => {
    const id = await invoice({ grossCents: GROSS + 100 });
    const r = await saveAndBookCore(orgId, "u1", id, { lines: LINES }, { mode: "OPEN" }, { now });
    expect(r).toEqual({ ok: false, saved: true, error: "Die Kontierung stimmt nicht mit dem Rechnungsbetrag überein. Die Kontierung ist gespeichert, gebucht wurde nichts." });
    expect(await counts(id)).toEqual({ allocations: 1, entries: 0 });
    expect((await loadIncomingPanelCore(orgId, id, { now }))?.view.booking).toBeNull();
  });

  it("scheitert das Speichern, wird nichts gebucht und die alte Kontierung bleibt", async () => {
    const id = await invoice();
    await saveAllocationCore(orgId, "u1", id, { lines: LINES }, { now });
    const r = await saveAndBookCore(orgId, "u1", id, { lines: [{ ...LINES[0], categoryKey: "GIBT_ES_NICHT" }] }, { mode: "OPEN" }, { now });
    expect(r).toMatchObject({ ok: false, saved: false });
    expect(await counts(id)).toEqual({ allocations: 1, entries: 0 });
    expect((await loadIncomingPanelCore(orgId, id, { now }))?.view.allocation.lines[0].categoryKey).toBe("BUEROBEDARF");
  });

  it("gleichzeitig und wiederholt aufgerufen entsteht genau eine Buchung", async () => {
    const id = await invoice();
    const call = () => saveAndBookCore(orgId, "u1", id, { lines: LINES }, { mode: "OPEN" }, { now });
    const results = await Promise.all([call(), call()]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(await call()).toEqual({ ok: false, saved: false, error: "Die Eingangsrechnung ist bereits gebucht." });
    expect(await counts(id)).toEqual({ allocations: 1, entries: 1 });
  });

  it("bucht nicht, wenn die Kontierung inzwischen ersetzt wurde", async () => {
    const id = await invoice();
    await saveAllocationCore(orgId, "u2", id, { lines: LINES }, { now });
    await expect(bookIncomingInvoice(orgId, id, { mode: "OPEN" }, "u1", { now, expectedAllocationSha256: "0".repeat(64) })).rejects.toMatchObject({ code: "VALIDATION", details: [ALLOCATION_CHANGED_HINT] });
    expect(await counts(id)).toEqual({ allocations: 1, entries: 0 });
  });

  it("fremde Firma: nicht gefunden, nichts geschrieben", async () => {
    const other = await setupAccountingOrg({ year: YEAR, enabled: true, name: "Eingang fremd 2" });
    const id = await invoice();
    expect(await saveAndBookCore(other.orgId, "u1", id, { lines: LINES }, { mode: "OPEN" }, { now: other.now })).toEqual({ ok: false, saved: false, error: "Eingangsrechnung nicht gefunden." });
    expect(await counts(id)).toEqual({ allocations: 0, entries: 0 });
  });

  it("Geldkonten nennen, warum sie direkt nicht wählbar sind", async () => {
    const bank = await systemAccount(orgId, "BANK");
    const id = await invoice();
    await dbInternal.ledgerAccount.update({ where: { orgId_number: { orgId, number: bank } }, data: { iban: "DE02120300000000202051" } });
    try {
      const accounts = (await loadIncomingPanelCore(orgId, id, { now }))?.moneyAccounts ?? [];
      expect(accounts.find((a) => a.number === bank)).toEqual({ number: bank, name: expect.any(String), systemKey: "BANK", blockedVia: "BANK" });
      expect(accounts.find((a) => a.systemKey === "PRIVATE_DEPOSIT")?.blockedVia).toBeNull();
    } finally {
      await dbInternal.ledgerAccount.update({ where: { orgId_number: { orgId, number: bank } }, data: { iban: null } });
    }
  });
});

describe("Blättern und nächster offener Beleg", () => {
  it("Reihenfolge wie die Liste, nur buchbare Belege der eigenen Firma, am Ende wieder von vorn", async () => {
    const o = await setupAccountingOrg({ year: YEAR, enabled: true, name: "Eingang Blättern" });
    const day = (d: number) => new Date(Date.UTC(YEAR, 2, d, 10));
    const mk = async (d: number, data: Record<string, unknown> = {}) => {
      const id = await invoice({}, o.orgId);
      await dbInternal.incomingInvoice.update({ where: { id }, data: { receivedAt: day(d), ...data } });
      return { id, receivedAt: day(d) };
    };
    const newest = await mk(20);
    const rejected = await mk(19, { status: "REJECTED" });
    const middle = await mk(18);
    const other = await mk(17, { docType: "OTHER" });
    const oldest = await mk(16);

    expect(await incomingNeighbors(o.orgId, newest)).toEqual({ prevId: null, nextId: rejected.id });
    expect(await incomingNeighbors(o.orgId, middle)).toEqual({ prevId: rejected.id, nextId: other.id });
    expect(await incomingNeighbors(o.orgId, oldest)).toEqual({ prevId: other.id, nextId: null });

    expect(await nextOpenIncoming(o.orgId, newest)).toEqual({ id: middle.id, count: 2 });
    expect(await nextOpenIncoming(o.orgId, middle)).toEqual({ id: oldest.id, count: 2 });
    expect(await nextOpenIncoming(o.orgId, oldest)).toEqual({ id: newest.id, count: 2 });
    for (const x of [newest, oldest]) await dbInternal.incomingInvoice.update({ where: { id: x.id }, data: { status: "REJECTED" } });
    expect(await nextOpenIncoming(o.orgId, middle)).toBeNull();
  });

  it("Der Reihe nach buchen: vom ältesten zum neuesten, Überspringen zählt mit, fremde und nicht buchbare Belege nie", async () => {
    const o = await setupAccountingOrg({ year: YEAR, enabled: true, name: "Eingang Reihe" });
    const foreign = await setupAccountingOrg({ year: YEAR, enabled: true, name: "Eingang Reihe fremd" });
    const day = (d: number) => new Date(Date.UTC(YEAR, 2, d, 10));
    const mk = async (d: number, data: Record<string, unknown> = {}, org = o.orgId) => {
      const id = await invoice({}, org);
      await dbInternal.incomingInvoice.update({ where: { id }, data: { receivedAt: day(d), ...data } });
      return { id, receivedAt: day(d) };
    };
    expect(await bookingQueueStart(o.orgId)).toBeNull();
    const c = await mk(20);
    const b = await mk(18);
    const a = await mk(16);
    await mk(15, { receivedAt: new Date(Date.UTC(YEAR - 1, 11, 1)) }); // vor dem Buchfuehrungsbeginn
    await mk(17, { docType: "OTHER" });
    await mk(19, { duplicateOfId: a.id });
    await mk(14, {}, foreign.orgId);

    expect(await bookingQueueStart(o.orgId)).toEqual({ href: `/eingang/${a.id}?reihe=1`, count: 3 });
    const first = await bookingQueue(o.orgId, a, 1);
    expect(first).toEqual({ pos: 1, total: 3, next: { id: b.id, href: `/eingang/${b.id}?reihe=2` } });
    expect(queueNextOpen(first!)).toEqual({ id: `${b.id}?reihe=2`, count: 2 });
    // a uebersprungen: Stelle und Laenge bleiben, am Ende gibt es keinen Rueckweg an den Anfang.
    expect(await bookingQueue(o.orgId, b, 2)).toEqual({ pos: 2, total: 3, next: { id: c.id, href: `/eingang/${c.id}?reihe=3` } });
    const last = await bookingQueue(o.orgId, c, 3);
    expect(last).toEqual({ pos: 3, total: 3, next: null });
    expect(queueNextOpen(last!)).toBeNull();
    // Ein inzwischen abgelehnter Beleg faellt aus der Reihe.
    await dbInternal.incomingInvoice.update({ where: { id: b.id }, data: { status: "REJECTED" } });
    expect(await bookingQueue(o.orgId, a, 1)).toEqual({ pos: 1, total: 2, next: { id: c.id, href: `/eingang/${c.id}?reihe=2` } });

    await dbInternal.accountingSettings.update({ where: { orgId: o.orgId }, data: { enabled: false } });
    expect(await bookingQueueStart(o.orgId)).toBeNull();
    expect(await bookingQueue(o.orgId, a, 1)).toBeNull();
  });
});

describe("Actions: Sitzung und Ursprung", () => {
  it("ohne Sitzung abgewiesen, keine Schreibwirkung", async () => {
    const a = await import("@/app/actions/accounting-incoming");
    const id = await invoice();
    session.userId = null;
    session.site = "same-origin";
    const before = await dbInternal.incomingAllocation.count({ where: { orgId } });
    const calls = [
      a.saveIncomingAllocationAction(id, { lines: LINES }),
      a.bookIncomingAction(id, { mode: "OPEN" }),
      a.saveAndBookIncomingAction(id, { lines: LINES }, { mode: "OPEN" }),
      a.reverseIncomingBookingAction(id, { reason: "Grund für das Storno" }),
      a.recordIncomingPaymentAction(id, {}),
      a.reverseIncomingPaymentAction(id, "x", { reason: "Grund für das Storno" }),
    ];
    for (const c of calls) await expect(c).rejects.toThrow("Nicht angemeldet.");
    expect(await dbInternal.incomingAllocation.count({ where: { orgId } })).toBe(before);
  });

  it("fremder Ursprung wird mit festem Text abgewiesen, auch mit Sitzung", async () => {
    const a = await import("@/app/actions/accounting-incoming");
    const id = await invoice();
    session.userId = "u1";
    session.site = "cross-site";
    const before = await dbInternal.incomingAllocation.count({ where: { orgId } });
    const forbidden = { ok: false, error: "Anfrage nicht zulässig." };
    expect(await a.saveIncomingAllocationAction(id, { lines: LINES })).toEqual(forbidden);
    expect(await a.bookIncomingAction(id, { mode: "OPEN" })).toEqual(forbidden);
    expect(await a.saveAndBookIncomingAction(id, { lines: LINES }, { mode: "OPEN" })).toEqual({ ...forbidden, saved: false });
    expect(await a.reverseIncomingBookingAction(id, { reason: "Grund für das Storno" })).toEqual(forbidden);
    expect(await a.recordIncomingPaymentAction(id, {})).toEqual(forbidden);
    expect(await a.reverseIncomingPaymentAction(id, "x", { reason: "Grund für das Storno" })).toEqual(forbidden);
    expect(await dbInternal.incomingAllocation.count({ where: { orgId } })).toBe(before);
  });

  it("mit Sitzung und gleichem Ursprung: Speichern, Buchen und Zahlen über die Actions", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(now);
    try {
      const a = await import("@/app/actions/accounting-incoming");
      const id = await invoice();
      session.userId = "u1";
      session.site = "same-origin";
      expect((await a.saveIncomingAllocationAction(id, { lines: LINES })).ok).toBe(true);
      expect((await a.bookIncomingAction(id, { mode: "OPEN" })).ok).toBe(true);
      const bank = await systemAccount(orgId, "BANK");
      const r = await a.recordIncomingPaymentAction(id, { amountCents: GROSS, paidAt: `${YEAR}-06-01`, moneyAccountNumber: bank });
      expect(r).toEqual({ ok: true, data: { openCents: 0, replayed: false } });
      const row = await dbInternal.incomingAllocation.findFirst({ where: { incomingInvoiceId: id }, select: { updatedBy: true } });
      expect(row?.updatedBy).toBe("u1");
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("Beleg-Detailseite", () => {
  it("in der Reihe: Fortschritt und Überspringen, nach dem Buchen weiter an der nächsten Stelle; ohne Parameter nichts davon", async () => {
    const { default: Page } = await import("@/app/eingang/[id]/page");
    const { default: ListPage } = await import("@/app/eingang/page");
    const o = await setupAccountingOrg({ year: YEAR, enabled: true, name: "Eingang Reihe Seite" });
    const day = (d: number) => new Date(Date.UTC(YEAR, 2, d, 10));
    const first = (await bookedIncomingFixture({ orgId: o.orgId, year: YEAR, lines: LINES, mode: "OPEN" })).incomingId;
    const second = await invoice({}, o.orgId);
    await dbInternal.incomingInvoice.update({ where: { id: first }, data: { receivedAt: day(1) } });
    await dbInternal.incomingInvoice.update({ where: { id: second }, data: { receivedAt: day(2) } });
    session.orgId = o.orgId;
    try {
      const html = async (id: string, reihe?: string) => renderToStaticMarkup(await Page({ params: Promise.resolve({ id }), searchParams: Promise.resolve({ reihe }) }));
      const booked = await html(first, "1");
      expect(booked).toContain("Beleg 1 von 2");
      expect(booked.split(`href="/eingang/${second}?reihe=2"`).length).toBe(3); // Kopfzeile und Knopf nach dem Buchen
      expect(booked).not.toContain("Überspringen");
      expect(await html(second, "1")).toContain("Das ist der letzte Beleg dieser Reihe.");
      expect(await html(first)).not.toContain("Beleg 1 von");
      expect(await html(first, "abc")).not.toContain("Belege der Reihe nach buchen");
      const list = renderToStaticMarkup(await ListPage({ searchParams: Promise.resolve({}) }));
      expect(list).toContain(`href="/eingang/${second}?reihe=1"`);
      expect(list).toContain("1 Beleg jetzt buchen");
      expect(list).toContain("Gebucht");
    } finally {
      session.orgId = orgId;
    }
  });

  it("Panel nur bei eingeschalteter Buchhaltung", async () => {
    const { default: Page } = await import("@/app/eingang/[id]/page");
    const off = await setupAccountingOrg({ year: YEAR, enabled: false, name: "Eingang Seite aus" });
    const offId = await mkIncoming(off.orgId, { issueDate: ISSUE, grossCents: GROSS });
    session.orgId = off.orgId;
    const htmlOff = renderToStaticMarkup(await Page({ params: Promise.resolve({ id: offId }) }));
    expect(htmlOff).toContain("Interne Notiz");
    expect(htmlOff).not.toContain("Kontierung und Buchung");

    session.orgId = orgId;
    const id = await invoice();
    const htmlOn = renderToStaticMarkup(await Page({ params: Promise.resolve({ id }) }));
    expect(htmlOn).toContain("Kontierung und Buchung");
    expect(htmlOn).toContain("Vorerfassung, verbindlich ist die Buchführung der Kanzlei.");
    expect(htmlOn).not.toContain("Zahlungen zur Buchung");

    const booked = await bookedIncomingFixture({ orgId, year: YEAR, lines: LINES, mode: "OPEN" });
    const htmlBooked = renderToStaticMarkup(await Page({ params: Promise.resolve({ id: booked.incomingId }) }));
    expect(htmlBooked).toContain("Gebucht als");
    expect(htmlBooked).toContain("Zahlungen zur Buchung");
    const bookButton = />Buchen( und nächster)?<\/button>/;
    expect(htmlBooked).not.toMatch(bookButton);
    expect(htmlOn).toMatch(bookButton);
    expect(htmlOff).not.toMatch(bookButton);
    // Der Beleg steht vor der Buchung (am Handy darueber, sonst links).
    expect(htmlOn.indexOf("/preview")).toBeGreaterThan(-1);
    expect(htmlOn.indexOf('aria-label="Beleg"')).toBeLessThan(htmlOn.indexOf('aria-label="Kontierung und Buchung"'));
    expect(htmlBooked).toContain("erst nach dem Storno der Buchung änderbar");
    expect(htmlOn).not.toContain("erst nach dem Storno der Buchung änderbar");
  });
});
