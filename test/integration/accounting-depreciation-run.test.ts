/**
 * AfA-Jahreslauf (Plan 24d D9): Vorschau mit Server-Hash, Buchung je Anlagegut zum 31.12. (Berlin), genau einmal je Gut und
 * Jahr (eventKey DEPR:<asset>:<jahr>:<generation>), Storno je Anlagegut-Jahr, Herkunftssperre im allgemeinen Journal-Storno.
 * Testjahre 2478–2480 (Sammelposten bis 2482, nur Geschäftsjahre eigener Test-Firmen, keine Belegnummern).
 */
import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { dbInternal } from "@/lib/db";
import { AccountingError } from "@/domain/accounting/errors";
import { NotFoundError } from "@/domain/errors";
import { createFixedAsset } from "@/domain/accounting/asset/create";
import { disposeFixedAsset } from "@/domain/accounting/asset/dispose";
import { getAsset } from "@/domain/accounting/asset/read";
import { previewDepreciation, reverseDepreciation, runDepreciation } from "@/domain/accounting/asset/depreciation-run";
import { reverseJournalEntry } from "@/domain/accounting/manual-entry";
import { verifyOrgChain } from "@/domain/audit/verify-chain";
import { setupAccountingOrg } from "../helpers/accounting";
import { closeMonth, linesOf, reopenMonth } from "../helpers/bank-accounting";
import { accountId, addFiscalYear } from "../helpers/accounting-asset";

const key = () => `afa-${randomUUID()}`;
const at = (iso: string) => ({ now: new Date(iso) });
const reason = "AfA falsch gebucht, neu laufen";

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

async function linear(orgId: string, date: string, costCents: number, months: number, now: { now: Date }, extra: Record<string, unknown> = {}): Promise<string> {
  const r = await createFixedAsset(
    orgId,
    { source: "MANUAL", acquisitionDate: date, costCents, ledgerAccountId: await accountId(orgId, 420), name: "Gerät Muster", group: "OFFICE", method: "LINEAR", usefulLifeMonths: months, idempotencyKey: key(), ...extra },
    "tester",
    now,
  );
  return r.asset.id;
}

async function gwg(orgId: string, date: string, costCents: number, now: { now: Date }): Promise<string> {
  const r = await createFixedAsset(orgId, { source: "MANUAL", acquisitionDate: date, costCents, ledgerAccountId: await accountId(orgId, 420), name: "Kleingerät Muster", group: "OFFICE", method: "GWG", idempotencyKey: key() }, "tester", now);
  return r.asset.id;
}

/** Vorschau und Lauf mit dem angezeigten Hash. */
async function previewAndRun(orgId: string, year: number, now: { now: Date }) {
  const p = await previewDepreciation(orgId, year, now);
  const r = await runDepreciation(orgId, { year, previewHash: p.previewHash, idempotencyKey: key() }, "tester", now);
  return { p, r };
}

/** Aktive (nicht gegengebuchte) AfA-Ereignisse eines Guts. */
async function activeDepreciation(orgId: string, assetId: string) {
  const events = await dbInternal.assetEvent.findMany({ where: { orgId, assetId }, select: { id: true, kind: true, year: true, amountCents: true, reversesEventId: true, eventKey: true, journalEntryId: true } });
  const reversed = new Set(events.filter((e) => e.kind === "REVERSAL").map((e) => e.reversesEventId));
  return events.filter((e) => e.kind === "DEPRECIATION" && !reversed.has(e.id));
}

const sumOf = (rows: readonly { amountCents: number }[]) => rows.reduce((s, r) => s + r.amountCents, 0);
const journalCount = (orgId: string) => dbInternal.journalEntry.count({ where: { orgId } });
const eventCount = (orgId: string) => dbInternal.assetEvent.count({ where: { orgId } });

describe("Jahreslauf über mehrere Jahre: linear, Sammelposten, GWG, Altbestand", () => {
  let orgId: string;
  const ids = { linear: "", pool: "", gwg: "", opening: "" };

  beforeAll(async () => {
    orgId = (await setupAccountingOrg({ year: 2478, start: "2478-01-01", enabled: true, name: "AfA Lauf Jahre" })).orgId;
    for (const y of [2479, 2480, 2481, 2482]) await addFiscalYear(orgId, y);
    const create = at("2479-06-15T08:00:00.000Z");
    ids.linear = await linear(orgId, "2478-03-15", 120_000, 24, create);
    ids.pool = (
      await createFixedAsset(orgId, { source: "MANUAL", acquisitionDate: "2478-04-01", costCents: 50_000, ledgerAccountId: await accountId(orgId, 485), name: "Sammelgut Muster", group: "OFFICE", method: "POOL", idempotencyKey: key() }, "tester", create)
    ).asset.id;
    ids.gwg = await gwg(orgId, "2479-02-10", 70_000, create);
    ids.opening = (
      await createFixedAsset(
        orgId,
        { source: "OPENING", acquisitionDate: "2476-05-10", costCents: 90_000, openingBookValueCents: 54_000, openingRemainingMonths: 30, ledgerAccountId: await accountId(orgId, 420), name: "Altgerät Muster", group: "OFFICE", method: "LINEAR", usefulLifeMonths: 60, idempotencyKey: key() },
        "tester",
        create,
      )
    ).asset.id;
  }, 180_000);

  it("2478: Vorschau je Gut mit Betrag und Konten, Hash stabil; Lauf bucht zum 31.12. Berlin, ChangeLog mit Jahr, Anzahl, Summe", async () => {
    const now = at("2479-01-10T08:00:00.000Z");
    const p = await previewDepreciation(orgId, 2478, now);
    expect(p.previewHash).toMatch(/^[0-9a-f]{64}$/);
    expect((await previewDepreciation(orgId, 2478, now)).previewHash).toBe(p.previewHash);
    expect(p.bookingDate).toBe("2478-12-31");
    expect(p.blockers).toEqual([]);
    expect(p.items.map((i) => [i.assetId, i.amountCents, i.debitAccount, i.creditAccount, i.reason])).toEqual([
      [ids.linear, 50_000, 4830, 420, null],
      [ids.pool, 10_000, 4862, 485, null],
      [ids.opening, 21_600, 4830, 420, null],
    ]);
    expect(p).toMatchObject({ count: 3, totalCents: 81_600 });

    const before = await journalCount(orgId);
    const input = { year: 2478, previewHash: p.previewHash, idempotencyKey: key() };
    const r = await runDepreciation(orgId, input, "tester", now);
    expect(r).toMatchObject({ year: 2478, count: 3, totalCents: 81_600, replayed: false });
    expect(await journalCount(orgId)).toBe(before + 3);
    const ev = r.events.find((e) => e.assetId === ids.linear)!;
    const entry = await dbInternal.journalEntry.findUniqueOrThrow({ where: { id: ev.journalEntryId }, select: { origin: true, originId: true, bookingDate: true, documentDate: true } });
    expect(entry).toMatchObject({ origin: "ASSET", originId: ev.eventId });
    expect(entry.bookingDate.toISOString()).toBe("2478-12-30T23:00:00.000Z");
    expect(await linesOf(ev.journalEntryId)).toEqual([
      [4830, "D", 50_000],
      [420, "C", 50_000],
    ]);
    const event = await dbInternal.assetEvent.findUniqueOrThrow({ where: { id: ev.eventId }, select: { kind: true, year: true, eventKey: true, months: true, amountCents: true } });
    expect(event).toEqual({ kind: "DEPRECIATION", year: 2478, eventKey: `DEPR:${ids.linear}:2478:0`, months: 10, amountCents: 50_000 });
    const log = await dbInternal.changeLog.findFirstOrThrow({ where: { orgId, entity: "DEPRECIATION_RUN", entityId: r.runId }, select: { action: true, diffJson: true } });
    expect(JSON.parse(log.diffJson)).toMatchObject({ year: 2478, count: 3, totalCents: 81_600 });
    expect(log.diffJson).not.toContain("Muster");

    // Replay: gleiche Eingabe -> gleiches Ergebnis, nichts neu; gleiche Id mit anderem Hash -> Konflikt.
    const again = await runDepreciation(orgId, input, "tester", now);
    expect(again).toMatchObject({ replayed: true, runId: r.runId, count: 3, totalCents: 81_600 });
    expect(again.events).toEqual(r.events);
    expect(await journalCount(orgId)).toBe(before + 3);
    expect(await code(runDepreciation(orgId, { ...input, previewHash: "0".repeat(64) }, "tester", now))).toBe("IDEMPOTENCY_CONFLICT");

    // Zweiter Lauf im selben Jahr: alles schon gebucht, nichts neu.
    const second = await previewDepreciation(orgId, 2478, now);
    expect(second.items.map((i) => i.reason)).toEqual(["ALREADY_BOOKED", "ALREADY_BOOKED", "ALREADY_BOOKED"]);
    expect(second).toMatchObject({ count: 0, totalCents: 0 });
    const events = await eventCount(orgId);
    const none = await runDepreciation(orgId, { year: 2478, previewHash: second.previewHash, idempotencyKey: key() }, "tester", now);
    expect(none).toMatchObject({ count: 0, totalCents: 0, events: [] });
    expect(await journalCount(orgId)).toBe(before + 3);
    expect(await eventCount(orgId)).toBe(events);
  });

  it("2479 bis 2482: Σ je Gut = Anschaffungskosten bzw. Restbuchwert, Buchwert danach 0, GWG auf Sofortabschreibung", async () => {
    const y2479 = await previewAndRun(orgId, 2479, at("2480-01-10T08:00:00.000Z"));
    expect(y2479.p.items.map((i) => [i.assetId, i.amountCents, i.debitAccount])).toEqual([
      [ids.linear, 60_000, 4830],
      [ids.pool, 10_000, 4862],
      [ids.gwg, 70_000, 4855],
      [ids.opening, 21_600, 4830],
    ]);
    expect(y2479.r).toMatchObject({ count: 4, totalCents: 161_600 });
    expect((await previewAndRun(orgId, 2480, at("2481-01-10T08:00:00.000Z"))).r).toMatchObject({ count: 3, totalCents: 30_800 });
    expect((await previewAndRun(orgId, 2481, at("2482-01-10T08:00:00.000Z"))).r).toMatchObject({ count: 1, totalCents: 10_000 });
    expect((await previewAndRun(orgId, 2482, at("2483-01-10T08:00:00.000Z"))).r).toMatchObject({ count: 1, totalCents: 10_000 });

    expect(sumOf(await activeDepreciation(orgId, ids.linear))).toBe(120_000);
    expect(sumOf(await activeDepreciation(orgId, ids.pool))).toBe(50_000);
    expect(sumOf(await activeDepreciation(orgId, ids.gwg))).toBe(70_000);
    expect(sumOf(await activeDepreciation(orgId, ids.opening))).toBe(54_000);
    for (const id of Object.values(ids)) {
      const a = await getAsset(orgId, id, at("2483-01-10T08:00:00.000Z"));
      expect(a.bookValueCents).toBe(0);
      expect(a.plan.every((p) => p.plannedCents === p.bookedCents)).toBe(true);
    }
    expect((await verifyOrgChain(orgId, "UI")).valid).toBe(true);
  });
});

describe("Lauf: Vorschau veraltet, Zeitpunkt, Periode, Konto fehlt, Abgang, Storno", () => {
  let orgId: string;
  let otherOrg: string;
  const ids = { x1: "", x2: "", x3: "" };

  beforeAll(async () => {
    orgId = (await setupAccountingOrg({ year: 2478, start: "2478-01-01", enabled: true, name: "AfA Lauf Fälle" })).orgId;
    otherOrg = (await setupAccountingOrg({ year: 2478, start: "2478-01-01", enabled: true, name: "AfA Lauf Fremd" })).orgId;
    for (const y of [2479, 2480]) await addFiscalYear(orgId, y);
    const create = at("2478-07-01T08:00:00.000Z");
    ids.x1 = await linear(orgId, "2478-02-01", 36_000, 36, create);
    ids.x3 = await gwg(orgId, "2478-06-01", 50_000, create);
  }, 180_000);

  it("Vorschau veraltet -> PREVIEW_CHANGED, zu früh -> BOOKING_DATE_INVALID, Dezember geschlossen -> PERIOD_CLOSED, nichts geschrieben", async () => {
    const now = at("2479-01-10T08:00:00.000Z");
    const stale = await previewDepreciation(orgId, 2478, now);
    ids.x2 = await linear(orgId, "2478-03-01", 24_000, 24, at("2478-07-01T08:00:00.000Z"));
    const journal = await journalCount(orgId);
    expect(await code(runDepreciation(orgId, { year: 2478, previewHash: stale.previewHash, idempotencyKey: key() }, "tester", now))).toBe("PREVIEW_CHANGED");

    const early = at("2478-12-15T08:00:00.000Z");
    const pe = await previewDepreciation(orgId, 2478, early);
    expect(pe.blockers).toContain("BOOKING_DATE_INVALID");
    expect(await code(runDepreciation(orgId, { year: 2478, previewHash: pe.previewHash, idempotencyKey: key() }, "tester", early))).toBe("BOOKING_DATE_INVALID");

    await closeMonth(orgId, 2478, 12);
    const pc = await previewDepreciation(orgId, 2478, now);
    expect(pc.blockers).toEqual(["PERIOD_CLOSED"]);
    expect(await code(runDepreciation(orgId, { year: 2478, previewHash: pc.previewHash, idempotencyKey: key() }, "tester", now))).toBe("PERIOD_CLOSED");
    await reopenMonth(orgId, 2478, 12);

    expect(await journalCount(orgId)).toBe(journal);
    expect(await eventCount(orgId)).toBe(0);
    expect(await dbInternal.changeLog.count({ where: { orgId, entity: "DEPRECIATION_RUN" } })).toBe(0);
  });

  it("Konto fehlt -> Gut mit Grund ausgelassen, übrige gebucht; danach nachholbar", async () => {
    const now = at("2479-01-10T08:00:00.000Z");
    await dbInternal.ledgerAccount.updateMany({ where: { orgId, number: 4855 }, data: { archived: true } });
    const p = await previewDepreciation(orgId, 2478, now);
    expect(p.items.map((i) => [i.assetId, i.amountCents, i.reason])).toEqual([
      [ids.x1, 11_000, null],
      [ids.x3, 50_000, "ACCOUNT_MISSING"],
      [ids.x2, 10_000, null],
    ]);
    expect(p.items.find((i) => i.assetId === ids.x3)).toMatchObject({ debitAccount: null, generation: null });
    const r = await runDepreciation(orgId, { year: 2478, previewHash: p.previewHash, idempotencyKey: key() }, "tester", now);
    expect(r).toMatchObject({ count: 2, totalCents: 21_000 });
    expect(await activeDepreciation(orgId, ids.x3)).toEqual([]);

    await dbInternal.ledgerAccount.updateMany({ where: { orgId, number: 4855 }, data: { archived: false } });
    const later = await previewAndRun(orgId, 2478, now);
    expect(later.p.items.map((i) => i.reason)).toEqual(["ALREADY_BOOKED", null, "ALREADY_BOOKED"]);
    expect(later.r).toMatchObject({ count: 1, totalCents: 50_000 });
  });

  it("Storno je Anlagegut-Jahr: Gegenbuchung + REVERSAL, Folgejahr wartet, neuer Lauf bucht genau eine aktive AfA (nächste Generation)", async () => {
    const now = at("2479-01-15T08:00:00.000Z");
    const [ev] = await activeDepreciation(orgId, ids.x2);
    const input = { year: 2478, reason, idempotencyKey: key() };
    // P9: Dezember des AfA-Jahres geschlossen -> PERIOD_CLOSED mit festem Hinweis, nichts geschrieben.
    await closeMonth(orgId, 2478, 12);
    const closed = await reverseDepreciation(orgId, ev!.id, { ...input, idempotencyKey: key() }, "tester", now).catch((e: unknown) => e);
    expect(closed).toBeInstanceOf(AccountingError);
    expect(closed).toMatchObject({ code: "PERIOD_CLOSED", details: ["Dezember des Jahres erst wieder öffnen"] });
    expect(await dbInternal.assetEvent.count({ where: { orgId, kind: "REVERSAL" } })).toBe(0);
    await reopenMonth(orgId, 2478, 12);
    const rev = await reverseDepreciation(orgId, ev!.id, input, "tester", now);
    expect(rev).toMatchObject({ eventId: ev!.id, replayed: false, date: "2478-12-31", shifted: false });
    expect(await linesOf(rev.reversalEntryId)).toEqual([
      [4830, "C", 10_000],
      [420, "D", 10_000],
    ]);
    const reversal = await dbInternal.assetEvent.findUniqueOrThrow({ where: { id: rev.reversalEventId }, select: { kind: true, year: true, amountCents: true, reversesEventId: true, journalEntryId: true, reason: true } });
    expect(reversal).toEqual({ kind: "REVERSAL", year: 2478, amountCents: 10_000, reversesEventId: ev!.id, journalEntryId: rev.reversalEntryId, reason });
    expect(await activeDepreciation(orgId, ids.x2)).toEqual([]);

    // Replay, Konflikt, zweites Storno, Storno der Gegenbuchung, falsches Jahr, fremde und unbekannte Ereignisse.
    expect(await reverseDepreciation(orgId, ev!.id, input, "tester", now)).toMatchObject({ replayed: true, eventId: ev!.id, reversalEventId: rev.reversalEventId, reversalEntryId: rev.reversalEntryId, date: "2478-12-31", shifted: false });
    expect(await code(reverseDepreciation(orgId, ev!.id, { ...input, reason: "Andere Begründung hier" }, "tester", now))).toBe("IDEMPOTENCY_CONFLICT");
    expect(await code(reverseDepreciation(orgId, ev!.id, { ...input, idempotencyKey: key() }, "tester", now))).toBe("ASSET_STATE");
    expect(await code(reverseDepreciation(orgId, rev.reversalEventId, { ...input, idempotencyKey: key() }, "tester", now))).toBe("ASSET_STATE");
    const [x1ev] = await activeDepreciation(orgId, ids.x1);
    expect(await code(reverseDepreciation(orgId, x1ev!.id, { ...input, year: 2479, idempotencyKey: key() }, "tester", now))).toBe("VALIDATION");
    expect(await code(reverseDepreciation(otherOrg, x1ev!.id, { ...input, idempotencyKey: key() }, "tester", now))).toBe("NOT_FOUND");
    expect(await code(reverseDepreciation(orgId, "gibt-es-nicht", { ...input, idempotencyKey: key() }, "tester", now))).toBe("NOT_FOUND");
    expect(await code(reverseDepreciation(orgId, "", { ...input, idempotencyKey: key() }, "tester", now))).toBe("NOT_FOUND");
    expect(await code(reverseDepreciation(orgId, "x".repeat(65), { ...input, idempotencyKey: key() }, "tester", now))).toBe("NOT_FOUND");

    // Folgejahr: Vorjahr fehlt -> ausgelassen.
    const p2479 = await previewDepreciation(orgId, 2479, at("2480-01-10T08:00:00.000Z"));
    expect(p2479.items.find((i) => i.assetId === ids.x2)).toMatchObject({ reason: "PRIOR_YEAR_MISSING", generation: null });
    expect(p2479.blockers).toEqual(["PRIOR_YEAR_MISSING"]);

    // Neuer Lauf 2478: genau eine aktive AfA, Generation 1.
    const again = await previewAndRun(orgId, 2478, now);
    expect(again.p.items.find((i) => i.assetId === ids.x2)).toMatchObject({ reason: null, amountCents: 10_000, generation: 1 });
    expect(again.r).toMatchObject({ count: 1, totalCents: 10_000 });
    const active = await activeDepreciation(orgId, ids.x2);
    expect(active).toHaveLength(1);
    expect(active[0]!.eventKey).toBe(`DEPR:${ids.x2}:2478:1`);

    // Allgemeiner Journal-Storno einer Anlagenbuchung -> ASSET_VIA_ASSETS.
    expect(await code(reverseJournalEntry(orgId, active[0]!.journalEntryId!, { reason: "Am Anlagegut vorbei stornieren" }, "tester", now))).toBe("ASSET_VIA_ASSETS");
    expect((await verifyOrgChain(orgId, "UI")).valid).toBe(true);
  });

  it("Abgang im Jahr -> Lauf lässt aus; Abgang nach gebuchter Jahres-AfA -> DEPRECIATION_EXISTS; AfA eines abgegangenen Guts nicht stornierbar", async () => {
    await disposeFixedAsset(orgId, ids.x1, { date: "2479-05-20", kind: "SCRAP", reason: "Gerät irreparabel defekt", idempotencyKey: key() }, "tester", at("2479-06-01T08:00:00.000Z"));
    const now = at("2480-01-10T08:00:00.000Z");
    const r = await previewAndRun(orgId, 2479, now);
    expect(r.p.items.map((i) => [i.assetId, i.amountCents, i.reason])).toEqual([
      [ids.x1, 5_000, "DISPOSED"],
      [ids.x2, 12_000, null],
    ]);
    expect(r.r).toMatchObject({ count: 1, totalCents: 12_000 });
    expect(sumOf((await activeDepreciation(orgId, ids.x1)).filter((e) => e.year === 2479))).toBe(5_000);

    expect(await code(disposeFixedAsset(orgId, ids.x2, { date: "2479-08-01", kind: "SALE", reason: "Gerät an Dritten verkauft", idempotencyKey: key() }, "tester", now))).toBe("DEPRECIATION_EXISTS");
    const x1Afa = (await activeDepreciation(orgId, ids.x1)).find((e) => e.year === 2478)!;
    expect(await code(reverseDepreciation(orgId, x1Afa.id, { year: 2478, reason, idempotencyKey: key() }, "tester", now))).toBe("ASSET_STATE");
  });
});

describe("Eindeutigkeit des Ereignisschlüssels", () => {
  it("vorhandener Schlüssel DEPR:<asset>:<jahr>:<generation> -> DEPRECIATION_EXISTS, keine Teilbuchung", async () => {
    const orgId = (await setupAccountingOrg({ year: 2478, start: "2478-01-01", enabled: true, name: "AfA Lauf Schlüssel" })).orgId;
    const id = await linear(orgId, "2478-02-01", 36_000, 36, at("2478-07-01T08:00:00.000Z"));
    const now = at("2479-01-10T08:00:00.000Z");
    const p = await previewDepreciation(orgId, 2478, now);
    // Fremdbelegung des Schlüssels (Gegenbuchungs-Ereignis ohne Bezug, zählt nicht als AfA): der Lauf darf nicht doppeln.
    await dbInternal.assetEvent.create({
      data: { orgId, assetId: id, kind: "REVERSAL", year: null, eventDate: new Date("2478-12-30T23:00:00.000Z"), amountCents: 0, eventKey: `DEPR:${id}:2478:0`, createdBy: "test" },
      select: { id: true },
    });
    const journal = await journalCount(orgId);
    expect(await code(runDepreciation(orgId, { year: 2478, previewHash: p.previewHash, idempotencyKey: key() }, "tester", now))).toBe("DEPRECIATION_EXISTS");
    expect(await journalCount(orgId)).toBe(journal);
  });
});
