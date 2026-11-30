/**
 * Eingangsseite, Oberfläche: Kern der Actions (Kontierung, Buchen, Storno, Zahlungen), Panel-Daten, Sitzungs- und
 * Ursprungsprüfung der Actions, Summenabweichung, privat bezahlt. Testjahr 2451.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { dbInternal } from "@/lib/db";
import { setupAccountingOrg, type AccountingTestOrg } from "../helpers/accounting";
import { bookedIncomingFixture, grossOf, mkIncoming, systemAccount } from "../helpers/accounting-incoming";
import { bookCore, loadIncomingPanelCore, recordPaymentCore, reverseBookingCore, reversePaymentCore, saveAllocationCore } from "@/components/incoming/incoming-accounting-core";
import type { AllocationLineInput } from "@/schemas/accounting-incoming";

const session = vi.hoisted(() => ({ userId: null as string | null, orgId: "", site: "same-origin" as string }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {} }), notFound: () => { throw new Error("notFound"); } }));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ host: "localhost:3000", "sec-fetch-site": session.site }) }));
vi.mock("@/lib/auth/server", () => ({ getCurrentUserId: async () => session.userId }));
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
    expect(htmlBooked).not.toContain("Kontierung speichern");
    expect(htmlBooked).toContain("erst nach dem Storno der Buchung änderbar");
    expect(htmlOn).not.toContain("erst nach dem Storno der Buchung änderbar");
  });
});
