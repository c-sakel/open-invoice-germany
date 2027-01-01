/**
 * Buchhaltungs-Oberfläche: Kern der Actions (Einrichtung, Schalter, Jahre, Buchungslauf, Bestandsaufbau),
 * Journal lesen und rendern, Sitzungspflicht der Actions. Testjahr 2432.
 */
import { beforeAll, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { dbInternal } from "@/lib/db";
import { berlinYear } from "@/lib/berlin-time";
import { listJournalEntries } from "@/domain/accounting/journal/read";
import { AccountingError } from "@/domain/accounting/errors";
import {
  backfillCore,
  completeSetupCore,
  confirmYearCore,
  createYearLikeLastCore,
  loadAccountingViewCore,
  previewSetupCore,
  runPostingCore,
  setEnabledCore,
  setTaxationCore,
} from "@/components/accounting/accounting-actions-core";
import { JournalTable } from "@/components/accounting/JournalTable";
import { mkPostingInvoice, mkPostingOrg, pay, type PostingTestOrg } from "../helpers/posting-fixtures";
import { setupAccountingOrg } from "../helpers/accounting";

const backfillMock = vi.hoisted(() => ({ calls: [] as unknown[][], fail: null as string | null }));
vi.mock("@/domain/accounting/backfill", async () => {
  const { AccountingError: AE } = await import("@/domain/accounting/errors");
  return {
    runAccountingBackfill: async (...args: unknown[]) => {
      backfillMock.calls.push(args);
      if (backfillMock.fail === "PRE") throw new AE("BACKFILL_PRECONDITION");
      return { enqueued: 4, posted: 3, blocked: 1, skipped: 0, remaining: 0 };
    },
  };
});

vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ host: "localhost:3000" }) }));
vi.mock("@/lib/auth/server", () => ({ getCurrentUserId: async () => null }));

const YEAR = 2432;
const ISSUE = new Date("2432-03-02T10:00:00.000Z");
const PAID = new Date("2432-03-05T10:00:00.000Z");
const NOW_YEAR = berlinYear(new Date());

let live: PostingTestOrg;

beforeAll(async () => {
  live = await mkPostingOrg({ year: YEAR, enabled: true, name: "Oberfläche Lauf GmbH" });
}, 60_000);

describe("Einrichtung über den Kern der Actions", () => {
  it("Vorschau nennt die Lücken, Einrichten legt Konten, Jahre und Eröffnung an", async () => {
    const org = await dbInternal.organization.create({ data: { legalName: "Oberfläche Setup GmbH", addressLine1: "Weg 1", postalCode: "12345", city: "Teststadt" }, select: { id: true } });
    const base = {
      chart: "SKR03",
      bookkeepingStart: `${NOW_YEAR}-01-01`,
      years: [{ year: NOW_YEAR, taxation: "SOLL", completeness: "COMPLETE" }],
      vatPeriod: "QUARTER",
      permanentExtension: false,
      creditorMode: "COLLECTIVE",
      missingAccounts: [] as { systemKey?: string; number: number; name: string; kind?: string }[],
      openingBalances: [{ accountNumber: 1200, cents: 50_000, side: "D" }],
    };
    const pv = await previewSetupCore(org.id, base);
    expect(pv.ok).toBe(true);
    if (!pv.ok) return;
    let next = 91_000_000;
    for (const g of pv.data.gaps.system) base.missingAccounts.push({ systemKey: g.systemKey, number: next++, name: g.name });
    for (const g of pv.data.gaps.datev) base.missingAccounts.push({ number: g.number, name: `Konto ${g.number}`, kind: g.kind });

    const before = await dbInternal.ledgerAccount.count({ where: { orgId: org.id } });
    const r = await completeSetupCore(org.id, "tester", base);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.data.accountsCreated).toBeGreaterThan(0);
      expect(r.data.yearsCreated).toEqual([NOW_YEAR]);
      expect(r.data.openingEntryId).not.toBeNull();
    }
    expect(await dbInternal.ledgerAccount.count({ where: { orgId: org.id } })).toBeGreaterThan(before);
    const view = await loadAccountingViewCore(org.id);
    expect(view).toMatchObject({ setUp: true, enabled: false, chart: "SKR03", canEnable: true, canEnableReason: null });
  });

  it("ungültige Eingabe: deutscher Zod-Text, keine Schreibwirkung", async () => {
    const org = await dbInternal.organization.create({ data: { legalName: "Oberfläche Fehler GmbH", addressLine1: "Weg 1", postalCode: "12345", city: "Teststadt" }, select: { id: true } });
    const r = await completeSetupCore(org.id, "tester", { chart: "SKR03", bookkeepingStart: "18.09.2026", years: [], vatPeriod: "QUARTER", permanentExtension: false, creditorMode: "COLLECTIVE" });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/Datum|Geschäftsjahr/);
    expect(await dbInternal.accountingSettings.count({ where: { orgId: org.id } })).toBe(0);
  });
});

describe("Einschalten", () => {
  it("vom Betreiber gesperrt (ACCOUNTING_ENABLE=0): Sperrtext", async () => {
    const o = await setupAccountingOrg({ year: YEAR, name: "Oberfläche Schalter GmbH" });
    const r = await setEnabledCore(o.orgId, "tester", { on: true }, { env: { ACCOUNTING_ENABLE: "0" } });
    expect(r).toEqual({ ok: false, error: expect.stringContaining("hat das Einschalten der Buchhaltung gesperrt") });
    expect((await loadAccountingViewCore(o.orgId, { env: { ACCOUNTING_ENABLE: "0" } })).canEnableReason).toBe("ENABLE_LOCKED");
    expect((await dbInternal.accountingSettings.findUnique({ where: { orgId: o.orgId }, select: { enabled: true } }))?.enabled).toBe(false);
  });

  it("nach der Einrichtung ohne DATEV-Bestätigung ein, danach wieder aus; ungültiger Schalter abgewiesen", async () => {
    const o = await setupAccountingOrg({ year: YEAR, name: "Oberfläche Schalter 2 GmbH" });
    const env = { ACCOUNTING_ENABLE: "1" };
    const on = await setEnabledCore(o.orgId, "tester", { on: true }, { env });
    expect(on.ok && on.data.enabled).toBe(true);
    const off = await setEnabledCore(o.orgId, "tester", { on: false }, { env });
    expect(off.ok && off.data.enabled).toBe(false);
    expect(await setEnabledCore(o.orgId, "tester", { on: "ja" }, { env })).toMatchObject({ ok: false });
  });
});

describe("Geschäftsjahre", () => {
  it("Folgejahr wie das Vorjahr, Versteuerung danach änderbar; Vollständigkeit nur mit Begründung", async () => {
    const o = await setupAccountingOrg({ year: YEAR, start: `${YEAR}-09-18`, name: "Oberfläche Jahre GmbH" });
    const view = await loadAccountingViewCore(o.orgId);
    const y = view.years.find((x) => x.year === YEAR);
    expect(y?.completeness).toBe("PARTIAL");
    expect(view.suggestion.year).toBe(Math.max(...view.years.map((v) => v.year)) + 1);

    const next = view.suggestion.year;
    const now = new Date(Date.UTC(YEAR, 10, 1, 12));
    expect(await createYearLikeLastCore(o.orgId, "tester", { year: "2400" }, { now })).toMatchObject({ ok: false });
    const created = await createYearLikeLastCore(o.orgId, "tester", { year: next }, { now });
    expect(created.ok && created.data.years.find((v) => v.year === next)).toMatchObject({ taxation: "SOLL", taxationLocked: false });
    expect(await setTaxationCore(o.orgId, "tester", { year: next, taxation: "" })).toMatchObject({ ok: false });
    const changed = await setTaxationCore(o.orgId, "tester", { year: next, taxation: "IST" });
    expect(changed.ok && changed.data.years.find((v) => v.year === next)?.taxation).toBe("IST");

    expect(await confirmYearCore(o.orgId, "tester", { year: YEAR, reason: "kurz" })).toMatchObject({ ok: false, error: expect.stringContaining("Begründung") });
    const ok = await confirmYearCore(o.orgId, "tester", { year: YEAR, reason: "Vorjahresdaten vollständig übernommen" });
    expect(ok.ok && ok.data.years.find((v) => v.year === YEAR)?.completeness).toBe("COMPLETE");
  });
});

describe("Journal und Jetzt buchen", () => {
  it("Jetzt buchen verarbeitet offene Aufgaben; Journal listet die Buchung mit Zeilen und Link", async () => {
    const inv = await mkPostingInvoice(live, ISSUE);
    const p = await pay(live, inv.id, inv.grossCents, PAID);
    const before = await loadAccountingViewCore(live.orgId);
    expect(before.tasks.PENDING).toBeGreaterThanOrEqual(2);

    const r = await runPostingCore(live.orgId, "tester", {});
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.data.posted).toBeGreaterThanOrEqual(2);
    expect((await loadAccountingViewCore(live.orgId)).tasks.PENDING).toBe(0);

    const list = await listJournalEntries(live.orgId, { year: YEAR });
    const entry = list.items.find((e) => e.origin === "INVOICE" && e.originId === inv.id);
    expect(entry?.lines.length).toBeGreaterThanOrEqual(3);
    const html = renderToStaticMarkup(
      createElement(JournalTable, { entries: list.items, accountNames: new Map([[1400, "Forderungen"]]), paymentInvoiceIds: new Map([[p.recorded.id, inv.id]]) }),
    );
    expect(html).toContain(`href="/rechnungen/${inv.id}"`);
    expect(html).toContain("Soll");
    expect(html).toContain("Haben");
    expect(html).toContain(`/${YEAR}`);
  });

  it("Lauf mit ungültigem Limit: deutscher Text", async () => {
    expect(await runPostingCore(live.orgId, "tester", { limit: 0 })).toMatchObject({ ok: false });
  });
});

describe("Bestandsaufbau", () => {
  it("ruft runAccountingBackfill mit Firma, Akteur, Zeit und Limit auf und gibt die Zahlen weiter", async () => {
    backfillMock.calls.length = 0;
    const r = await backfillCore(live.orgId, "tester", {});
    expect(r).toEqual({ ok: true, data: { enqueued: 4, posted: 3, blocked: 1, skipped: 0, remaining: 0 } });
    expect(backfillMock.calls).toHaveLength(1);
    const [orgId, opts] = backfillMock.calls[0] as [string, { actor: string; now: Date; limit: number }];
    expect(orgId).toBe(live.orgId);
    expect(opts.actor).toBe("backfill");
    expect(opts.now).toBeInstanceOf(Date);
    expect(opts.limit).toBe(500);
    const log = await dbInternal.activityLog.findMany({ where: { orgId: live.orgId, type: "ACCOUNTING_BACKFILL" }, select: { actor: true, entityType: true } });
    expect(log).toEqual([{ actor: "tester", entityType: "ACCOUNTING" }]);
  });

  it("ohne eingeschaltete Buchhaltung: fester Fehler, Lauf wird nicht gestartet", async () => {
    const off = await setupAccountingOrg({ year: YEAR, name: "Oberfläche Aus GmbH" });
    backfillMock.calls.length = 0;
    expect(await backfillCore(off.orgId, "tester", {})).toEqual({ ok: false, error: new AccountingError("NOT_ENABLED").message });
    expect(await runPostingCore(off.orgId, "tester", {})).toEqual({ ok: false, error: new AccountingError("NOT_ENABLED").message });
    expect(backfillMock.calls).toHaveLength(0);
    expect(await dbInternal.activityLog.count({ where: { orgId: off.orgId, type: "ACCOUNTING_BACKFILL" } })).toBe(0);
    const none = await dbInternal.organization.create({ data: { legalName: "Oberfläche Leer GmbH", addressLine1: "Weg 1", postalCode: "12345", city: "Teststadt" }, select: { id: true } });
    expect(await runPostingCore(none.id, "tester", {})).toEqual({ ok: false, error: new AccountingError("NOT_SET_UP").message });
  });

  it("Vorbedingung nicht erfüllt: fester Text", async () => {
    backfillMock.fail = "PRE";
    const r = await backfillCore(live.orgId, "tester", {});
    backfillMock.fail = null;
    expect(r).toEqual({ ok: false, error: new AccountingError("BACKFILL_PRECONDITION").message });
  });
});

describe("Actions verlangen eine Sitzung", () => {
  it("jede Action ohne Sitzung abgewiesen, keine Schreibwirkung", async () => {
    const a = await import("@/app/actions/accounting");
    const before = await dbInternal.journalEntry.count({ where: { orgId: live.orgId } });
    const calls = [
      a.previewAccountingSetupAction({}),
      a.completeAccountingSetupAction({}),
      a.setAccountingEnabledAction({ on: false }),
      a.createYearLikeLastAction({}),
      a.setTaxationAction({}),
      a.confirmFiscalYearCompleteAction({}),
      a.runPostingNowAction({}),
      a.runBackfillAction({}),
    ];
    for (const c of calls) await expect(c).rejects.toThrow("Nicht angemeldet.");
    expect(await dbInternal.journalEntry.count({ where: { orgId: live.orgId } })).toBe(before);
  });

  it("fremder Ursprung wird mit festem Text abgewiesen", async () => {
    const h = await import("next/headers");
    const spy = vi.spyOn(h, "headers").mockResolvedValue(new Headers({ host: "localhost:3000", "sec-fetch-site": "cross-site" }) as unknown as Awaited<ReturnType<typeof h.headers>>);
    const a = await import("@/app/actions/accounting");
    expect(await a.runPostingNowAction({})).toEqual({ ok: false, error: "Anfrage nicht zulässig." });
    spy.mockRestore();
  });
});
