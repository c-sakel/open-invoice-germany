/**
 * Meldungen als übermittelt festhalten (TaxReportSnapshot) und Abweichungen (Integration, SQLite): Werte kanonisch mit
 * reproduzierbarem SHA-256 und Quell-Hash, ChangeLog TAX_REPORT/SUBMITTED, Replay (gleicher Schlüssel, gleiche Werte),
 * Nachbuchung nach Wiedereröffnung des Monats → Abweichung je Zeile/Kz, Berichtigung verkettet (Kz 10 = 1), veralteter
 * Hash → PREVIEW_CHANGED, Klärposten → SNAPSHOT_STATE, Guard (unveränderlich), PARTIAL-Jahr, Sondervorauszahlung nach
 * Sperre geändert (Ruling P7), ZM je USt-IdNr., Schutz (Firma, Eingaben). Testjahr 2486.
 */
import { createHash, randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { dbInternal, prisma } from "@/lib/db";
import { berlinMidnight } from "@/lib/berlin-time";
import { withChangeLogRetry } from "@/lib/chain-retry";
import { AccountingError } from "@/domain/accounting/errors";
import { NotFoundError } from "@/domain/errors";
import { writeJournalEntryWithinTx } from "@/domain/accounting/journal/write";
import type { JournalEntryDraft, JournalLineDraft } from "@/domain/accounting/journal/draft";
import { getFiscalYearVat, setFiscalYearVat } from "@/domain/accounting/fiscal-year";
import { setZmPeriod } from "@/domain/accounting/settings";
import { closePeriod, reopenPeriod } from "@/domain/accounting/period";
import { getVatReturn } from "@/domain/accounting/report/vat/report";
import { getSpecialPrepayment } from "@/domain/accounting/report/vat/prepayment";
import { getEuerReport } from "@/domain/accounting/report/euer/report";
import { getZmReport } from "@/domain/accounting/report/zm/report";
import { sourceHash } from "@/domain/accounting/report/canonical";
import {
  CENT_ONLY_TEXT,
  CORRECTION_NEEDED_TEXT,
  SNAPSHOT_BLOCK_TEXT,
  getReportDeviation,
  getSnapshot,
  listSnapshots,
  markReportSubmitted,
  type SnapshotMarkResult,
} from "@/domain/accounting/report/snapshot";
import { createDraftInvoice } from "@/domain/invoice/create";
import { finalizeInvoice } from "@/domain/invoice/finalize";
import { setupAccountingOrg } from "../helpers/accounting";
import { invoiceInput, mkPostingOrg, type PostingTestOrg } from "../helpers/posting-fixtures";

const Y = 2486;
const FORM = 2026;
const NOW = new Date(`${Y}-03-02T10:00:00.000Z`);
const day = (m: number, d: number) => berlinMidnight(Y, m, d);
const sha = (s: string) => createHash("sha256").update(s, "utf8").digest("hex");
const key = () => `snap-${randomUUID()}`;

/** Fehlercode samt Detail (`SNAPSHOT_STATE:PERIOD_NOT_ENDED`). */
const codeDetail = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
  } catch (e) {
    if (e instanceof AccountingError) return [e.code, ...e.details].join(":");
    return `OTHER:${String(e)}`;
  }
  return "OK";
};

const code = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
  } catch (e) {
    if (e instanceof AccountingError) return e.code;
    if (e instanceof NotFoundError) return "NOT_FOUND";
    return `OTHER:${String(e)}`;
  }
  return "OK";
};

async function book(orgId: string, m: number, d: number, lines: JournalLineDraft[], extra: Partial<JournalEntryDraft> = {}): Promise<string> {
  const draft: JournalEntryDraft = {
    origin: "IMPORT",
    documentDate: day(m, d),
    bookingDate: day(m, d),
    text: "Testbuchung Meldung",
    reason: "Testbuchung für die Meldung",
    idempotencyKey: `t11-${randomUUID()}`,
    lines,
    ...extra,
  };
  const r = await withChangeLogRetry(() => dbInternal.$transaction((tx) => writeJournalEntryWithinTx(tx, orgId, draft, { actor: "tester", now: NOW })));
  return r.id;
}

/** Erlös 19 % mit Kz 81 auf dem Umsatzsteuerkonto (Bemessungsgrundlage an der Steuerzeile). */
const sale19 = (net: number, money = 1400): JournalLineDraft[] => {
  const tax = Math.round(net * 0.19);
  return [
    { accountNumber: money, side: "D", amountCents: net + tax },
    { accountNumber: 8400, side: "C", amountCents: net, taxCode: "UST19" },
    { accountNumber: 1776, side: "C", amountCents: tax, taxCode: "UST19", vatKz: "81", vatBaseCents: net },
  ];
};

type MarkInput = { kind: string; periodKey: string; valuesSha256: string; formYear?: number; idempotencyKey?: string; year?: number; confirm?: boolean };
const mark = (orgId: string, i: MarkInput, now: Date = NOW): Promise<SnapshotMarkResult> =>
  markReportSubmitted(
    orgId,
    { kind: i.kind, year: i.year ?? Y, periodKey: i.periodKey, valuesSha256: i.valuesSha256, confirm: i.confirm ?? true, idempotencyKey: i.idempotencyKey ?? key(), ...(i.formYear ? { formYear: i.formYear } : {}) },
    "tester",
    { now },
  );

const vat = (orgId: string, period: string) => getVatReturn(orgId, { year: Y, period, formYear: FORM, now: NOW });
const snapshotCount = (orgId: string) => dbInternal.taxReportSnapshot.count({ where: { orgId } });
const snapshotRow = (id: string) =>
  dbInternal.taxReportSnapshot.findUniqueOrThrow({
    where: { id },
    select: { id: true, valuesJson: true, valuesSha256: true, sourceSha256: true, partial: true, corrected: true, supersedesId: true, formVersion: true, createdBy: true },
  });

describe("USt-VA als übermittelt markieren", () => {
  let o: PostingTestOrg;
  let first: SnapshotMarkResult;
  let firstHash: string;
  let firstKey: string;
  let firstRow: Awaited<ReturnType<typeof snapshotRow>>;
  let second: SnapshotMarkResult;

  beforeAll(async () => {
    o = await mkPostingOrg({ year: Y, name: "Meldung USt-VA" });
    await setFiscalYearVat(o.orgId, Y, { vatPeriod: "MONTH", permanentExtension: false }, "tester", { now: NOW });
    await book(o.orgId, 1, 15, sale19(100_000));
  });

  it("Markieren: Werte kanonisch, Hash reproduzierbar, Quell-Hash, ChangeLog, USt-Einstellungen gesperrt", async () => {
    const r = await vat(o.orgId, "01");
    expect(r.complete).toBe(true);
    firstKey = key();
    first = await mark(o.orgId, { kind: "USTVA", periodKey: "01", formYear: FORM, valuesSha256: r.valuesSha256, idempotencyKey: firstKey });
    firstHash = r.valuesSha256;
    // Id = SHA-256(orgId:Schlüssel).
    expect(first.id).toBe(sha(`${o.orgId}:${firstKey}`));
    expect(first).toMatchObject({ replayed: false, kind: "USTVA", year: Y, periodKey: "01", corrected: false, supersedesId: null, partial: false, formVersion: "2026" });
    expect(first.valuesSha256).toBe(r.valuesSha256);
    expect(first.values).toEqual(r.values);

    firstRow = await snapshotRow(first.id);
    expect(sha(firstRow.valuesJson)).toBe(firstRow.valuesSha256);
    expect(firstRow.valuesSha256).toBe(r.valuesSha256);
    expect(JSON.parse(firstRow.valuesJson)).toEqual(r.values);
    expect(firstRow.createdBy).toBe("tester");
    // Erneut gerechnet: derselbe Hash.
    expect((await vat(o.orgId, "01")).valuesSha256).toBe(firstRow.valuesSha256);

    const entries = await dbInternal.journalEntry.findMany({
      where: { orgId: o.orgId, bookingDate: { gte: day(1, 1), lt: day(2, 1) } },
      select: { id: true, contentSha256: true },
    });
    expect(entries).toHaveLength(1);
    expect(firstRow.sourceSha256).toBe(sourceHash(entries, []));

    const log = await dbInternal.changeLog.findMany({ where: { orgId: o.orgId, entity: "TAX_REPORT" }, select: { entityId: true, action: true, actor: true, diffJson: true } });
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({ entityId: first.id, action: "SUBMITTED", actor: "tester" });
    expect(JSON.parse(log[0].diffJson)).toMatchObject({ kind: "USTVA", year: Y, periodKey: "01", valuesSha256: r.valuesSha256, corrected: false, supersedesId: null });

    const dev = await getReportDeviation(o.orgId, { kind: "USTVA", year: Y, periodKey: "01" }, { now: NOW });
    expect(dev).toMatchObject({ correctionNeeded: false, notice: null, differences: [] });
    expect(dev.snapshot?.id).toBe(first.id);
    expect((await getFiscalYearVat(o.orgId, Y)).locked).toBe(true);
  });

  it("Replay: gleicher Schlüssel und gleiche Werte mit neuem Schlüssel legen nichts an; Schlüssel mit anderem Inhalt -> IDEMPOTENCY_CONFLICT", async () => {
    const k = key();
    const a = await mark(o.orgId, { kind: "USTVA", periodKey: "01", formYear: FORM, valuesSha256: firstHash, idempotencyKey: k });
    expect(a).toMatchObject({ id: first.id, replayed: true });
    const b = await mark(o.orgId, { kind: "USTVA", periodKey: "01", formYear: FORM, valuesSha256: firstHash, idempotencyKey: k });
    expect(b).toMatchObject({ id: first.id, replayed: true });
    expect(await snapshotCount(o.orgId)).toBe(1);
    expect(await dbInternal.changeLog.count({ where: { orgId: o.orgId, entity: "TAX_REPORT" } })).toBe(1);
    // Schlüssel des ersten Snapshots: gleicher Inhalt -> Replay.
    expect(await mark(o.orgId, { kind: "USTVA", periodKey: "01", formYear: FORM, valuesSha256: firstHash, idempotencyKey: firstKey })).toMatchObject({ id: first.id, replayed: true });
  });

  it("Nachbuchung im wieder geöffneten Monat -> Abweichung Kz 81 +100,00 EUR, berichtigte Meldung nötig", async () => {
    await closePeriod(o.orgId, Y, 1, "tester", { now: NOW });
    expect(await code(book(o.orgId, 1, 20, sale19(10_000)))).toBe("PERIOD_CLOSED");
    await reopenPeriod(o.orgId, Y, 1, { reason: "Nachbuchung einer vergessenen Rechnung", supplement: false }, "tester", { now: NOW });
    await book(o.orgId, 1, 20, sale19(10_000));

    const dev = await getReportDeviation(o.orgId, { kind: "USTVA", year: Y, periodKey: "01" }, { now: NOW });
    expect(dev.correctionNeeded).toBe(true);
    expect(dev.notice).toEqual({ code: "CORRECTION_NEEDED", text: CORRECTION_NEEDED_TEXT });
    expect(CORRECTION_NEEDED_TEXT).toBe("berichtigte Meldung nötig");
    expect(dev.snapshot?.id).toBe(first.id);
    expect(dev.sourceChanged).toBe(true);
    const kz81 = dev.differences.find((d) => d.key === "Z13.Kz81");
    expect(kz81).toMatchObject({ line: 13, kz: 81, snapshotCents: 100_000, currentCents: 110_000, diffCents: 10_000 });
    expect(dev.differences.find((d) => d.key === "Z13.Steuer")).toMatchObject({ line: 13, column: "Steuer", diffCents: 1_900 });
    expect(dev.differences.find((d) => d.key === "Z50.Kz83")).toMatchObject({ line: 50, kz: 83, diffCents: 1_900 });
    // Unveränderte Zeilen erscheinen nicht.
    expect(dev.differences.some((d) => d.key === "Z38.Kz66")).toBe(false);
  });

  it("veralteter Hash -> PREVIEW_CHANGED, nichts geschrieben", async () => {
    expect(await code(mark(o.orgId, { kind: "USTVA", periodKey: "01", formYear: FORM, valuesSha256: firstHash }))).toBe("PREVIEW_CHANGED");
    expect(await snapshotCount(o.orgId)).toBe(1);
  });

  it("erneutes Markieren -> Berichtigung verkettet (supersedesId, corrected, Kz 10 = 1), erster Snapshot unverändert", async () => {
    const r2 = await vat(o.orgId, "01");
    second = await mark(o.orgId, { kind: "USTVA", periodKey: "01", formYear: FORM, valuesSha256: r2.valuesSha256 });
    expect(second).toMatchObject({ replayed: false, corrected: true, supersedesId: first.id });
    expect(second.values).toEqual({ ...r2.values, "Z10.Kz10": 1 });
    const row = await snapshotRow(second.id);
    expect(sha(row.valuesJson)).toBe(row.valuesSha256);
    expect(row.valuesSha256).not.toBe(r2.valuesSha256);
    expect(await snapshotRow(first.id)).toEqual(firstRow);

    const log = await dbInternal.changeLog.findFirstOrThrow({ where: { orgId: o.orgId, entity: "TAX_REPORT", entityId: second.id }, select: { action: true, diffJson: true } });
    expect(log.action).toBe("SUBMITTED");
    expect(JSON.parse(log.diffJson)).toMatchObject({ corrected: true, supersedesId: first.id, valuesSha256: row.valuesSha256 });

    const dev = await getReportDeviation(o.orgId, { kind: "USTVA", year: Y, periodKey: "01" }, { now: NOW });
    expect(dev).toMatchObject({ correctionNeeded: false, differences: [] });
    expect(dev.snapshot?.id).toBe(second.id);

    const list = await listSnapshots(o.orgId, { kind: "USTVA", year: Y, periodKey: "01" });
    expect(list.map((s) => s.id)).toEqual([first.id, second.id]);
    expect(list[0].supersededById).toBe(second.id);
    expect(list[1].supersededById).toBeNull();

    // Gleiche Werte noch einmal: Replay des letzten Snapshots.
    const again = await mark(o.orgId, { kind: "USTVA", periodKey: "01", formYear: FORM, valuesSha256: r2.valuesSha256 });
    expect(again).toMatchObject({ id: second.id, replayed: true });
    expect(await snapshotCount(o.orgId)).toBe(2);
  });

  it("Schlüssel einer angelegten Meldung mit anderem Zeitraum oder Hash -> IDEMPOTENCY_CONFLICT", async () => {
    const feb = await vat(o.orgId, "02");
    expect(await code(mark(o.orgId, { kind: "USTVA", periodKey: "02", formYear: FORM, valuesSha256: feb.valuesSha256, idempotencyKey: firstKey }))).toBe("IDEMPOTENCY_CONFLICT");
    const jan = await vat(o.orgId, "01");
    expect(await code(mark(o.orgId, { kind: "USTVA", periodKey: "01", formYear: FORM, valuesSha256: jan.valuesSha256, idempotencyKey: firstKey }))).toBe("IDEMPOTENCY_CONFLICT");
    // Gleicher Schlüssel und Hash, aber anderer Formularstand (ohne Formularjahr: Kennzahlansicht).
    expect(await code(mark(o.orgId, { kind: "USTVA", periodKey: "01", valuesSha256: firstHash, idempotencyKey: firstKey }))).toBe("IDEMPOTENCY_CONFLICT");
    expect(await dbInternal.taxReportSnapshot.count({ where: { orgId: o.orgId, periodKey: "02" } })).toBe(0);
  });

  it("Klärposten -> SNAPSHOT_STATE, nichts geschrieben", async () => {
    await book(o.orgId, 2, 6, [
      { accountNumber: 1400, side: "D", amountCents: 7_000 },
      { accountNumber: 8400, side: "C", amountCents: 7_000, vatKz: "48", vatBaseCents: 7_000 },
    ]);
    const r = await vat(o.orgId, "02");
    expect(r.complete).toBe(false);
    const before = await snapshotCount(o.orgId);
    expect(await codeDetail(mark(o.orgId, { kind: "USTVA", periodKey: "02", formYear: FORM, valuesSha256: r.valuesSha256 }))).toBe("SNAPSHOT_STATE:CLARIFY");
    expect(await snapshotCount(o.orgId)).toBe(before);
  });

  it("Snapshot unveränderlich: geschützter Client lehnt Ändern und Löschen ab", async () => {
    await expect(prisma.taxReportSnapshot.update({ where: { id: first.id }, data: { note: "geändert" } })).rejects.toThrow();
    await expect(prisma.taxReportSnapshot.delete({ where: { id: first.id } })).rejects.toThrow();
    await expect(prisma.taxReportSnapshot.updateMany({ where: { orgId: o.orgId }, data: { corrected: false } })).rejects.toThrow();
    expect(await snapshotRow(first.id)).toEqual(firstRow);
  });

  it("zweimal parallel markieren -> ein Snapshot (Replay)", async () => {
    await book(o.orgId, 3, 3, sale19(5_000));
    const r = await vat(o.orgId, "03");
    const april = new Date(`${Y}-04-02T10:00:00.000Z`);
    const calls = [
      () => mark(o.orgId, { kind: "USTVA", periodKey: "03", formYear: FORM, valuesSha256: r.valuesSha256 }, april),
      () => mark(o.orgId, { kind: "USTVA", periodKey: "03", formYear: FORM, valuesSha256: r.valuesSha256 }, april),
    ];
    const [a, b] = await Promise.all(calls.map((f) => f()));
    expect(a.id).toBe(b.id);
    expect([a.replayed, b.replayed].sort()).toEqual([false, true]);
    expect(await dbInternal.taxReportSnapshot.count({ where: { orgId: o.orgId, kind: "USTVA", periodKey: "03" } })).toBe(1);
  });

  it("Schutz: Eingaben, fremde Firma, ausgeschaltete Buchhaltung, SVZ ohne Pflicht", async () => {
    const r = await vat(o.orgId, "01");
    expect(await code(mark(o.orgId, { kind: "USTVA", periodKey: "01", formYear: FORM, valuesSha256: r.valuesSha256, confirm: false }))).toBe("VALIDATION");
    expect(await code(mark(o.orgId, { kind: "USTVA", periodKey: "YEAR", valuesSha256: r.valuesSha256 }))).toBe("VALIDATION");
    expect(await code(mark(o.orgId, { kind: "EUER", periodKey: "01", valuesSha256: r.valuesSha256 }))).toBe("VALIDATION");
    expect(await code(mark(o.orgId, { kind: "USTVA", periodKey: "01", valuesSha256: "xyz" }))).toBe("VALIDATION");
    expect(
      await code(markReportSubmitted(o.orgId, { kind: "USTVA", year: Y, periodKey: "01", valuesSha256: r.valuesSha256, confirm: true, idempotencyKey: key() }, " ", { now: NOW })),
    ).toBe("VALIDATION");
    // Keine Dauerfristverlängerung: keine Sondervorauszahlung anzumelden.
    const svz = await getSpecialPrepayment(o.orgId, Y, { now: NOW });
    expect(await codeDetail(mark(o.orgId, { kind: "SVZ", periodKey: "SVZ", valuesSha256: svz.valuesSha256 }))).toBe("SNAPSHOT_STATE:NOTHING_TO_REPORT");

    const other = await mkPostingOrg({ year: Y, name: "Fremde Firma Meldung" });
    expect(await code(getSnapshot(other.orgId, first.id))).toBe("NOT_FOUND");
    expect(await getSnapshot(o.orgId, first.id)).toMatchObject({ id: first.id, kind: "USTVA" });
    expect(await listSnapshots(other.orgId, {})).toEqual([]);
    const otherDev = await getReportDeviation(other.orgId, { kind: "USTVA", year: Y, periodKey: "Q1" }, { now: NOW });
    expect(otherDev).toMatchObject({ snapshot: null, correctionNeeded: false, differences: [] });

    const off = await setupAccountingOrg({ year: Y, enabled: false, name: "Meldung aus" });
    expect(await code(mark(off.orgId, { kind: "USTVA", periodKey: "Q1", valuesSha256: r.valuesSha256 }))).toBe("NOT_ENABLED");
  });
});

describe("Zeitraum und Vordruckwerte", () => {
  it("Zeitraum nicht abgelaufen (im Januar: USt-VA Dezember und laufender Monat, ZM, EÜR) -> SNAPSHOT_STATE, Einstellungen bleiben frei", async () => {
    const t = await mkPostingOrg({ year: Y, name: "Meldung zu früh" });
    const jan = new Date(`${Y}-01-20T10:00:00.000Z`);
    await setFiscalYearVat(t.orgId, Y, { vatPeriod: "MONTH", permanentExtension: false }, "tester", { now: jan });
    await setZmPeriod(t.orgId, { zmPeriod: "MONTH" }, "tester", { now: jan });
    for (const period of ["12", "01"]) {
      const r = await getVatReturn(t.orgId, { year: Y, period, formYear: FORM, now: jan });
      expect(r.complete).toBe(true);
      expect(await codeDetail(mark(t.orgId, { kind: "USTVA", periodKey: period, formYear: FORM, valuesSha256: r.valuesSha256 }, jan))).toBe("SNAPSHOT_STATE:PERIOD_NOT_ENDED");
    }
    const zm = await getZmReport(t.orgId, { year: Y, period: "01", now: jan });
    expect(await codeDetail(mark(t.orgId, { kind: "ZM", periodKey: "01", valuesSha256: zm.valuesSha256 }, jan))).toBe("SNAPSHOT_STATE:PERIOD_NOT_ENDED");
    const euer = await getEuerReport(t.orgId, { year: Y, formYear: FORM, now: jan });
    expect(await codeDetail(mark(t.orgId, { kind: "EUER", periodKey: "YEAR", formYear: FORM, valuesSha256: euer.valuesSha256 }, jan))).toBe("SNAPSHOT_STATE:PERIOD_NOT_ENDED");
    // Letzter Tag des Monats (Berlin) zählt noch zum Zeitraum.
    const lastDay = new Date(`${Y}-01-31T22:30:00.000Z`);
    const r01 = await getVatReturn(t.orgId, { year: Y, period: "01", formYear: FORM, now: lastDay });
    expect(await codeDetail(mark(t.orgId, { kind: "USTVA", periodKey: "01", formYear: FORM, valuesSha256: r01.valuesSha256 }, lastDay))).toBe("SNAPSHOT_STATE:PERIOD_NOT_ENDED");
    expect(await snapshotCount(t.orgId)).toBe(0);
    expect((await getFiscalYearVat(t.orgId, Y)).locked).toBe(false);
    expect(SNAPSHOT_BLOCK_TEXT.PERIOD_NOT_ENDED).toContain("noch nicht abgelaufen");
    // Erster Tag des Folgemonats (Berlin): markierbar.
    const feb1 = new Date(`${Y}-01-31T23:30:00.000Z`);
    expect(await mark(t.orgId, { kind: "USTVA", periodKey: "01", formYear: FORM, valuesSha256: r01.valuesSha256 }, feb1)).toMatchObject({ replayed: false });
  });

  it("Zeitraum vollständig vor dem Buchführungsbeginn -> SNAPSHOT_STATE", async () => {
    const t = await mkPostingOrg({ year: Y, start: `${Y}-07-01`, name: "Meldung vor Beginn" });
    const later = new Date(`${Y}-08-05T10:00:00.000Z`);
    await setFiscalYearVat(t.orgId, Y, { vatPeriod: "MONTH", permanentExtension: false }, "tester", { now: later });
    const r = await getVatReturn(t.orgId, { year: Y, period: "03", formYear: FORM, now: later });
    expect(await codeDetail(mark(t.orgId, { kind: "USTVA", periodKey: "03", formYear: FORM, valuesSha256: r.valuesSha256 }, later))).toBe("SNAPSHOT_STATE:PERIOD_BEFORE_START");
  });

  it("Centabweichung ohne Vordruckwirkung (Bemessungsgrundlage volle Euro) -> nur Hinweis, Markieren = Replay; Euroänderung -> Berichtigung", async () => {
    const t = await mkPostingOrg({ year: Y, name: "Meldung Cent" });
    await setFiscalYearVat(t.orgId, Y, { vatPeriod: "MONTH", permanentExtension: false }, "tester", { now: NOW });
    const igl = (cents: number): JournalLineDraft[] => [
      { accountNumber: 1400, side: "D", amountCents: cents },
      { accountNumber: 8125, side: "C", amountCents: cents, taxCode: "UST0_IGL", vatKz: "41", vatBaseCents: cents },
    ];
    await book(t.orgId, 1, 12, igl(100_040));
    const r = await vat(t.orgId, "01");
    const s1 = await mark(t.orgId, { kind: "USTVA", periodKey: "01", formYear: FORM, valuesSha256: r.valuesSha256 });

    await book(t.orgId, 1, 13, igl(50));
    const dev = await getReportDeviation(t.orgId, { kind: "USTVA", year: Y, periodKey: "01" }, { now: NOW });
    expect(dev.differences).toEqual([
      expect.objectContaining({ key: "Z19.Kz41", line: 19, kz: 41, diffCents: 50, unit: "EURO", formDiff: 0, affectsForm: false }),
    ]);
    expect(dev).toMatchObject({ correctionNeeded: false, notice: { code: "CENT_ONLY", text: CENT_ONLY_TEXT } });
    const r2 = await vat(t.orgId, "01");
    expect(await mark(t.orgId, { kind: "USTVA", periodKey: "01", formYear: FORM, valuesSha256: r2.valuesSha256 })).toMatchObject({ id: s1.id, replayed: true });

    await book(t.orgId, 1, 14, igl(60));
    const dev2 = await getReportDeviation(t.orgId, { kind: "USTVA", year: Y, periodKey: "01" }, { now: NOW });
    expect(dev2.differences).toEqual([expect.objectContaining({ key: "Z19.Kz41", diffCents: 110, unit: "EURO", formDiff: 1, affectsForm: true })]);
    expect(dev2.correctionNeeded).toBe(true);
    const r3 = await vat(t.orgId, "01");
    expect(await mark(t.orgId, { kind: "USTVA", periodKey: "01", formYear: FORM, valuesSha256: r3.valuesSha256 })).toMatchObject({ corrected: true, supersedesId: s1.id });
  });
});

describe("EÜR, Sondervorauszahlung und ZM markieren", () => {
  it("PARTIAL-Jahr: EÜR markierbar mit partial = true", async () => {
    const p = await mkPostingOrg({ year: Y, start: `${Y}-07-01`, name: "Meldung PARTIAL" });
    const r = await getEuerReport(p.orgId, { year: Y, formYear: FORM, now: new Date(`${Y + 1}-02-01T10:00:00.000Z`) });
    expect(r.header.partial).toBe(true);
    const s = await mark(p.orgId, { kind: "EUER", periodKey: "YEAR", formYear: FORM, valuesSha256: r.valuesSha256 }, new Date(`${Y + 1}-02-01T10:00:00.000Z`));
    expect(s).toMatchObject({ replayed: false, kind: "EUER", periodKey: "YEAR", partial: true, corrected: false, formVersion: "2026" });
    expect(s.values).toEqual(r.values);
    const row = await snapshotRow(s.id);
    expect(row.partial).toBe(true);
    expect(sha(row.valuesJson)).toBe(r.valuesSha256);
  });

  it("Sondervorauszahlung: nach Sperre geänderter Betrag -> Abweichung Kz 38, Berichtigung mit Kz 10 (Ruling P7)", async () => {
    const s = await mkPostingOrg({ year: Y, name: "Meldung SVZ" });
    await setFiscalYearVat(s.orgId, Y, { vatPeriod: "MONTH", permanentExtension: true, specialPrepaymentCents: 120_000 }, "tester", { now: NOW });
    const v = await getSpecialPrepayment(s.orgId, Y, { now: NOW });
    expect(v.values).toEqual({ Kz38: 120_000 });
    const snap = await mark(s.orgId, { kind: "SVZ", periodKey: "SVZ", valuesSha256: v.valuesSha256 });
    expect(snap).toMatchObject({ kind: "SVZ", periodKey: "SVZ", corrected: false, values: { Kz38: 120_000 } });

    await setFiscalYearVat(
      s.orgId,
      Y,
      { vatPeriod: "MONTH", permanentExtension: true, specialPrepaymentCents: 150_000, reason: "Festsetzung des Finanzamts weicht ab" },
      "tester",
      { now: NOW },
    );
    const dev = await getReportDeviation(s.orgId, { kind: "SVZ", year: Y, periodKey: "SVZ" }, { now: NOW });
    expect(dev.correctionNeeded).toBe(true);
    expect(dev.sourceChanged).toBe(true);
    expect(dev.differences).toEqual([expect.objectContaining({ key: "Kz38", kz: 38, snapshotCents: 120_000, currentCents: 150_000, diffCents: 30_000, unit: "EURO", formDiff: 300 })]);

    const v2 = await getSpecialPrepayment(s.orgId, Y, { now: NOW });
    const corr = await mark(s.orgId, { kind: "SVZ", periodKey: "SVZ", valuesSha256: v2.valuesSha256 });
    expect(corr).toMatchObject({ corrected: true, supersedesId: snap.id, values: { Kz38: 150_000, Kz10: 1 } });
  });

  it("ZM: Werte je USt-IdNr., Abweichung je USt-IdNr., Klärposten -> SNAPSHOT_STATE", async () => {
    const z = await mkPostingOrg({ year: Y, name: "Meldung ZM" });
    await setZmPeriod(z.orgId, { zmPeriod: "MONTH" }, "tester", { now: NOW });
    const customer = await dbInternal.customer.create({
      data: { orgId: z.orgId, name: "Client SARL", addressLine1: "Rue 1", postalCode: "75001", city: "Paris", type: "BUSINESS", vatId: "FR12345678901" },
      select: { id: true },
    });
    const invoiceOn = async (iso: string): Promise<string> => {
      const when = new Date(`${iso}T10:00:00.000Z`);
      const draft = await createDraftInvoice(z.orgId, invoiceInput({ ...z, customerId: customer.id }, when), { now: when });
      return (await finalizeInvoice(draft.id, { now: when, actor: "tester" })).id;
    };
    const inv = await invoiceOn(`${Y}-01-10`);
    const igl = (cents: number): JournalLineDraft[] => [
      { accountNumber: 1400, side: "D", amountCents: cents },
      { accountNumber: 8125, side: "C", amountCents: cents, taxCode: "UST0_IGL", vatKz: "41", vatBaseCents: cents },
    ];
    await book(z.orgId, 1, 10, igl(50_000), { origin: "INVOICE", originId: inv, idempotencyKey: null, reason: null });

    const r = await getZmReport(z.orgId, { year: Y, period: "01", now: NOW });
    expect(r.values).toEqual({ "FR12345678901.L": 50_000 });
    const snap = await mark(z.orgId, { kind: "ZM", periodKey: "01", valuesSha256: r.valuesSha256 });
    expect(snap).toMatchObject({ kind: "ZM", corrected: false, values: { "FR12345678901.L": 50_000 } });
    expect(sha((await snapshotRow(snap.id)).valuesJson)).toBe(r.valuesSha256);

    const inv2 = await invoiceOn(`${Y}-01-25`);
    await book(z.orgId, 1, 25, igl(20_000), { origin: "INVOICE", originId: inv2, idempotencyKey: null, reason: null });
    const dev = await getReportDeviation(z.orgId, { kind: "ZM", year: Y, periodKey: "01" }, { now: NOW });
    expect(dev.correctionNeeded).toBe(true);
    expect(dev.differences).toEqual([
      expect.objectContaining({ key: "FR12345678901.L", vatId: "FR12345678901", zmKind: "L", snapshotCents: 50_000, currentCents: 70_000, diffCents: 20_000, unit: "EURO", formDiff: 200 }),
    ]);
    // Berichtigung der ZM mit Kennzeichen.
    const r2 = await getZmReport(z.orgId, { year: Y, period: "01", now: NOW });
    const corr = await mark(z.orgId, { kind: "ZM", periodKey: "01", valuesSha256: r2.valuesSha256 });
    expect(corr).toMatchObject({ corrected: true, supersedesId: snap.id, values: { "FR12345678901.L": 70_000, Berichtigung: 1 } });
    expect((await getReportDeviation(z.orgId, { kind: "ZM", year: Y, periodKey: "01" }, { now: NOW })).correctionNeeded).toBe(false);

    // Kz 41 ohne Rechnung (Handbuchung): Klärposten sperrt das Markieren.
    await book(z.orgId, 2, 5, igl(9_000));
    const feb = await getZmReport(z.orgId, { year: Y, period: "02", now: NOW });
    expect(feb.clarify.length).toBeGreaterThan(0);
    expect(await codeDetail(mark(z.orgId, { kind: "ZM", periodKey: "02", valuesSha256: feb.valuesSha256 }, new Date(`${Y}-03-02T10:00:00.000Z`)))).toBe("SNAPSHOT_STATE:CLARIFY");
  });
});
