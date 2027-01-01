/**
 * Anlagen-Dienst: Anlagegut aus Buchungszeile (D8), von Hand, Altbestand mit Eröffnung; Stammtext; Abgang (zeitanteilige AfA,
 * Restbuchwert, Sammelposten ohne Buchung); Storno (Zeile frei, Eröffnung storniert); Kandidaten; Kasse; Idempotenz; fremde Ids;
 * Konten nie geraten; Buchhaltung aus; Kette. Testjahr 2477.
 */
import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { dbInternal } from "@/lib/db";
import { AccountingError } from "@/domain/accounting/errors";
import { NotFoundError } from "@/domain/errors";
import { createFixedAsset, maxRemainingMonths, updateFixedAssetText } from "@/domain/accounting/asset/create";
import { disposeFixedAsset } from "@/domain/accounting/asset/dispose";
import { cancelFixedAsset } from "@/domain/accounting/asset/cancel";
import { getAsset, listAssetCandidates, listAssets } from "@/domain/accounting/asset/read";
import { undoBankAssignment } from "@/domain/accounting/bank/assign";
import { addCashEntry, reverseCashEntry } from "@/domain/accounting/cash/entry";
import { createManualEntry, reverseJournalEntry } from "@/domain/accounting/manual-entry";
import { reverseIncomingBooking } from "@/domain/accounting/incoming/book";
import { bookedIncomingFixture } from "../helpers/accounting-incoming";
import { writeJournalEntryWithinTx } from "@/domain/accounting/journal/write";
import { assetDay } from "@/domain/accounting/posting/asset";
import { createCashBook } from "@/domain/accounting/cash/book";
import { verifyOrgChain } from "@/domain/audit/verify-chain";
import { setupAccountingOrg } from "../helpers/accounting";
import { closeMonth, linesOf, mkBankAccountingOrg, mkMoneyAccount, reopenMonth, type BankAccountingOrg } from "../helpers/bank-accounting";
import { accountId, addFiscalYear, bookDepreciation, buyAssetViaBank } from "../helpers/accounting-asset";

const NOW = new Date("2477-06-15T08:00:00.000Z");
const opts = { now: NOW };
const key = () => `as-${randomUUID()}`;

let o: BankAccountingOrg;
let other: BankAccountingOrg;
let off: string;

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

const fromLine = (lineId: string, extra: Record<string, unknown> = {}) => ({
  source: "LINE",
  acquisitionLineId: lineId,
  name: "Schreibtisch Muster",
  group: "OFFICE",
  method: "LINEAR",
  usefulLifeMonths: 36,
  idempotencyKey: key(),
  ...extra,
});

const manual = async (org: { orgId: string }, extra: Record<string, unknown> = {}) => ({
  source: "MANUAL",
  acquisitionDate: "2477-02-01",
  costCents: 120_000,
  ledgerAccountId: await accountId(org.orgId, 420),
  name: "Regal Muster",
  group: "OFFICE",
  method: "LINEAR",
  usefulLifeMonths: 36,
  idempotencyKey: key(),
  ...extra,
});

const reason = "Gerät an Dritten verkauft";
let book: string | null = null;
/** Ein Kassenbuch je Firma (Kassenkonto der Buchungsregeln). */
async function cashBook(): Promise<string> {
  book ??= (await createCashBook(o.orgId, { name: "Kasse Anlagen" }, "tester", opts)).id;
  return book;
}

const entryCount = (orgId: string) => dbInternal.journalEntry.count({ where: { orgId } });

beforeAll(async () => {
  o = await mkBankAccountingOrg({ year: 2477, name: "Anlagen Kern" });
  other = await mkBankAccountingOrg({ year: 2477, name: "Anlagen Fremd" });
  off = (await setupAccountingOrg({ year: 2477, enabled: false, name: "Anlagen Aus" })).orgId;
}, 180_000);

describe("Anlagegut aus einer Buchungszeile (D8)", () => {
  it("Bank „Anlagenkauf“ 1.190,00 -> D 0420 1.000,00 mit Hinweis; Anlage daraus, zweite -> ASSET_LINE_TAKEN; Replay; Konflikt", async () => {
    const buy = await buyAssetViaBank(o, { day: "2477-03-10", grossCents: 119_000, now: NOW });
    expect(await linesOf(buy.entryId)).toEqual([
      [420, "D", 100_000],
      [1576, "D", 19_000],
      [o.bank, "C", 119_000],
    ]);
    expect(buy.assignment.hint).toEqual({ code: "ASSET_CREATE", text: "Anlagegut anlegen", lineIds: [buy.assetLineId] });
    expect((await listAssetCandidates(o.orgId)).map((c) => c.lineId)).toContain(buy.assetLineId);

    const input = fromLine(buy.assetLineId);
    const r = await createFixedAsset(o.orgId, input, "tester", opts);
    expect(r.replayed).toBe(false);
    expect(r.asset).toMatchObject({
      source: "LINE",
      method: "LINEAR",
      group: "OFFICE",
      costCents: 100_000,
      accountNumber: 420,
      acquisitionDate: "2477-03-10",
      acquisitionLineId: buy.assetLineId,
      status: "ACTIVE",
      poolYear: null,
    });
    expect(r.asset.plan.map((p) => [p.year, p.plannedCents, p.bookedCents])).toEqual([
      [2477, 27_778, 0],
      [2478, 33_333, 0],
      [2479, 33_333, 0],
      [2480, 5_556, 0],
    ]);
    expect((await listAssetCandidates(o.orgId)).map((c) => c.lineId)).not.toContain(buy.assetLineId);

    const log = await dbInternal.changeLog.findFirstOrThrow({ where: { orgId: o.orgId, entity: "FIXED_ASSET", entityId: r.asset.id, action: "CREATE" }, select: { diffJson: true } });
    expect(JSON.parse(log.diffJson)).toMatchObject({ number: r.asset.number, method: "LINEAR", group: "OFFICE", costCents: 100_000, source: "LINE" });
    expect(log.diffJson).not.toContain("Schreibtisch");

    const again = await createFixedAsset(o.orgId, input, "tester", opts);
    expect(again).toMatchObject({ replayed: true, asset: { id: r.asset.id, number: r.asset.number } });
    expect(await code(createFixedAsset(o.orgId, { ...input, name: "Anderer Name" }, "tester", opts))).toBe("IDEMPOTENCY_CONFLICT");
    expect(await code(createFixedAsset(o.orgId, fromLine(buy.assetLineId), "tester", opts))).toBe("ASSET_LINE_TAKEN");
    expect(await dbInternal.fixedAsset.count({ where: { orgId: o.orgId, acquisitionLineId: buy.assetLineId } })).toBe(1);
  });

  it("fremde oder unbekannte Zeile -> 404; Haben-Zeile, Vorsteuer, Aufwandskonto, stornierte Buchung -> ASSET_LINE_INVALID", async () => {
    const foreign = await buyAssetViaBank(other, { day: "2477-03-11", grossCents: 59_500, now: NOW });
    expect(await code(createFixedAsset(o.orgId, fromLine(foreign.assetLineId), "tester", opts))).toBe("NOT_FOUND");
    expect(await code(createFixedAsset(o.orgId, fromLine("gibt-es-nicht"), "tester", opts))).toBe("NOT_FOUND");

    const buy = await buyAssetViaBank(o, { day: "2477-03-12", grossCents: 59_500, now: NOW });
    const credit = buy.lines.find((l) => l.side === "C")!;
    const vat = buy.lines.find((l) => l.accountNumber === 1576)!;
    expect(await code(createFixedAsset(o.orgId, fromLine(credit.id), "tester", opts))).toBe("ASSET_LINE_INVALID");
    expect(await code(createFixedAsset(o.orgId, fromLine(vat.id), "tester", opts))).toBe("ASSET_LINE_INVALID");

    const fee = await buyAssetViaBank(o, { day: "2477-03-12", grossCents: 1_190, categoryKey: "BUEROBEDARF", now: NOW }).catch((e: unknown) => e);
    expect(fee).toBeInstanceOf(Error); // keine Soll-Zeile auf einem Anlagekonto
    const expenseLine = await dbInternal.journalLine.findFirstOrThrow({ where: { orgId: o.orgId, accountNumber: 4930, side: "D" }, select: { id: true } });
    expect(await code(createFixedAsset(o.orgId, fromLine(expenseLine.id), "tester", opts))).toBe("ASSET_LINE_INVALID");

    await undoBankAssignment(o.orgId, buy.txId, { assignmentId: buy.assignment.id, reason: "Falsch zugeordnet, Rücknahme", idempotencyKey: key() }, "tester", opts);
    expect(await code(createFixedAsset(o.orgId, fromLine(buy.assetLineId), "tester", opts))).toBe("ASSET_LINE_INVALID");
    expect((await listAssetCandidates(o.orgId)).map((c) => c.lineId)).not.toContain(buy.assetLineId);
  });

  it("Saldenvortrag (Herkunft IMPORT) auf einem Anlagekonto ist kein Kandidat und keine Anschaffung", async () => {
    const entry = await dbInternal.$transaction((tx) =>
      writeJournalEntryWithinTx(
        tx,
        o.orgId,
        {
          origin: "IMPORT",
          documentDate: assetDay("2477-01-02"),
          bookingDate: assetDay("2477-01-02"),
          text: "Saldenvortrag Anlagen",
          reason: "Saldenvortrag aus der Vorbuchhaltung",
          idempotencyKey: key(),
          lines: [
            { accountNumber: 420, side: "D", amountCents: 70_000 },
            { accountNumber: 9000, side: "C", amountCents: 70_000 },
          ],
        },
        { actor: "tester", now: NOW },
      ),
    );
    const line = await dbInternal.journalLine.findFirstOrThrow({ where: { entryId: entry.id, side: "D" }, select: { id: true, euerKey: true } });
    expect(line.euerKey).toBe("NEUTRAL_ANLAGE");
    expect((await listAssetCandidates(o.orgId)).map((c) => c.lineId)).not.toContain(line.id);
    expect(await code(createFixedAsset(o.orgId, fromLine(line.id), "tester", opts))).toBe("ASSET_LINE_INVALID");
  });

  it("Anschaffungstag: Vorgabe Belegdatum, änderbar um höchstens 366 Tage, nie in der Zukunft", async () => {
    const buy = await buyAssetViaBank(o, { day: "2477-04-02", grossCents: 23_800, now: NOW });
    expect(await code(createFixedAsset(o.orgId, fromLine(buy.assetLineId, { method: "GWG", usefulLifeMonths: undefined, acquisitionDate: "2478-04-04" }), "tester", opts))).toBe("VALIDATION");
    expect(await code(createFixedAsset(o.orgId, fromLine(buy.assetLineId, { method: "GWG", usefulLifeMonths: undefined, acquisitionDate: "2477-06-20" }), "tester", opts))).toBe("BOOKING_DATE_INVALID");
    expect(await code(createFixedAsset(o.orgId, fromLine(buy.assetLineId, { method: "GWG", usefulLifeMonths: undefined, acquisitionDate: "2476-12-31" }), "tester", opts))).toBe("BEFORE_START");
    const r = await createFixedAsset(o.orgId, fromLine(buy.assetLineId, { method: "GWG", usefulLifeMonths: undefined, acquisitionDate: "2477-03-28" }), "tester", opts);
    expect(r.asset).toMatchObject({ acquisitionDate: "2477-03-28", method: "GWG", costCents: 20_000 });
  });
});

describe("von Hand und Altbestand", () => {
  it("MANUAL: Konto Art ASSET Pflicht (fremd, Aufwand, archiviert -> ASSET_ACCOUNT_MISSING), keine Buchung", async () => {
    const before = await entryCount(o.orgId);
    const r = await createFixedAsset(o.orgId, await manual(o), "tester", opts);
    expect(r.asset).toMatchObject({ source: "MANUAL", costCents: 120_000, accountNumber: 420, acquisitionLineId: null, openingEntryId: null });
    expect(await entryCount(o.orgId)).toBe(before);
    expect(await code(createFixedAsset(o.orgId, await manual(o, { ledgerAccountId: await accountId(o.orgId, 4930) }), "tester", opts))).toBe("ASSET_ACCOUNT_MISSING");
    expect(await code(createFixedAsset(o.orgId, await manual(o, { ledgerAccountId: await accountId(other.orgId, 420) }), "tester", opts))).toBe("ASSET_ACCOUNT_MISSING");
    expect(await code(createFixedAsset(o.orgId, await manual(o, { ledgerAccountId: "gibt-es-nicht" }), "tester", opts))).toBe("ASSET_ACCOUNT_MISSING");
  });

  it("Grenzen je Methode: GWG 800,01 und Sammelposten 250,00 / 1.000,01 -> ASSET_LIMIT; Nutzungsdauer nur linear", async () => {
    expect(await code(createFixedAsset(o.orgId, await manual(o, { method: "GWG", usefulLifeMonths: undefined, costCents: 80_001 }), "tester", opts))).toBe("ASSET_LIMIT");
    expect(await code(createFixedAsset(o.orgId, await manual(o, { method: "POOL", usefulLifeMonths: undefined, costCents: 25_000 }), "tester", opts))).toBe("ASSET_LIMIT");
    expect(await code(createFixedAsset(o.orgId, await manual(o, { method: "POOL", usefulLifeMonths: undefined, costCents: 100_001 }), "tester", opts))).toBe("ASSET_LIMIT");
    expect(await code(createFixedAsset(o.orgId, await manual(o, { method: "GWG" }), "tester", opts))).toBe("VALIDATION");
    expect(await code(createFixedAsset(o.orgId, await manual(o, { usefulLifeMonths: undefined }), "tester", opts))).toBe("VALIDATION");
  });

  it("Poolwahl je Wirtschaftsjahr einheitlich: Sammelposten sperrt GWG über 250 EUR (und umgekehrt), GWG bis 250 EUR frei", async () => {
    const p = await mkBankAccountingOrg({ year: 2477, name: "Anlagen Poolwahl" });
    const acc = await accountId(p.orgId, 485);
    const pool = await createFixedAsset(p.orgId, await manual(p, { method: "POOL", usefulLifeMonths: undefined, costCents: 50_000, ledgerAccountId: acc }), "tester", opts);
    expect(pool.asset).toMatchObject({ method: "POOL", poolYear: 2477 });
    expect(await code(createFixedAsset(p.orgId, await manual(p, { method: "GWG", usefulLifeMonths: undefined, costCents: 30_000 }), "tester", opts))).toBe("POOL_ELECTION_CONFLICT");
    expect(await code(createFixedAsset(p.orgId, await manual(p, { method: "GWG", usefulLifeMonths: undefined, costCents: 25_000 }), "tester", opts))).toBe("OK");
    // Nach Storno des Sammelpostens ist GWG über 250 EUR wieder frei.
    await cancelFixedAsset(p.orgId, pool.asset.id, { reason: "Falsche Methode gewählt", idempotencyKey: key() }, "tester", opts);
    expect(await code(createFixedAsset(p.orgId, await manual(p, { method: "GWG", usefulLifeMonths: undefined, costCents: 30_000 }), "tester", opts))).toBe("OK");
    expect(await code(createFixedAsset(p.orgId, await manual(p, { method: "POOL", usefulLifeMonths: undefined, costCents: 50_000, ledgerAccountId: acc }), "tester", opts))).toBe("POOL_ELECTION_CONFLICT");
  });

  it("Poolwahl gilt für alle Güter über 250 bis 1.000 EUR des Jahres (§ 6 Abs. 2a S. 5 EStG): auch LINEAR, in beide Richtungen", async () => {
    const p = await mkBankAccountingOrg({ year: 2477, name: "Anlagen Poolwahl linear" });
    const acc = await accountId(p.orgId, 485);
    await createFixedAsset(p.orgId, await manual(p, { method: "POOL", usefulLifeMonths: undefined, costCents: 40_000, ledgerAccountId: acc }), "tester", opts);
    expect(await code(createFixedAsset(p.orgId, await manual(p, { costCents: 60_000, usefulLifeMonths: 36 }), "tester", opts))).toBe("POOL_ELECTION_CONFLICT");
    expect(await code(createFixedAsset(p.orgId, await manual(p, { costCents: 120_000, usefulLifeMonths: 36 }), "tester", opts))).toBe("OK");
    expect(await code(createFixedAsset(p.orgId, await manual(p, { costCents: 20_000, usefulLifeMonths: 36 }), "tester", opts))).toBe("OK");

    const q = await mkBankAccountingOrg({ year: 2477, name: "Anlagen Poolwahl linear zuerst" });
    expect(await code(createFixedAsset(q.orgId, await manual(q, { costCents: 90_000, usefulLifeMonths: 36 }), "tester", opts))).toBe("OK");
    expect(await code(createFixedAsset(q.orgId, await manual(q, { method: "POOL", usefulLifeMonths: undefined, costCents: 50_000, ledgerAccountId: await accountId(q.orgId, 485) }), "tester", opts))).toBe(
      "POOL_ELECTION_CONFLICT",
    );
  });

  it("Altbestand (Ruling P8): Kauf 05/2024 für 1.200,00, Übernahme 09/2026 mit Restbuchwert 500,00 und 7 Restmonaten", async () => {
    const alt = await setupAccountingOrg({ year: 2027, start: "2026-09-01", enabled: true, name: "Anlagen Altbestand" });
    const altOpts = { now: new Date("2027-06-15T08:00:00.000Z") };
    const base = {
      source: "OPENING",
      costCents: 120_000,
      openingBookValueCents: 50_000,
      openingRemainingMonths: 7,
      ledgerAccountId: await accountId(alt.orgId, 420),
      acquisitionDate: "2024-05-10",
      name: "Altbestand Muster",
      group: "OFFICE",
      method: "LINEAR",
      usefulLifeMonths: 60,
    };
    const r = await createFixedAsset(alt.orgId, { ...base, idempotencyKey: key() }, "tester", altOpts);
    expect(r.asset).toMatchObject({
      source: "OPENING",
      acquisitionDate: "2024-05-10",
      costCents: 120_000,
      openingBookValueCents: 50_000,
      openingRemainingMonths: 7,
      openingDate: "2026-09-01",
      bookValueCents: 50_000,
    });
    // Rest-AfA aus dem Restbuchwert ab dem Übernahmemonat: September bis Dezember 2026 = 4/7.
    expect(r.asset.plan.map((p) => [p.year, p.plannedCents])).toEqual([
      [2026, 28_571],
      [2027, 21_429],
    ]);
    const entry = await dbInternal.journalEntry.findUniqueOrThrow({ where: { id: r.asset.openingEntryId! }, select: { origin: true, originKey: true, reason: true, bookingDate: true } });
    expect(entry).toMatchObject({ origin: "IMPORT", originKey: `IMPORT:asset-opening:${r.asset.id}`, reason: "Eröffnungsbuchung Altbestand Anlagegut" });
    expect(entry.bookingDate.toISOString()).toBe("2026-08-31T22:00:00.000Z");
    expect(await linesOf(r.asset.openingEntryId!)).toEqual([
      [420, "D", 50_000],
      [9000, "C", 50_000],
    ]);
    expect((await listAssetCandidates(alt.orgId)).some((c) => c.journalEntryId === r.asset.openingEntryId)).toBe(false);
    const log = await dbInternal.changeLog.findFirstOrThrow({ where: { orgId: alt.orgId, entity: "FIXED_ASSET", entityId: r.asset.id, action: "CREATE" }, select: { diffJson: true } });
    expect(JSON.parse(log.diffJson)).toMatchObject({ costCents: 120_000, acquisitionDate: "2024-05-10", openingBookValueCents: 50_000, openingDate: "2026-09-01" });

    // Gewählter Übernahmemonat: 1. des Monats, Rest-AfA ab dort; vor dem Beginn -> BEFORE_START.
    const oct = await createFixedAsset(alt.orgId, { ...base, takeoverMonth: "2026-10", idempotencyKey: key() }, "tester", altOpts);
    expect(oct.asset).toMatchObject({ openingDate: "2026-10-01" });
    expect(oct.asset.plan[0]).toEqual({ year: 2026, plannedCents: 21_429, bookedCents: 0 });
    expect(await code(createFixedAsset(alt.orgId, { ...base, takeoverMonth: "2026-08", idempotencyKey: key() }, "tester", altOpts))).toBe("BEFORE_START");
    // Anschaffung nach dem Übernahmetag, Restbuchwert über den Anschaffungskosten, Methode, Restmonate.
    expect(await code(createFixedAsset(alt.orgId, { ...base, acquisitionDate: "2026-09-02", idempotencyKey: key() }, "tester", altOpts))).toBe("VALIDATION");
    expect(await code(createFixedAsset(alt.orgId, { ...base, costCents: 49_999, idempotencyKey: key() }, "tester", altOpts))).toBe("VALIDATION");
    expect(await code(createFixedAsset(alt.orgId, { ...base, method: "GWG", usefulLifeMonths: undefined, idempotencyKey: key() }, "tester", altOpts))).toBe("VALIDATION");
    expect(await code(createFixedAsset(alt.orgId, { ...base, openingRemainingMonths: 61, idempotencyKey: key() }, "tester", altOpts))).toBe("VALIDATION");
    // Restmonate höchstens Nutzungsdauer minus verstrichene Monate: 05/2024 bis 08/2026 = 28, 60 − 28 = 32.
    expect(maxRemainingMonths(assetDay("2024-05-10"), assetDay("2026-09-01"), 60)).toBe(32);
    const tooLong = await createFixedAsset(alt.orgId, { ...base, openingRemainingMonths: 33, idempotencyKey: key() }, "tester", altOpts).catch((e: unknown) => e);
    expect(tooLong).toBeInstanceOf(AccountingError);
    expect(tooLong).toMatchObject({ code: "VALIDATION", details: ["Restmonate: höchstens Nutzungsdauer abzüglich der Monate seit der Anschaffung"] });
    expect((await createFixedAsset(alt.orgId, { ...base, openingRemainingMonths: 32, idempotencyKey: key() }, "tester", altOpts)).asset.openingRemainingMonths).toBe(32);
    // Abgang frühestens am Übernahmetag.
    expect(await code(disposeFixedAsset(alt.orgId, r.asset.id, { date: "2026-08-31", kind: "SCRAP", reason, idempotencyKey: key() }, "tester", altOpts))).toBe("ASSET_STATE");

    // Eröffnung nie über den allgemeinen Journal-Storno, nur über das Storno des Anlageguts.
    expect(await code(reverseJournalEntry(alt.orgId, r.asset.openingEntryId!, { reason: "Eröffnung falsch erfasst" }, "tester", altOpts))).toBe("ASSET_VIA_ASSETS");
    const c = await cancelFixedAsset(alt.orgId, r.asset.id, { reason: "Eröffnung falsch erfasst", idempotencyKey: key() }, "tester", altOpts);
    expect(c.reversalEntryId).not.toBeNull();
    expect((await verifyOrgChain(alt.orgId, "UI")).valid).toBe(true);
  });
});

describe("Storno", () => {
  it("gibt die Buchungszeile frei; neues Anlagegut aus derselben Zeile; Replay; zweites Storno -> ASSET_STATE", async () => {
    const buy = await buyAssetViaBank(o, { day: "2477-04-10", grossCents: 238_000, now: NOW });
    const a = await createFixedAsset(o.orgId, fromLine(buy.assetLineId), "tester", opts);
    const cancelInput = { reason: "Falsche Nutzungsdauer erfasst", idempotencyKey: key() };
    const c = await cancelFixedAsset(o.orgId, a.asset.id, cancelInput, "tester", opts);
    expect(c).toMatchObject({ replayed: false, releasedLineId: buy.assetLineId, reversalEntryId: null, date: "2477-06-15" });
    expect(c.asset).toMatchObject({ status: "CANCELLED", acquisitionLineId: null, bookValueCents: 0 });
    expect((await code(cancelFixedAsset(o.orgId, a.asset.id, cancelInput, "tester", opts)))).toBe("OK");
    expect((await cancelFixedAsset(o.orgId, a.asset.id, cancelInput, "tester", opts)).replayed).toBe(true);
    expect(await code(cancelFixedAsset(o.orgId, a.asset.id, { reason: "Andere Begründung hier", idempotencyKey: cancelInput.idempotencyKey }, "tester", opts))).toBe("IDEMPOTENCY_CONFLICT");
    expect(await code(cancelFixedAsset(o.orgId, a.asset.id, { reason: "Noch einmal stornieren", idempotencyKey: key() }, "tester", opts))).toBe("ASSET_STATE");
    const log = await dbInternal.changeLog.findFirstOrThrow({ where: { orgId: o.orgId, entity: "FIXED_ASSET", entityId: a.asset.id, action: "CANCEL" }, select: { diffJson: true } });
    expect(JSON.parse(log.diffJson)).toMatchObject({ releasedLineId: buy.assetLineId });

    expect((await listAssetCandidates(o.orgId)).map((x) => x.lineId)).toContain(buy.assetLineId);
    const again = await createFixedAsset(o.orgId, fromLine(buy.assetLineId, { usefulLifeMonths: 60 }), "tester", opts);
    expect(again.asset).toMatchObject({ acquisitionLineId: buy.assetLineId, usefulLifeMonths: 60, status: "ACTIVE" });
  });

  it("Storno der Anschaffungsbuchung (Bank-Rücknahme, Kasse) gesperrt, solange das Anlagegut besteht", async () => {
    const buy = await buyAssetViaBank(o, { day: "2477-04-11", grossCents: 47_600, now: NOW });
    const a = await createFixedAsset(o.orgId, fromLine(buy.assetLineId, { method: "GWG", usefulLifeMonths: undefined }), "tester", opts);
    const undo = () => undoBankAssignment(o.orgId, buy.txId, { assignmentId: buy.assignment.id, reason: "Falsch zugeordnet, Rücknahme", idempotencyKey: key() }, "tester", opts);
    expect(await code(undo())).toBe("ASSET_LINE_TAKEN");
    expect((await dbInternal.bankTransaction.findUniqueOrThrow({ where: { id: buy.txId }, select: { status: true } })).status).toBe("MATCHED");
    await cancelFixedAsset(o.orgId, a.asset.id, { reason: "Kauf wird rückgängig gemacht", idempotencyKey: key() }, "tester", opts);
    expect(await code(undo())).toBe("OK");
  });

  it("Storno gesperrt auch für Kassenstorno, Beleg-Storno und Handbuchungs-Storno (ASSET_LINE_TAKEN), nach Storno des Anlageguts frei", async () => {
    const withAsset = async (entryId: string) => {
      const line = await dbInternal.journalLine.findFirstOrThrow({ where: { entryId, side: "D", ledgerAccount: { kind: "ASSET" } }, select: { id: true } });
      return (await createFixedAsset(o.orgId, fromLine(line.id, { method: "GWG", usefulLifeMonths: undefined }), "tester", opts)).asset.id;
    };
    const cancel = (id: string) => cancelFixedAsset(o.orgId, id, { reason: "Kauf wird rückgängig gemacht", idempotencyKey: key() }, "tester", opts);

    // Kasse
    const book = await cashBook();
    await addCashEntry(o.orgId, { cashBookId: book, date: "2477-03-01", direction: "IN", amountCents: 100_000, categoryKey: "PRIVATEINLAGE", text: "Einlage", idempotencyKey: key() }, "tester", opts);
    const cash = await addCashEntry(o.orgId, { cashBookId: book, date: "2477-03-03", direction: "OUT", amountCents: 35_700, categoryKey: "ANLAGE_BUEROEINRICHTUNG", text: "Stuhl bar", idempotencyKey: key() }, "tester", opts);
    const cashAsset = await withAsset(cash.journalEntryId);
    const revCash = () => reverseCashEntry(o.orgId, { cashEntryId: cash.id, reason: "Falsch erfasst, Storno", idempotencyKey: key() }, "tester", opts);
    expect(await code(revCash())).toBe("ASSET_LINE_TAKEN");
    await cancel(cashAsset);
    expect(await code(revCash())).toBe("OK");

    // Eingangsbeleg (bezahlt gebucht, Geldkonto ohne IBAN)
    const direct = await mkMoneyAccount(o.orgId, 1290, null);
    const inc = await bookedIncomingFixture({ orgId: o.orgId, year: 2477, mode: "PAID", moneyAccountNumber: direct, lines: [{ categoryKey: "ANLAGE_BUEROEINRICHTUNG", netCents: 40_000, taxCode: "VST19" }], now: NOW });
    const incAsset = await withAsset(inc.entryId);
    const revInc = () => reverseIncomingBooking(o.orgId, inc.incomingId, { reason: "Beleg falsch gebucht" }, "tester", opts);
    expect(await code(revInc())).toBe("ASSET_LINE_TAKEN");
    await cancel(incAsset);
    expect(await code(revInc())).toBe("OK");

    // Handbuchung
    const manualEntry = await createManualEntry(
      o.orgId,
      { mode: "CATEGORY", categoryKey: "ANLAGE_BUEROEINRICHTUNG", flow: "OUT", grossCents: 47_600, moneyAccountNumber: direct, date: "2477-03-04", text: "Regal per Handbuchung", reason: "Beleg liegt in Papierform vor", idempotencyKey: key() },
      "tester",
      opts,
    );
    const manualAsset = await withAsset(manualEntry.id);
    const revManual = () => reverseJournalEntry(o.orgId, manualEntry.id, { reason: "Handbuchung falsch erfasst" }, "tester", opts);
    expect(await code(revManual())).toBe("ASSET_LINE_TAKEN");
    await cancel(manualAsset);
    expect(await code(revManual())).toBe("OK");
  });

  it("Altbestand: Eröffnung wird storniert; mit aktiver AfA -> DEPRECIATION_EXISTS", async () => {
    const r = await createFixedAsset(
      o.orgId,
      { source: "OPENING", costCents: 90_000, openingBookValueCents: 30_000, openingRemainingMonths: 12, takeoverMonth: "2477-02", ledgerAccountId: await accountId(o.orgId, 420), acquisitionDate: "2475-02-01", name: "Altbestand Storno", group: "OFFICE", method: "LINEAR", usefulLifeMonths: 36, idempotencyKey: key() },
      "tester",
      opts,
    );
    expect(r.asset).toMatchObject({ acquisitionDate: "2475-02-01", openingDate: "2477-02-01" });
    expect(await code(reverseJournalEntry(o.orgId, r.asset.openingEntryId!, { reason: "Doppelt übernommen" }, "tester", opts))).toBe("ASSET_VIA_ASSETS");
    const c = await cancelFixedAsset(o.orgId, r.asset.id, { reason: "Doppelt übernommen", idempotencyKey: key() }, "tester", opts);
    const rev = await dbInternal.journalEntry.findUniqueOrThrow({ where: { id: c.reversalEntryId! }, select: { reversesEntryId: true, originKey: true } });
    expect(rev).toEqual({ reversesEntryId: r.asset.openingEntryId, originKey: `REV:${r.asset.openingEntryId}` });
    expect(c.asset.events.find((e) => e.kind === "CANCEL")).toMatchObject({ journalEntryId: c.reversalEntryId });

    const m = await createFixedAsset(o.orgId, await manual(o, { name: "Mit AfA" }), "tester", opts);
    await bookDepreciation(o.orgId, m.asset.id, 2477, 1_000, NOW, "2477-05-31");
    expect(await code(cancelFixedAsset(o.orgId, m.asset.id, { reason: "Soll storniert werden", idempotencyKey: key() }, "tester", opts))).toBe("DEPRECIATION_EXISTS");
  });
});

describe("Abgang", () => {
  it("linear im Mai: zeitanteilige AfA bis einschließlich Mai und Restbuchwert, je eigene Buchung; Replay; zweiter Abgang -> ASSET_STATE", async () => {
    const buy = await buyAssetViaBank(o, { day: "2477-03-10", grossCents: 119_000, now: NOW });
    const a = await createFixedAsset(o.orgId, fromLine(buy.assetLineId), "tester", opts);
    const input = { date: "2477-05-20", kind: "SALE", reason, idempotencyKey: key() };
    const d = await disposeFixedAsset(o.orgId, a.asset.id, input, "tester", opts);
    // März bis Mai = 3 Monate: 1.000,00 × 3 / 36 = 83,33; Restbuchwert 916,67.
    expect(d).toMatchObject({ depreciationCents: 8_333, bookValueCents: 91_667, replayed: false });
    expect(d.journalEntryIds).toHaveLength(2);
    expect(await linesOf(d.journalEntryIds[0]!)).toEqual([
      [4830, "D", 8_333],
      [420, "C", 8_333],
    ]);
    expect(await linesOf(d.journalEntryIds[1]!)).toEqual([
      [2310, "D", 91_667],
      [420, "C", 91_667],
    ]);
    const heads = await dbInternal.journalEntry.findMany({ where: { id: { in: d.journalEntryIds } }, select: { origin: true, originId: true } });
    expect(heads.map((h) => h.origin)).toEqual(["ASSET", "ASSET"]);
    expect(heads.map((h) => h.originId).sort()).toEqual([d.depreciationEventId, d.disposalEventId].sort());
    expect(d.asset.status).toBe("DISPOSED");
    expect(d.asset.disposal).toEqual({ date: "2477-05-20", kind: "SALE", bookValueCents: 91_667 });
    const depr = d.asset.events.find((e) => e.kind === "DEPRECIATION")!;
    expect(depr).toMatchObject({ year: 2477, amountCents: 8_333, months: 3 });
    const keyRow = await dbInternal.assetEvent.findUniqueOrThrow({ where: { id: depr.id }, select: { eventKey: true } });
    expect(keyRow.eventKey).toBe(`DEPR:${a.asset.id}:2477:0`);
    // Anlagekonto des Guts ausgeglichen: Zugang 1.000,00 = AfA + Restbuchwert.
    expect(8_333 + 91_667).toBe(100_000);

    const replay = await disposeFixedAsset(o.orgId, a.asset.id, input, "tester", opts);
    expect(replay).toMatchObject({ replayed: true, journalEntryIds: d.journalEntryIds, bookValueCents: 91_667, depreciationCents: 8_333 });
    expect(await code(disposeFixedAsset(o.orgId, a.asset.id, { ...input, kind: "SCRAP" }, "tester", opts))).toBe("IDEMPOTENCY_CONFLICT");
    expect(await code(disposeFixedAsset(o.orgId, a.asset.id, { ...input, idempotencyKey: key() }, "tester", opts))).toBe("ASSET_STATE");
    expect(await code(cancelFixedAsset(o.orgId, a.asset.id, { reason: "Nach Abgang nicht mehr", idempotencyKey: key() }, "tester", opts))).toBe("ASSET_STATE");
  });

  it("AfA im Abgangsjahr schon gebucht -> DEPRECIATION_EXISTS; Abgang vor Anschaffung -> ASSET_STATE; geschlossener Monat -> PERIOD_CLOSED", async () => {
    const m = await createFixedAsset(o.orgId, await manual(o, { name: "Abgang Prüfung" }), "tester", opts);
    expect(await code(disposeFixedAsset(o.orgId, m.asset.id, { date: "2477-01-20", kind: "SCRAP", reason, idempotencyKey: key() }, "tester", opts))).toBe("ASSET_STATE");
    expect(await code(disposeFixedAsset(o.orgId, m.asset.id, { date: "2477-06-16", kind: "SCRAP", reason, idempotencyKey: key() }, "tester", opts))).toBe("BOOKING_DATE_INVALID");
    await closeMonth(o.orgId, 2477, 4);
    try {
      const before = await entryCount(o.orgId);
      expect(await code(disposeFixedAsset(o.orgId, m.asset.id, { date: "2477-04-20", kind: "SCRAP", reason, idempotencyKey: key() }, "tester", opts))).toBe("PERIOD_CLOSED");
      expect(await entryCount(o.orgId)).toBe(before);
    } finally {
      await reopenMonth(o.orgId, 2477, 4);
    }
    await bookDepreciation(o.orgId, m.asset.id, 2477, 2_000, NOW, "2477-05-31");
    expect(await code(disposeFixedAsset(o.orgId, m.asset.id, { date: "2477-06-01", kind: "SCRAP", reason, idempotencyKey: key() }, "tester", opts))).toBe("DEPRECIATION_EXISTS");
  });

  it("Folgejahr: Vorjahres-AfA fehlt -> ASSET_STATE; gebucht -> AfA bis Abgangsmonat und Restbuchwert; voll abgeschrieben -> Abgang ohne Buchung", async () => {
    const f = await mkBankAccountingOrg({ year: 2477, name: "Anlagen Folgejahr" });
    await addFiscalYear(f.orgId, 2478);
    const later = { now: new Date("2478-06-15T08:00:00.000Z") };
    const a = await createFixedAsset(f.orgId, await manual(f, { acquisitionDate: "2477-01-15", costCents: 24_000, usefulLifeMonths: 24 }), "tester", opts);
    expect(await code(disposeFixedAsset(f.orgId, a.asset.id, { date: "2478-03-01", kind: "SCRAP", reason, idempotencyKey: key() }, "tester", later))).toBe("ASSET_STATE");
    await bookDepreciation(f.orgId, a.asset.id, 2477, 12_000, later.now);
    const d = await disposeFixedAsset(f.orgId, a.asset.id, { date: "2478-03-01", kind: "SCRAP", reason, idempotencyKey: key() }, "tester", later);
    // 24.000 × 15 / 24 = 15.000 kumuliert bis März 2478, davon 12.000 gebucht -> 3.000 AfA 2478, Restbuchwert 9.000.
    expect(d).toMatchObject({ depreciationCents: 3_000, bookValueCents: 9_000 });

    const full = await createFixedAsset(f.orgId, await manual(f, { acquisitionDate: "2477-01-15", costCents: 12_000, usefulLifeMonths: 12 }), "tester", opts);
    await bookDepreciation(f.orgId, full.asset.id, 2477, 12_000, later.now);
    const before = await entryCount(f.orgId);
    const z = await disposeFixedAsset(f.orgId, full.asset.id, { date: "2478-02-10", kind: "SCRAP", reason, idempotencyKey: key() }, "tester", later);
    expect(z).toMatchObject({ depreciationCents: 0, bookValueCents: 0, depreciationEventId: null, journalEntryIds: [] });
    expect(z.asset.events.find((e) => e.kind === "DISPOSAL")).toMatchObject({ amountCents: 0, journalEntryId: null });
    expect(await entryCount(f.orgId)).toBe(before);
  });

  it("Sammelposten: Abgang ohne Buchung und ohne Betrag, Buchwert bleibt im Pool", async () => {
    const p = await mkBankAccountingOrg({ year: 2477, name: "Anlagen Poolabgang" });
    const pool = await createFixedAsset(p.orgId, await manual(p, { method: "POOL", usefulLifeMonths: undefined, costCents: 60_000, ledgerAccountId: await accountId(p.orgId, 485) }), "tester", opts);
    const before = await entryCount(p.orgId);
    const d = await disposeFixedAsset(p.orgId, pool.asset.id, { date: "2477-05-02", kind: "SALE", reason, idempotencyKey: key() }, "tester", opts);
    expect(d).toMatchObject({ depreciationCents: 0, bookValueCents: 0, journalEntryIds: [], depreciationEventId: null });
    expect(d.asset).toMatchObject({ status: "DISPOSED", bookValueCents: 60_000 });
    expect(await entryCount(p.orgId)).toBe(before);
  });

  it("AfA- oder Abgangskonto fehlt -> ASSET_ACCOUNT_MISSING, nichts geschrieben (nie raten)", async () => {
    const k = await mkBankAccountingOrg({ year: 2477, name: "Anlagen Konto fehlt" });
    const a = await createFixedAsset(k.orgId, await manual(k), "tester", opts);
    await dbInternal.ledgerAccount.updateMany({ where: { orgId: k.orgId, number: 2310 }, data: { archived: true } });
    const before = await entryCount(k.orgId);
    expect(await code(disposeFixedAsset(k.orgId, a.asset.id, { date: "2477-05-20", kind: "SCRAP", reason, idempotencyKey: key() }, "tester", opts))).toBe("ASSET_ACCOUNT_MISSING");
    expect(await entryCount(k.orgId)).toBe(before);
    expect(await dbInternal.assetEvent.count({ where: { orgId: k.orgId } })).toBe(0);
    await dbInternal.ledgerAccount.updateMany({ where: { orgId: k.orgId, number: 2310 }, data: { archived: false } });
    await dbInternal.ledgerAccount.updateMany({ where: { orgId: k.orgId, number: 4830 }, data: { euerKey: "BA_SONSTIGE" } });
    expect(await code(disposeFixedAsset(k.orgId, a.asset.id, { date: "2477-05-20", kind: "SCRAP", reason, idempotencyKey: key() }, "tester", opts))).toBe("ASSET_ACCOUNT_MISSING");
    expect(await entryCount(k.orgId)).toBe(before);
  });
});

describe("Stammtext, Lesen, Kasse, Schutz", () => {
  it("Stammtext ändern: nur Bezeichnung, Inventarnummer, Notiz; ChangeLog mit altem und neuem Namen, Notiz nur als geändert; Replay; Beträge -> VALIDATION", async () => {
    const a = await createFixedAsset(o.orgId, await manual(o, { name: "Vorher" }), "tester", opts);
    const patch = { name: "Nachher", inventoryNo: "INV-0001", note: "Im Lager", idempotencyKey: key() };
    const u = await updateFixedAssetText(o.orgId, a.asset.id, patch, "tester", opts);
    expect(u).toMatchObject({ changed: true, replayed: false, asset: { name: "Nachher", inventoryNo: "INV-0001", note: "Im Lager", costCents: 120_000 } });
    expect((await updateFixedAssetText(o.orgId, a.asset.id, patch, "tester", opts)).replayed).toBe(true);
    expect(await code(updateFixedAssetText(o.orgId, a.asset.id, { ...patch, name: "Wieder anders" }, "tester", opts))).toBe("IDEMPOTENCY_CONFLICT");
    expect((await updateFixedAssetText(o.orgId, a.asset.id, { name: "Nachher", idempotencyKey: key() }, "tester", opts)).changed).toBe(false);
    expect(await code(updateFixedAssetText(o.orgId, a.asset.id, { costCents: 1, idempotencyKey: key() }, "tester", opts))).toBe("VALIDATION");
    expect(await code(updateFixedAssetText(o.orgId, a.asset.id, { acquisitionDate: "2477-01-01", idempotencyKey: key() }, "tester", opts))).toBe("VALIDATION");
    const log = await dbInternal.changeLog.findFirstOrThrow({ where: { orgId: o.orgId, entity: "FIXED_ASSET", entityId: a.asset.id, action: "UPDATE" }, select: { diffJson: true } });
    expect(JSON.parse(log.diffJson)).toMatchObject({ changed: ["name", "inventoryNo", "note"] });
    expect(JSON.parse(log.diffJson).changes).toMatchObject({ name: { from: "Vorher", to: "Nachher" }, note: { changed: true } });
    expect(log.diffJson).not.toContain("Im Lager");
  });

  it("fremde oder unbekannte Anlage -> 404 in allen Pfaden", async () => {
    const mine = await createFixedAsset(o.orgId, await manual(o), "tester", opts);
    for (const id of [mine.asset.id, "gibt-es-nicht", "x".repeat(65)]) {
      expect(await code(getAsset(other.orgId, id, opts))).toBe("NOT_FOUND");
      expect(await code(updateFixedAssetText(other.orgId, id, { name: "X", idempotencyKey: key() }, "tester", opts))).toBe("NOT_FOUND");
      expect(await code(disposeFixedAsset(other.orgId, id, { date: "2477-05-20", kind: "SCRAP", reason, idempotencyKey: key() }, "tester", opts))).toBe("NOT_FOUND");
      expect(await code(cancelFixedAsset(other.orgId, id, { reason: "Fremdes Anlagegut", idempotencyKey: key() }, "tester", opts))).toBe("NOT_FOUND");
    }
    expect((await listAssets(other.orgId, opts)).some((a) => a.id === mine.asset.id)).toBe(false);
  });

  it("Liste und Einzelansicht: Status, Buchwert zum Stichtag, Plan mit gebuchter AfA", async () => {
    const a = await createFixedAsset(o.orgId, await manual(o, { name: "Lesen" }), "tester", opts);
    await bookDepreciation(o.orgId, a.asset.id, 2477, 3_000, NOW, "2477-05-31");
    const d = await getAsset(o.orgId, a.asset.id, opts);
    expect(d).toMatchObject({ status: "ACTIVE", bookValueCents: 117_000 });
    expect(d.plan[0]).toEqual({ year: 2477, plannedCents: 36_667, bookedCents: 3_000 });
    const list = await listAssets(o.orgId, opts);
    expect(list.find((x) => x.id === a.asset.id)).toMatchObject({ bookValueCents: 117_000, status: "ACTIVE" });
    expect(list.map((x) => x.number)).toEqual([...list.map((x) => x.number)].sort((x, y) => x - y));
  });

  it("Kasse: Anlagenkauf als Ausgabe mit Hinweis, als Einnahme -> BANK_DIRECTION_MISMATCH", async () => {
    const book = await cashBook();
    await addCashEntry(o.orgId, { cashBookId: book, date: "2477-03-01", direction: "IN", amountCents: 100_000, categoryKey: "PRIVATEINLAGE", text: "Einlage", idempotencyKey: key() }, "tester", opts);
    const raw = { cashBookId: book, date: "2477-03-02", direction: "OUT", amountCents: 35_700, categoryKey: "ANLAGE_BUEROEINRICHTUNG", text: "Stuhl bar bezahlt", idempotencyKey: key() };
    const r = await addCashEntry(o.orgId, raw, "tester", opts);
    expect(await linesOf(r.journalEntryId)).toEqual([
      [420, "D", 30_000],
      [1576, "D", 5_700],
      [1000, "C", 35_700],
    ]);
    expect(r.hint?.lineIds).toHaveLength(1);
    expect(r.hint).toMatchObject({ code: "ASSET_CREATE", text: "Anlagegut anlegen" });
    expect((await addCashEntry(o.orgId, raw, "tester", opts)).hint).toEqual(r.hint);
    const asset = await createFixedAsset(o.orgId, fromLine(r.hint!.lineIds[0]!, { method: "GWG", usefulLifeMonths: undefined }), "tester", opts);
    expect(asset.asset).toMatchObject({ costCents: 30_000, acquisitionDate: "2477-03-02" });
    expect((await addCashEntry(o.orgId, raw, "tester", opts)).hint).toBeUndefined();
    expect(await code(addCashEntry(o.orgId, { ...raw, direction: "IN", idempotencyKey: key() }, "tester", opts))).toBe("BANK_DIRECTION_MISMATCH");
  });

  it("Buchhaltung aus -> NOT_ENABLED in allen Pfaden", async () => {
    expect(await code(createFixedAsset(off, await manual({ orgId: off }), "tester", opts))).toBe("NOT_ENABLED");
    expect(await code(listAssets(off, opts))).toBe("NOT_ENABLED");
    expect(await code(listAssetCandidates(off))).toBe("NOT_ENABLED");
    expect(await code(getAsset(off, "gibt-es-nicht", opts))).toBe("NOT_ENABLED");
    expect(await code(disposeFixedAsset(off, "gibt-es-nicht", { date: "2477-05-20", kind: "SCRAP", reason, idempotencyKey: key() }, "tester", opts))).toBe("NOT_ENABLED");
    expect(await code(cancelFixedAsset(off, "gibt-es-nicht", { reason: "Buchhaltung ist aus", idempotencyKey: key() }, "tester", opts))).toBe("NOT_ENABLED");
    expect(await code(updateFixedAssetText(off, "gibt-es-nicht", { name: "X", idempotencyKey: key() }, "tester", opts))).toBe("NOT_ENABLED");
  });

  it("Hash-Kette gültig", async () => {
    for (const id of [o.orgId, other.orgId]) expect((await verifyOrgChain(id, "UI")).valid).toBe(true);
  });
});
