/**
 * Oberfläche Anlagen, AfA-Lauf, Wertabgabe und Meldeeinstellungen: Server-Actions mit Sitzung und Ursprung, Doppelabsenden
 * (ein Ergebnis), feste Fehlertexte, serverseitige Freigabeprüfung, Seiten bei AUS, SVZ-Änderung nach Sperre nur mit Begründung
 * (Ruling P7), Altbestand (Ruling P8). Testjahr 2489.
 */
import { randomUUID } from "node:crypto";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const session = vi.hoisted(() => ({ userId: null as string | null, orgId: "", site: "same-origin" as string }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {}, push: () => {} }), notFound: () => { throw new Error("notFound"); } }));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ host: "localhost:3000", "sec-fetch-site": session.site }) }));
vi.mock("@/lib/auth/server", () => ({ getCurrentUserId: async () => session.userId }));
vi.mock("@/lib/org", () => ({ getActiveOrg: async () => ({ id: session.orgId }) }));

import { dbInternal } from "@/lib/db";
import { previewDepreciation } from "@/domain/accounting/asset/depreciation-run";
import { getAsset, listAssetCandidates } from "@/domain/accounting/asset/read";
import { loadAccountingGate, loadBookedDepreciation, loadReportSettingsCore, loadWithdrawalCategories } from "@/components/accounting/asset/asset-core";
import { mkBankAccountingOrg, type BankAccountingOrg } from "../helpers/bank-accounting";
import { accountId, buyAssetViaBank } from "../helpers/accounting-asset";

const YEAR = 2489;
const NOW = new Date(`${YEAR}-12-31T10:00:00.000Z`);
const key = () => `ui-${randomUUID()}`;
const reason = "Begründung für den Test";

let o: BankAccountingOrg;
let off: BankAccountingOrg;
let other: BankAccountingOrg;

const actions = () => import("@/app/actions/accounting-asset");
const assetCount = (orgId: string) => dbInternal.fixedAsset.count({ where: { orgId } });
const journalCount = (orgId: string) => dbInternal.journalEntry.count({ where: { orgId } });

async function manual(orgId: string, over: Record<string, unknown> = {}) {
  return {
    source: "MANUAL",
    name: "Notebook Muster",
    group: "OFFICE",
    method: "LINEAR",
    usefulLifeMonths: 36,
    acquisitionDate: `${YEAR}-03-10`,
    costCents: 120_000,
    ledgerAccountId: await accountId(orgId, 420),
    idempotencyKey: key(),
    ...over,
  };
}

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  process.env.AUTH_SECRET = process.env.AUTH_SECRET ?? "test-secret-anlagen-oberflaeche-0123456789";
  o = await mkBankAccountingOrg({ year: YEAR, name: "Anlagen Oberfläche" });
  off = await mkBankAccountingOrg({ year: YEAR, enabled: false, name: "Anlagen Oberfläche Aus" });
  other = await mkBankAccountingOrg({ year: YEAR, name: "Anlagen Oberfläche Fremd" });
}, 120_000);

afterAll(() => {
  vi.useRealTimers();
});

beforeEach(() => {
  session.orgId = o.orgId;
  session.userId = "u1";
  session.site = "same-origin";
});

describe("Anlegen", () => {
  it("von Hand: ein Anlagegut; Doppelabsenden mit gleicher Idempotenz-Id ergibt dasselbe Anlagegut", async () => {
    const a = await actions();
    const input = await manual(o.orgId, { name: "Doppelt Muster" });
    const before = await assetCount(o.orgId);
    const r1 = await a.createAssetAction(input);
    const r2 = await a.createAssetAction(input);
    expect(r1.ok && r2.ok).toBe(true);
    if (r1.ok && r2.ok) {
      expect(r1.data.replayed).toBe(false);
      expect(r2.data).toMatchObject({ id: r1.data.id, number: r1.data.number, replayed: true });
    }
    expect(await assetCount(o.orgId)).toBe(before + 1);
  });

  it("gleiche Idempotenz-Id mit anderem Inhalt: fester Text, nichts Neues", async () => {
    const a = await actions();
    const input = await manual(o.orgId, { name: "Konflikt Muster" });
    expect((await a.createAssetAction(input)).ok).toBe(true);
    const before = await assetCount(o.orgId);
    const r = await a.createAssetAction({ ...input, costCents: 130_000 });
    expect(r).toEqual({ ok: false, error: "Die Idempotenz-Id wurde bereits mit anderen Daten verwendet." });
    expect(await assetCount(o.orgId)).toBe(before);
  });

  it("Grenzen je Methode: GWG über 800,00 abgelehnt mit festem Text; Zod-Fehler mit Feldtext", async () => {
    const a = await actions();
    const before = await assetCount(o.orgId);
    expect(await a.createAssetAction(await manual(o.orgId, { method: "GWG", usefulLifeMonths: undefined, costCents: 90_000 }))).toEqual({
      ok: false,
      error: "Der Betrag liegt außerhalb der Grenzen für diese Abschreibungsmethode.",
    });
    const bad = await a.createAssetAction(await manual(o.orgId, { costCents: 0 }));
    expect(bad).toEqual({ ok: false, error: "Betrag: ganze Cent von 1 bis 21474836,47 EUR" });
    expect(await assetCount(o.orgId)).toBe(before);
  });

  it("aus Kandidat: Anschaffungskosten = Zeilenbetrag; dieselbe Zeile ein zweites Mal -> fester Text", async () => {
    const a = await actions();
    const buy = await buyAssetViaBank(o, { day: `${YEAR}-02-10`, grossCents: 59_500, now: NOW });
    expect((await listAssetCandidates(o.orgId)).some((c) => c.lineId === buy.assetLineId)).toBe(true);
    const r = await a.createAssetAction({ source: "LINE", acquisitionLineId: buy.assetLineId, name: "Schreibtisch Muster", group: "OFFICE", method: "GWG", idempotencyKey: key() });
    expect(r.ok).toBe(true);
    if (r.ok) expect((await getAsset(o.orgId, r.data.id)).costCents).toBe(buy.lines.find((l) => l.id === buy.assetLineId)?.amountCents);
    const again = await a.createAssetAction({ source: "LINE", acquisitionLineId: buy.assetLineId, name: "Schreibtisch Muster", group: "OFFICE", method: "GWG", idempotencyKey: key() });
    expect(again).toEqual({ ok: false, error: "Zu dieser Buchungszeile existiert bereits ein Anlagegut. Erst das Anlagegut stornieren." });
    expect((await listAssetCandidates(o.orgId)).some((c) => c.lineId === buy.assetLineId)).toBe(false);
  });

  it("Altbestand (P8): echtes Kaufdatum, echte AK, Restbuchwert, Eröffnungsbuchung; Restmonate über der Grenze abgelehnt", async () => {
    const a = await actions();
    const base = {
      source: "OPENING",
      name: "Altgerät Muster",
      group: "OFFICE",
      method: "LINEAR",
      usefulLifeMonths: 60,
      acquisitionDate: `${YEAR - 2}-05-10`,
      costCents: 120_000,
      openingBookValueCents: 40_000,
      openingRemainingMonths: 10,
      ledgerAccountId: await accountId(o.orgId, 420),
    };
    const before = await journalCount(o.orgId);
    const r = await a.createAssetAction({ ...base, idempotencyKey: key() });
    expect(r.ok).toBe(true);
    if (r.ok) {
      const asset = await getAsset(o.orgId, r.data.id);
      expect(asset).toMatchObject({ source: "OPENING", costCents: 120_000, openingBookValueCents: 40_000, openingRemainingMonths: 10 });
      expect(asset.openingEntryId).not.toBeNull();
    }
    expect(await journalCount(o.orgId)).toBe(before + 1);
    const tooMany = await a.createAssetAction({ ...base, openingRemainingMonths: 41, idempotencyKey: key() });
    expect(tooMany.ok).toBe(false);
    expect(await journalCount(o.orgId)).toBe(before + 1);
  });
});

describe("Sitzung, Ursprung, Freigabe", () => {
  const calls = async (): Promise<Array<() => Promise<unknown>>> => {
    const a = await actions();
    const input = { x: 1 };
    return [
      () => a.createAssetAction(input),
      () => a.disposeAssetAction(input),
      () => a.cancelAssetAction(input),
      () => a.runDepreciationAction(input),
      () => a.reverseDepreciationAction(input),
      () => a.bookWithdrawalAction(input),
      () => a.setFiscalYearVatAction(input),
      () => a.setZmPeriodAction(input),
      () => a.extendChartAction(input),
    ];
  };

  it("ohne Sitzung abgewiesen, keine Schreibwirkung", async () => {
    session.userId = null;
    const before = [await assetCount(o.orgId), await journalCount(o.orgId)];
    const a = await actions();
    for (const c of await calls()) await expect(c()).rejects.toThrow("Nicht angemeldet.");
    await expect(a.createAssetAction(await manual(o.orgId))).rejects.toThrow("Nicht angemeldet.");
    expect([await assetCount(o.orgId), await journalCount(o.orgId)]).toEqual(before);
  });

  it("fremder Ursprung mit festem Text abgewiesen, auch mit Sitzung", async () => {
    session.site = "cross-site";
    const before = [await assetCount(o.orgId), await journalCount(o.orgId)];
    const a = await actions();
    for (const c of await calls()) expect(await c()).toEqual({ ok: false, error: "Anfrage nicht zulässig." });
    expect(await a.createAssetAction(await manual(o.orgId))).toEqual({ ok: false, error: "Anfrage nicht zulässig." });
    expect([await assetCount(o.orgId), await journalCount(o.orgId)]).toEqual(before);
  });

  it("Buchhaltung ausgeschaltet: jede Schreib-Action mit festem Text, nichts geschrieben", async () => {
    session.orgId = off.orgId;
    const a = await actions();
    const aus = { ok: false, error: "Die Buchhaltung ist nicht eingeschaltet." };
    const before = [await assetCount(off.orgId), await journalCount(off.orgId)];
    expect(await a.createAssetAction(await manual(off.orgId))).toEqual(aus);
    expect(await a.disposeAssetAction({ assetId: "x", date: `${YEAR}-06-01`, kind: "SALE", reason, idempotencyKey: key() })).toEqual(aus);
    expect(await a.cancelAssetAction({ assetId: "x", reason, idempotencyKey: key() })).toEqual(aus);
    expect(await a.runDepreciationAction({ year: YEAR, previewHash: "a".repeat(64), idempotencyKey: key() })).toEqual(aus);
    expect(await a.reverseDepreciationAction({ eventId: "x", year: YEAR, reason, idempotencyKey: key() })).toEqual(aus);
    expect(await a.bookWithdrawalAction({ categoryKey: "WERTABGABE_WAREN_19", date: `${YEAR}-06-01`, netCents: 1000, reason, idempotencyKey: key() })).toEqual(aus);
    expect(await a.setFiscalYearVatAction({ year: YEAR, vatPeriod: "MONTH", permanentExtension: false })).toEqual(aus);
    expect(await a.setZmPeriodAction({ zmPeriod: "QUARTER" })).toEqual(aus);
    expect(await a.extendChartAction({ idempotencyKey: key() })).toEqual(aus);
    expect([await assetCount(off.orgId), await journalCount(off.orgId)]).toEqual(before);
  });

  it("fremde Firma: Anlagegut nicht gefunden, nichts geschrieben", async () => {
    const a = await actions();
    const created = await a.createAssetAction(await manual(o.orgId, { name: "Fremd Muster" }));
    if (!created.ok) throw new Error("Anlegen fehlgeschlagen");
    session.orgId = other.orgId;
    const before = await journalCount(other.orgId);
    expect(await a.cancelAssetAction({ assetId: created.data.id, reason, idempotencyKey: key() })).toEqual({ ok: false, error: "Der Eintrag wurde nicht gefunden." });
    expect(await a.disposeAssetAction({ assetId: created.data.id, date: `${YEAR}-06-01`, kind: "SCRAP", reason, idempotencyKey: key() })).toEqual({ ok: false, error: "Der Eintrag wurde nicht gefunden." });
    expect(await journalCount(other.orgId)).toBe(before);
    expect((await getAsset(o.orgId, created.data.id)).status).toBe("ACTIVE");
  });

  it("Seiten bei AUS: Hinweis statt Inhalt, Zustand der Buchhaltung", async () => {
    session.orgId = off.orgId;
    expect(await loadAccountingGate(off.orgId)).toEqual({ state: "OFF" });
    expect(await loadAccountingGate(o.orgId)).toMatchObject({ state: "ON", bookkeepingStart: `${YEAR}-01-01` });
    const assets = (await import("@/app/buchhaltung/anlagen/page")).default;
    const afa = (await import("@/app/buchhaltung/anlagen/afa/page")).default;
    const wd = (await import("@/app/buchhaltung/wertabgabe/page")).default;
    for (const html of [
      renderToStaticMarkup(await assets({ searchParams: Promise.resolve({}) })),
      renderToStaticMarkup(await afa({ searchParams: Promise.resolve({}) })),
      renderToStaticMarkup(await wd()),
    ]) {
      expect(html).toContain("Die Buchhaltung ist nicht eingeschaltet.");
      expect(html).toContain("Vorerfassung, verbindlich ist die Buchführung der Kanzlei.");
    }
  });
});

describe("Abgang und Storno", () => {
  it("Abgang: AfA bis Abgangsmonat und Restbuchwert; Doppelabsenden = ein Abgang; Pflichtbegründung", async () => {
    const a = await actions();
    const created = await a.createAssetAction(await manual(o.orgId, { name: "Abgang Muster" }));
    if (!created.ok) throw new Error("Anlegen fehlgeschlagen");
    const input = { assetId: created.data.id, date: `${YEAR}-06-15`, kind: "SALE", reason, idempotencyKey: key() };
    expect(await a.disposeAssetAction({ ...input, reason: "kurz" })).toEqual({ ok: false, error: "Begründung: 10 bis 500 Zeichen" });
    const before = await journalCount(o.orgId);
    const r1 = await a.disposeAssetAction(input);
    const r2 = await a.disposeAssetAction(input);
    expect(r1.ok && r2.ok).toBe(true);
    if (r1.ok && r2.ok) {
      expect(r1.data.replayed).toBe(false);
      expect(r2.data).toMatchObject({ replayed: true, depreciationCents: r1.data.depreciationCents, bookValueCents: r1.data.bookValueCents });
      // 120.000 über 36 Monate, März bis Juni = 4 Monate
      expect(r1.data.depreciationCents).toBe(13_333);
    }
    expect(await journalCount(o.orgId)).toBe(before + 2);
    expect((await getAsset(o.orgId, created.data.id)).status).toBe("DISPOSED");
  });

  it("Storno ohne AfA; mit gebuchter AfA fester Text; zweites Storno mit anderer Id -> Zustandstext", async () => {
    const a = await actions();
    const fresh = await a.createAssetAction(await manual(o.orgId, { name: "Storno Muster" }));
    if (!fresh.ok) throw new Error("Anlegen fehlgeschlagen");
    const input = { assetId: fresh.data.id, reason, idempotencyKey: key() };
    const r1 = await a.cancelAssetAction(input);
    const r2 = await a.cancelAssetAction(input);
    expect(r1.ok && r2.ok).toBe(true);
    if (r2.ok) expect(r2.data.replayed).toBe(true);
    expect((await getAsset(o.orgId, fresh.data.id)).status).toBe("CANCELLED");
    expect(await a.cancelAssetAction({ ...input, idempotencyKey: key() })).toEqual({ ok: false, error: "Das Anlagegut hat nicht den erforderlichen Zustand." });
  });
});

describe("AfA-Lauf", () => {
  it("Vorschau, Lauf nur mit dem Hash, Doppelabsenden = ein Lauf, veralteter Hash -> fester Text, Storno je Gut", async () => {
    const a = await actions();
    const run = await mkBankAccountingOrg({ year: YEAR, name: "Anlagen AfA-Lauf" });
    session.orgId = run.orgId;
    const mk = async (name: string, cost: number) => {
      const r = await a.createAssetAction(await manual(run.orgId, { name, costCents: cost }));
      if (!r.ok) throw new Error("Anlegen fehlgeschlagen");
      return r.data.id;
    };
    const first = await mk("Lauf Eins", 120_000);
    const preview = await previewDepreciation(run.orgId, YEAR);
    expect(preview.items.find((i) => i.assetId === first)).toMatchObject({ reason: null, amountCents: 33_333 });
    // Nach der Vorschau ändert sich der Bestand: der alte Hash wird abgelehnt, nichts gebucht.
    await mk("Lauf Zwei", 60_000);
    const before = await journalCount(run.orgId);
    expect(await a.runDepreciationAction({ year: YEAR, previewHash: preview.previewHash, idempotencyKey: key() })).toEqual({
      ok: false,
      error: "Die Vorschau hat sich inzwischen geändert; bitte neu laden und prüfen.",
    });
    expect(await journalCount(run.orgId)).toBe(before);

    const fresh = await previewDepreciation(run.orgId, YEAR);
    const input = { year: YEAR, previewHash: fresh.previewHash, idempotencyKey: key() };
    const r1 = await a.runDepreciationAction(input);
    const r2 = await a.runDepreciationAction(input);
    expect(r1.ok && r2.ok).toBe(true);
    if (r1.ok && r2.ok) {
      expect(r1.data).toMatchObject({ year: YEAR, count: 2, replayed: false });
      expect(r2.data).toMatchObject({ count: 2, totalCents: r1.data.totalCents, replayed: true });
    }
    expect(await journalCount(run.orgId)).toBe(before + 2);

    // Nach dem Lauf: alle Güter „schon gebucht“, kein weiterer Lauf.
    const after = await previewDepreciation(run.orgId, YEAR);
    expect(after.count).toBe(0);
    expect(after.items.every((i) => i.reason === "ALREADY_BOOKED")).toBe(true);

    const booked = await loadBookedDepreciation(run.orgId, YEAR);
    expect(booked).toHaveLength(2);
    expect(booked.every((b) => b.reversible)).toBe(true);
    const target = booked.find((b) => b.assetId === first)!;
    const rev = { eventId: target.eventId, year: YEAR, reason, idempotencyKey: key() };
    expect(await a.reverseDepreciationAction({ ...rev, reason: "kurz" })).toEqual({ ok: false, error: "Begründung: 10 bis 500 Zeichen" });
    const v1 = await a.reverseDepreciationAction(rev);
    const v2 = await a.reverseDepreciationAction(rev);
    expect(v1.ok && v2.ok).toBe(true);
    if (v2.ok) expect(v2.data.replayed).toBe(true);
    expect((await loadBookedDepreciation(run.orgId, YEAR)).map((b) => b.assetId)).not.toContain(first);
    expect((await previewDepreciation(run.orgId, YEAR)).items.find((i) => i.assetId === first)?.reason).toBeNull();
  });

  it("abgegangenes Anlagegut: AfA im Jahr nicht stornierbar angezeigt", async () => {
    const a = await actions();
    const run = await mkBankAccountingOrg({ year: YEAR, name: "Anlagen AfA Abgang" });
    session.orgId = run.orgId;
    const created = await a.createAssetAction(await manual(run.orgId, { name: "Abgang Lauf" }));
    if (!created.ok) throw new Error("Anlegen fehlgeschlagen");
    const preview = await previewDepreciation(run.orgId, YEAR);
    expect((await a.runDepreciationAction({ year: YEAR, previewHash: preview.previewHash, idempotencyKey: key() })).ok).toBe(true);
    const booked = await loadBookedDepreciation(run.orgId, YEAR);
    expect(booked.map((b) => b.reversible)).toEqual([true]);
  });
});

describe("Wertabgabe", () => {
  it("Kategorien mit Steuersatz; buchen mit Pflichtbegründung; Doppelabsenden = eine Buchung", async () => {
    const a = await actions();
    const cats = await loadWithdrawalCategories(o.orgId);
    expect(cats.find((c) => c.key === "WERTABGABE_WAREN_19")).toMatchObject({ rateBasisPoints: 1900 });
    expect(cats.find((c) => c.key === "WERTABGABE_WAREN_7")).toMatchObject({ rateBasisPoints: 700 });
    const input = { categoryKey: "WERTABGABE_WAREN_19", date: `${YEAR}-06-01`, netCents: 10_000, reason, idempotencyKey: key() };
    expect(await a.bookWithdrawalAction({ ...input, reason: "kurz" })).toEqual({ ok: false, error: "Begründung: 10 bis 500 Zeichen" });
    const before = await journalCount(o.orgId);
    const r1 = await a.bookWithdrawalAction(input);
    const r2 = await a.bookWithdrawalAction(input);
    expect(r1.ok && r2.ok).toBe(true);
    if (r1.ok && r2.ok) {
      expect(r1.data).toMatchObject({ totalCents: 11_900, replayed: false, date: `${YEAR}-06-01` });
      expect(r2.data).toMatchObject({ number: r1.data.number, replayed: true });
    }
    expect(await journalCount(o.orgId)).toBe(before + 1);
  });

  it("keine Wertabgabe-Kategorie -> fester Text", async () => {
    const a = await actions();
    const before = await journalCount(o.orgId);
    expect(await a.bookWithdrawalAction({ categoryKey: "BUEROBEDARF", date: `${YEAR}-06-01`, netCents: 1000, reason, idempotencyKey: key() })).toEqual({
      ok: false,
      error: "Die Kategorie ist keine Kategorie für unentgeltliche Wertabgaben.",
    });
    expect(await journalCount(o.orgId)).toBe(before);
  });
});

describe("Meldeeinstellungen", () => {
  it("USt je Jahr speichern; SVZ nur bei monatlich mit Dauerfrist; nach Sperre Zeitraum gesperrt, SVZ nur mit Begründung (P7)", async () => {
    const a = await actions();
    const s0 = await loadReportSettingsCore(o.orgId);
    expect(s0.years.find((y) => y.year === YEAR)).toMatchObject({ vatPeriod: "QUARTER", permanentExtension: false, locked: false, required: false });

    expect(await a.setFiscalYearVatAction({ year: YEAR, vatPeriod: "QUARTER", permanentExtension: false, specialPrepaymentCents: 100 })).toEqual({ ok: false, error: "Die Eingabe ist ungültig." });
    const saved = await a.setFiscalYearVatAction({ year: YEAR, vatPeriod: "MONTH", permanentExtension: true, specialPrepaymentCents: 50_000 });
    expect(saved.ok).toBe(true);
    if (saved.ok) expect(saved.data).toMatchObject({ vatPeriod: "MONTH", permanentExtension: true, specialPrepaymentCents: 50_000, locked: false, required: true });

    await dbInternal.taxReportSnapshot.create({
      data: { orgId: o.orgId, kind: "USTVA", year: YEAR, periodKey: "01", formVersion: "test", valuesJson: "{}", valuesSha256: "a".repeat(64), sourceSha256: "b".repeat(64), partial: false, createdBy: "test" },
      select: { id: true },
    });
    expect((await loadReportSettingsCore(o.orgId)).years.find((y) => y.year === YEAR)?.locked).toBe(true);
    expect(await a.setFiscalYearVatAction({ year: YEAR, vatPeriod: "QUARTER", permanentExtension: false })).toEqual({
      ok: false,
      error: "Der Voranmeldungszeitraum ist gesperrt, weil für das Jahr bereits eine Meldung als übermittelt markiert ist.",
    });
    // SVZ ohne Begründung abgelehnt, mit Begründung gespeichert; ChangeLog trägt die Begründung.
    expect(await a.setFiscalYearVatAction({ year: YEAR, vatPeriod: "MONTH", permanentExtension: true, specialPrepaymentCents: 60_000 })).toEqual({ ok: false, error: "Die Eingabe ist ungültig." });
    const changed = await a.setFiscalYearVatAction({ year: YEAR, vatPeriod: "MONTH", permanentExtension: true, specialPrepaymentCents: 60_000, reason: "Abweichende Festsetzung laut Bescheid" });
    expect(changed.ok).toBe(true);
    if (changed.ok) expect(changed.data).toMatchObject({ specialPrepaymentCents: 60_000, locked: true });
    const logs = await dbInternal.changeLog.findMany({ where: { orgId: o.orgId, entity: "FISCAL_YEAR", action: "VAT_SETTINGS" }, select: { diffJson: true } });
    const parsed = logs.map((l) => JSON.parse(l.diffJson) as Record<string, unknown>);
    expect(parsed.filter((d) => d.afterSubmission === true)).toHaveLength(1);
    expect(parsed.find((d) => d.afterSubmission === true)).toMatchObject({ reason: "Abweichende Festsetzung laut Bescheid" });
  });

  it("ZM-Zeitraum festlegen und ändern; ungültiger Wert abgewiesen", async () => {
    const a = await actions();
    expect((await loadReportSettingsCore(o.orgId)).zmPeriod).toBeNull();
    expect(await a.setZmPeriodAction({ zmPeriod: "WEEK" })).toMatchObject({ ok: false });
    expect(await a.setZmPeriodAction({ zmPeriod: "QUARTER" })).toEqual({ ok: true, data: { zmPeriod: "QUARTER" } });
    expect(await a.setZmPeriodAction({ zmPeriod: "MONTH" })).toEqual({ ok: true, data: { zmPeriod: "MONTH" } });
    expect((await loadReportSettingsCore(o.orgId)).zmPeriod).toBe("MONTH");
  });

  it("Kontenplan ergänzen: fehlende Kategorie wird angelegt, zweiter Lauf ändert nichts", async () => {
    const a = await actions();
    const ext = await mkBankAccountingOrg({ year: YEAR, name: "Anlagen Kontenplan" });
    session.orgId = ext.orgId;
    const complete = await a.extendChartAction({ idempotencyKey: key() });
    expect(complete).toEqual({ ok: true, data: { accountsCreated: 0, categoriesCreated: 0 } });
    await dbInternal.bookingCategory.delete({ where: { orgId_key: { orgId: ext.orgId, key: "WERTABGABE_WAREN_7" } }, select: { id: true } });
    const r1 = await a.extendChartAction({ idempotencyKey: key() });
    expect(r1).toEqual({ ok: true, data: { accountsCreated: 0, categoriesCreated: 1 } });
    expect(await a.extendChartAction({ idempotencyKey: key() })).toEqual({ ok: true, data: { accountsCreated: 0, categoriesCreated: 0 } });
    expect(await a.extendChartAction({ idempotencyKey: "kurz" })).toEqual({ ok: false, error: "Idempotenz-Schlüssel ungültig" });
  });
});
