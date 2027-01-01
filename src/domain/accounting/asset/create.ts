/**
 * Anlagegut anlegen und Stammtext ändern (Schreibpfad, GoBD). Schreiben nur über den Transaktions-Client von `dbInternal`
 * (der geschützte Client sperrt `fixedAsset`), unter Ketten-Retry, Sperrreihenfolge D14: Org -> FixedAsset.
 *
 * `createFixedAsset` (Buchhaltung eingeschaltet):
 * - `LINE` (D8): Buchungszeile der Firma (sonst 404); Soll-Zeile auf einem Konto der Art ASSET mit EÜR-Schlüssel
 *   `NEUTRAL_ANLAGE`, Buchung aktiv (weder Storno noch storniert, nicht Herkunft IMPORT) -> sonst `ASSET_LINE_INVALID`; je Zeile
 *   höchstens ein Anlagegut (`ASSET_LINE_TAKEN`). Anschaffungskosten = Zeilenbetrag abzüglich Skonto (auch später gebuchtes,
 *   siehe `cost-changes.ts`), Konto = Zeilenkonto, Anschaffungstag
 *   Vorgabe Belegdatum, änderbar um höchstens 366 Tage.
 * - `MANUAL`: Konto der Firma der Art ASSET, nicht archiviert (`ASSET_ACCOUNT_MISSING`); keine Buchung (der Kauf ist
 *   anderweitig gebucht).
 * - `OPENING` (Altbestand, nur linear, Ruling P8): echtes Anschaffungsdatum (darf vor dem Buchführungsbeginn liegen, nie nach
 *   dem Übernahmetag) und echte Anschaffungskosten (≥ Restbuchwert); Übernahmetag = Buchführungsbeginn bzw. 1. des gewählten
 *   Übernahmemonats (≥ Beginn); Restbuchwert zum Übernahmetag als AfA-Basis, Restmonate ab dem Übernahmemonat; Eröffnungsbuchung
 *   am Übernahmetag D Anlagekonto / C Saldenvorträge (Herkunft IMPORT, Schlüssel `asset-opening:<id>`).
 * - LINE und MANUAL: Anschaffungstag ab Buchführungsbeginn (`BEFORE_START`); alle: höchstens heute (`BOOKING_DATE_INVALID`),
 *   Grenzen je Methode (`ASSET_LIMIT`), Poolwahl je Wirtschaftsjahr einheitlich (`POOL_ELECTION_CONFLICT`),
 *   `poolYear` = Anschaffungsjahr (nur Sammelposten), Nummer = max + 1 je Firma. ChangeLog `FIXED_ASSET`/`CREATE`.
 * - Idempotenz: Id = SHA-256 über Firma und Schlüssel; gleicher Inhalt -> `replayed`, abweichend -> `IDEMPOTENCY_CONFLICT`.
 *
 * `updateFixedAssetText`: nur Bezeichnung, Inventarnummer, Notiz (Beträge, Datum, Methode, Konto unveränderlich; Korrektur =
 * Storno + neu). ChangeLog `UPDATE` mit geänderten Feldnamen und Prüfsumme (ohne Texte).
 */
import { createHash } from "node:crypto";
import type { Prisma } from "@/generated/prisma/client";
import { dbInternal } from "@/lib/db";
import { lockOrganization, lockRow } from "@/lib/db-lock";
import { withChangeLogRetry } from "@/lib/chain-retry";
import { berlinDateKey, berlinMidnight, berlinParts, berlinYear, berlinYearStart } from "@/lib/berlin-time";
import { appendChangeLog } from "@/domain/audit";
import { canonicalize } from "@/domain/changelog";
import { NotFoundError } from "@/domain/errors";
import { fixedAssetCreateSchema, fixedAssetPatchSchema, type AssetMethod, type FixedAssetCreateInput } from "@/schemas/accounting-report";
import { ACCOUNTING_CHARTS } from "@/schemas/accounting";
import { POOL_MIN_EXCL_CENTS } from "@/domain/accounting/constants";
import { AccountingError } from "../errors";
import { assertNotFuture } from "../cash/entry";
import { cleanActor, parseOrValidation, resolveNow, type WriteOptions } from "../incoming/allocation";
import { writeJournalEntryWithinTx } from "../journal/write";
import { assetAccountNumber, assetDay, planOpening } from "../posting/asset";
import { costChangesByLine, reducedCents, withCostChanges } from "./cost-changes";
import { assertMethodLimits, assertPoolElection, type ElectionFact } from "./pool";
import {
  ASSET_LINE_NOT_FOUND,
  FIXED_ASSET_ENTITY,
  activeEvents,
  asMethod,
  assertAccountingEnabledWithinTx,
  assetIdFor,
  checkedAssetId,
  detailOf,
  loadAssetLedgerWithinTx,
  loadAssetWithinTx,
  type AssetDetail,
} from "./read";
import { changesOf } from "@/domain/audit/record";

type Tx = Prisma.TransactionClient;

const TX_OPTIONS = { timeout: 60_000, maxWait: 10_000 } as const;
const DAY_MS = 86_400_000;
/** Anschaffungstag aus einer Buchungszeile: höchstens so viele Tage vom Belegdatum entfernt (D8). */
export const LINE_DATE_TOLERANCE_DAYS = 366;

export interface FixedAssetWriteResult {
  asset: AssetDetail;
  /** true: gleicher Idempotenz-Schlüssel mit gleichem Inhalt schon verarbeitet, nichts neu geschrieben. */
  replayed: boolean;
}

export interface FixedAssetUpdateResult extends FixedAssetWriteResult {
  changed: boolean;
}

/** Laufende Tagesnummer des Berliner Kalendertags (Sommerzeit ohne Einfluss). */
function calendarIndex(d: Date): number {
  const p = berlinParts(d);
  return Date.UTC(p.year, p.month - 1, p.day) / DAY_MS;
}

function sha256(value: unknown): string {
  return createHash("sha256").update(canonicalize(value), "utf8").digest("hex");
}

/** Textfeld eines früheren ChangeLog-Eintrags (null: fehlt oder unlesbar). */
function loggedField(diffJson: string, field: "requestSha256" | "idempotencyId"): string | null {
  try {
    const parsed: unknown = JSON.parse(diffJson);
    if (typeof parsed === "object" && parsed !== null && field in parsed) {
      const v: unknown = (parsed as Record<string, unknown>)[field];
      return typeof v === "string" ? v : null;
    }
  } catch {
    return null;
  }
  return null;
}

/** Prüfsumme eines früheren Auftrags aus dem ChangeLog-Eintrag (null: unlesbar). */
function loggedSha(diffJson: string): string | null {
  return loggedField(diffJson, "requestSha256");
}

export const REMAINING_MONTHS_MESSAGE = "Restmonate: höchstens Nutzungsdauer abzüglich der Monate seit der Anschaffung";

/**
 * Höchste Restmonate eines Altbestands: Nutzungsdauer minus der seit der Anschaffung verstrichenen Monate (Anschaffungsmonat
 * zählt voll, bis vor den Übernahmemonat). Beispiel: Kauf 05/2024, 60 Monate, Übernahme 09/2026 -> 60 − 28 = 32.
 */
export function maxRemainingMonths(acquisitionDate: Date, takeoverDate: Date, usefulLifeMonths: number): number {
  const a = berlinParts(acquisitionDate);
  const t = berlinParts(takeoverDate);
  const elapsed = t.year * 12 + t.month - (a.year * 12 + a.month);
  return usefulLifeMonths - elapsed;
}

/**
 * Übernahmetag eines Altbestands (Ruling P8): ohne Angabe der Buchführungsbeginn, sonst der 1. des Übernahmemonats; liegt er im
 * Monat des Beginns, gilt der Beginn. Ein Monat vor dem Beginn -> BEFORE_START.
 */
function takeoverDay(start: Date, month: string | undefined): Date {
  if (month === undefined) return start;
  const first = berlinMidnight(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 1);
  const startMonth = berlinMidnight(berlinParts(start).year, berlinParts(start).month, 1);
  if (first.getTime() < startMonth.getTime()) throw new AccountingError("BEFORE_START");
  return first.getTime() < start.getTime() ? start : first;
}

interface Settings {
  chart: (typeof ACCOUNTING_CHARTS)[number];
  bookkeepingStart: Date;
}

async function loadSettingsWithinTx(tx: Tx, orgId: string): Promise<Settings> {
  const s = await tx.accountingSettings.findUnique({ where: { orgId }, select: { chart: true, bookkeepingStart: true } });
  const chart = ACCOUNTING_CHARTS.find((c) => c === s?.chart);
  if (!s || !chart || s.bookkeepingStart === null) throw new AccountingError("NOT_SET_UP");
  return { chart, bookkeepingStart: s.bookkeepingStart };
}

interface Resolved {
  /** Betrag bei Anlage (LINE: Zeilenbetrag; Skonto liest `withCostChanges` aus dem Journal). */
  costCents: number;
  /** Schon gebuchtes Skonto der Zeile: mindert die Anschaffungskosten für Grenzen und Poolwahl. */
  reducedCents: number;
  acquisitionDate: Date;
  /** Altbestand: Übernahmetag (Tag der Eröffnungsbuchung, Beginn der Rest-AfA); sonst null. */
  openingDate: Date | null;
  ledgerAccountId: string;
  accountNumber: number;
  acquisitionLineId: string | null;
}

/** Buchungszeile prüfen (D8) und Anschaffungskosten, Konto und Tag ableiten. */
async function resolveLine(tx: Tx, orgId: string, input: Extract<FixedAssetCreateInput, { source: "LINE" }>): Promise<Resolved> {
  const line = await tx.journalLine.findFirst({
    where: { id: input.acquisitionLineId, orgId },
    select: {
      id: true,
      side: true,
      amountCents: true,
      euerKey: true,
      accountNumber: true,
      ledgerAccountId: true,
      ledgerAccount: { select: { kind: true } },
      fixedAsset: { select: { id: true } },
      entry: { select: { origin: true, documentDate: true, reversesEntryId: true, reversedBy: { select: { id: true } }, assetOpening: { select: { id: true } } } },
    },
  });
  if (!line) throw new NotFoundError(ASSET_LINE_NOT_FOUND);
  const e = line.entry;
  if (line.side !== "D" || line.ledgerAccount.kind !== "ASSET" || line.euerKey !== "NEUTRAL_ANLAGE" || e.origin === "IMPORT" || e.reversesEntryId !== null || e.reversedBy !== null || e.assetOpening !== null) {
    throw new AccountingError("ASSET_LINE_INVALID");
  }
  if (line.fixedAsset !== null) throw new AccountingError("ASSET_LINE_TAKEN");
  let acquisitionDate = e.documentDate;
  if (input.acquisitionDate !== undefined) {
    acquisitionDate = assetDay(input.acquisitionDate);
    if (Math.abs(calendarIndex(acquisitionDate) - calendarIndex(e.documentDate)) > LINE_DATE_TOLERANCE_DAYS) throw new AccountingError("VALIDATION");
  }
  const changes = (await costChangesByLine(tx, orgId, [line.id])).get(line.id) ?? [];
  return { costCents: line.amountCents, reducedCents: reducedCents(changes), acquisitionDate, openingDate: null, ledgerAccountId: line.ledgerAccountId, accountNumber: line.accountNumber, acquisitionLineId: line.id };
}

/** Anlagekonto der Firma: Art ASSET mit EÜR-Schlüssel NEUTRAL_ANLAGE, nicht archiviert; fremde/unbekannte Id ebenfalls `ASSET_ACCOUNT_MISSING`. */
async function resolveAccount(tx: Tx, orgId: string, ledgerAccountId: string): Promise<{ id: string; number: number }> {
  const a = await tx.ledgerAccount.findFirst({ where: { id: ledgerAccountId, orgId }, select: { id: true, number: true, kind: true, euerKey: true, archived: true } });
  if (!a || a.kind !== "ASSET" || a.euerKey !== "NEUTRAL_ANLAGE" || a.archived) throw new AccountingError("ASSET_ACCOUNT_MISSING");
  return { id: a.id, number: a.number };
}

/**
 * Bisherige Wahl im Anschaffungsjahr: GWG, Sammelposten und lineare Güter über 250,00 bis 1.000,00 (§ 6 Abs. 2a S. 5 EStG);
 * ohne Altbestand, stornierte Güter zählen nicht.
 */
async function electionFactsWithinTx(tx: Tx, orgId: string, year: number): Promise<ElectionFact[]> {
  const rows = await tx.fixedAsset.findMany({
    where: {
      orgId,
      source: { not: "OPENING" },
      acquisitionDate: { gte: berlinYearStart(year), lt: berlinYearStart(year + 1) },
      // Obergrenze nicht in der Abfrage: Skonto kann ein Gut unter 1.000,00 bringen (geprüft in `assertPoolElection`).
      OR: [{ method: { in: ["GWG", "POOL"] } }, { method: "LINEAR", costCents: { gt: POOL_MIN_EXCL_CENTS } }],
    },
    select: { method: true, costCents: true, acquisitionDate: true, acquisitionLineId: true, assetEvents: { select: { id: true, kind: true, reversesEventId: true } } },
  });
  return (await withCostChanges(tx, orgId, rows)).map((r) => ({
    year: berlinYear(r.acquisitionDate),
    method: asMethod(r.method),
    costCents: r.costCents - reducedCents(r.costChanges),
    cancelled: activeEvents(r.assetEvents).some((e) => e.kind === "CANCEL"),
  }));
}

export async function createFixedAsset(orgId: string, raw: unknown, actor: string, options: WriteOptions = {}): Promise<FixedAssetWriteResult> {
  const input = parseOrValidation(() => fixedAssetCreateSchema.parse(raw));
  const who = cleanActor(actor);
  const now = resolveNow(options);
  const id = assetIdFor(orgId, "create", input.idempotencyKey);
  const request: Record<string, unknown> = { ...input };
  delete request.idempotencyKey;
  const requestSha256 = sha256(request);
  if (input.source === "OPENING" && input.method !== "LINEAR") throw new AccountingError("VALIDATION");
  if (input.source === "OPENING" && input.usefulLifeMonths !== undefined && input.openingRemainingMonths > input.usefulLifeMonths) throw new AccountingError("VALIDATION");

  return withChangeLogRetry(() =>
    dbInternal.$transaction(async (tx) => {
      await lockOrganization(tx, orgId);
      await assertAccountingEnabledWithinTx(tx, orgId);

      const existing = await tx.fixedAsset.findFirst({ where: { id, orgId }, select: { id: true } });
      if (existing) {
        const log = await tx.changeLog.findFirst({ where: { orgId, entity: FIXED_ASSET_ENTITY, entityId: id, action: "CREATE" }, select: { diffJson: true } });
        if (log === null || loggedSha(log.diffJson) !== requestSha256) throw new AccountingError("IDEMPOTENCY_CONFLICT");
        const { asset, events } = await loadAssetWithinTx(tx, orgId, id);
        return { asset: detailOf(asset, events, now), replayed: true };
      }

      const settings = await loadSettingsWithinTx(tx, orgId);
      let resolved: Resolved;
      if (input.source === "LINE") {
        resolved = await resolveLine(tx, orgId, input);
      } else {
        const account = await resolveAccount(tx, orgId, input.ledgerAccountId);
        resolved = {
          costCents: input.costCents,
          reducedCents: 0,
          acquisitionDate: assetDay(input.acquisitionDate),
          openingDate: input.source === "OPENING" ? takeoverDay(settings.bookkeepingStart, input.takeoverMonth) : null,
          ledgerAccountId: account.id,
          accountNumber: account.number,
          acquisitionLineId: null,
        };
      }
      const day = berlinDateKey(resolved.acquisitionDate);
      if (resolved.openingDate !== null) {
        // Altbestand (Ruling P8): echtes Anschaffungsdatum darf vor dem Buchführungsbeginn liegen, nie nach dem Übernahmetag.
        if (resolved.acquisitionDate.getTime() > resolved.openingDate.getTime()) throw new AccountingError("VALIDATION");
        assertNotFuture(berlinDateKey(resolved.openingDate), now);
        if (input.source === "OPENING" && input.usefulLifeMonths !== undefined) {
          const max = maxRemainingMonths(resolved.acquisitionDate, resolved.openingDate, input.usefulLifeMonths);
          if (input.openingRemainingMonths > max) throw new AccountingError("VALIDATION", [REMAINING_MONTHS_MESSAGE]);
        }
      } else {
        if (resolved.acquisitionDate.getTime() < settings.bookkeepingStart.getTime()) throw new AccountingError("BEFORE_START");
        assertNotFuture(day, now);
      }

      const method: AssetMethod = input.method;
      const effectiveCents = resolved.costCents - resolved.reducedCents;
      assertMethodLimits(method, effectiveCents);
      const year = berlinYear(resolved.acquisitionDate);
      if (input.source !== "OPENING") assertPoolElection(year, method, effectiveCents, await electionFactsWithinTx(tx, orgId, year));

      const max = await tx.fixedAsset.aggregate({ where: { orgId }, _max: { number: true } });
      const number = (max._max.number ?? 0) + 1;

      let openingEntryId: string | null = null;
      if (input.source === "OPENING") {
        const accounts = await loadAssetLedgerWithinTx(tx, orgId);
        assetAccountNumber(resolved.accountNumber, accounts);
        const draft = planOpening({ assetId: id, assetNumber: number, accountNumber: resolved.accountNumber, bookValueCents: input.openingBookValueCents, day: resolved.openingDate ?? resolved.acquisitionDate, accounts });
        const entry = await writeJournalEntryWithinTx(tx, orgId, draft, { actor: who, now });
        openingEntryId = entry.id;
      }

      const poolYear = method === "POOL" ? year : null;
      await tx.fixedAsset.create({
        data: {
          id,
          orgId,
          number,
          name: input.name,
          group: input.group,
          method,
          acquisitionDate: resolved.acquisitionDate,
          costCents: resolved.costCents,
          usefulLifeMonths: input.usefulLifeMonths ?? null,
          ledgerAccountId: resolved.ledgerAccountId,
          acquisitionLineId: resolved.acquisitionLineId,
          source: input.source,
          openingBookValueCents: input.source === "OPENING" ? input.openingBookValueCents : null,
          openingRemainingMonths: input.source === "OPENING" ? input.openingRemainingMonths : null,
          openingEntryId,
          poolYear,
          createdBy: who,
          updatedBy: who,
        },
        select: { id: true },
      });
      await appendChangeLog(tx, {
        orgId,
        entity: FIXED_ASSET_ENTITY,
        entityId: id,
        action: "CREATE",
        actor: who,
        at: now,
        diff: {
          number,
          source: input.source,
          method,
          group: input.group,
          costCents: resolved.costCents,
          ...(resolved.reducedCents !== 0 ? { reducedCents: resolved.reducedCents } : {}),
          acquisitionDate: day,
          accountNumber: resolved.accountNumber,
          usefulLifeMonths: input.usefulLifeMonths ?? null,
          acquisitionLineId: resolved.acquisitionLineId,
          openingEntryId,
          openingBookValueCents: input.source === "OPENING" ? input.openingBookValueCents : null,
          openingRemainingMonths: input.source === "OPENING" ? input.openingRemainingMonths : null,
          openingDate: resolved.openingDate === null ? null : berlinDateKey(resolved.openingDate),
          poolYear,
          requestSha256,
        },
      });
      const { asset, events } = await loadAssetWithinTx(tx, orgId, id);
      return { asset: detailOf(asset, events, now), replayed: false };
    }, TX_OPTIONS),
  );
}

type TextField = "name" | "inventoryNo" | "note";
const TEXT_FIELDS: readonly TextField[] = ["name", "inventoryNo", "note"];

export async function updateFixedAssetText(orgId: string, assetId: string, raw: unknown, actor: string, options: WriteOptions = {}): Promise<FixedAssetUpdateResult> {
  const id = checkedAssetId(assetId);
  const input = parseOrValidation(() => fixedAssetPatchSchema.parse(raw));
  const who = cleanActor(actor);
  const now = resolveNow(options);
  const { idempotencyKey, ...patch } = input;
  // Idempotenz-Id je Anlagegut abgeleitet: gesucht wird nur in den ChangeLog-Einträgen dieses Guts (Index entity + entityId).
  const idempotencyId = assetIdFor(orgId, "update", `${id}:${idempotencyKey}`);
  const requestSha256 = sha256({ assetId: id, ...patch });

  return withChangeLogRetry(() =>
    dbInternal.$transaction(async (tx) => {
      await lockOrganization(tx, orgId);
      await assertAccountingEnabledWithinTx(tx, orgId);
      await lockRow(tx, "FixedAsset", id, orgId);
      const updates = await tx.changeLog.findMany({ where: { orgId, entity: FIXED_ASSET_ENTITY, entityId: id, action: "UPDATE" }, select: { diffJson: true } });
      const earlier = updates.find((u) => loggedField(u.diffJson, "idempotencyId") === idempotencyId);
      if (earlier) {
        if (loggedSha(earlier.diffJson) !== requestSha256) throw new AccountingError("IDEMPOTENCY_CONFLICT");
        const { asset, events } = await loadAssetWithinTx(tx, orgId, id);
        return { asset: detailOf(asset, events, now), changed: true, replayed: true };
      }
      const before = await loadAssetWithinTx(tx, orgId, id);
      const next = { name: before.asset.name, inventoryNo: before.asset.inventoryNo, note: before.asset.note };
      if (patch.name !== undefined) next.name = patch.name;
      if (patch.inventoryNo !== undefined) next.inventoryNo = patch.inventoryNo === null || patch.inventoryNo === "" ? null : patch.inventoryNo;
      if (patch.note !== undefined) next.note = patch.note === null || patch.note === "" ? null : patch.note;
      const changed = TEXT_FIELDS.filter((f) => next[f] !== before.asset[f]);
      if (changed.length === 0) return { asset: detailOf(before.asset, before.events, now), changed: false, replayed: false };
      const upd = await tx.fixedAsset.updateMany({ where: { id, orgId }, data: { ...next, updatedBy: who } });
      if (upd.count !== 1) throw new NotFoundError("Anlagegut nicht gefunden.");
      await appendChangeLog(tx, {
        orgId,
        entity: FIXED_ASSET_ENTITY,
        entityId: id,
        action: "UPDATE",
        actor: who,
        at: now,
        diff: { number: before.asset.number, changed, idempotencyId, requestSha256, changes: changesOf({ values: { name: before.asset.name, inventoryNo: before.asset.inventoryNo }, hidden: { note: before.asset.note } }, { values: { name: next.name, inventoryNo: next.inventoryNo }, hidden: { note: next.note } }) },
      });
      const { asset, events } = await loadAssetWithinTx(tx, orgId, id);
      return { asset: detailOf(asset, events, now), changed: true, replayed: false };
    }, TX_OPTIONS),
  );
}
