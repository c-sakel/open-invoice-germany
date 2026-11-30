/**
 * Abgang eines Anlageguts (Verkauf oder Verschrottung), Schreibpfad GoBD. Ketten-Retry, eine Transaktion, Sperrreihenfolge
 * D14: Org -> FixedAsset. Ereignisse nur anlegen (append-only), Buchungen nur über den Journal-Dienst.
 *
 * - Linear, Altbestand und GWG: im Abgangsjahr darf noch keine aktive AfA gebucht sein (`DEPRECIATION_EXISTS`), die AfA der
 *   Vorjahre muss gebucht sein und es gibt keine AfA nach dem Abgangsjahr (`ASSET_STATE`); der Abgangsmonat muss offen sein
 *   (`PERIOD_CLOSED`). Ereignis DEPRECIATION mit der zeitanteiligen AfA bis einschließlich Abgangsmonat (Buchung D AfA-Konto /
 *   C Anlagekonto) und DISPOSAL mit dem Restbuchwert (Buchung D Anlagenabgang Restbuchwert bei Buchverlust / C Anlagekonto;
 *   Restbuchwert 0 -> ohne Buchung). Den Erlös bucht der Bediener selbst (Kategorie „Anlagenverkauf“).
 * - Sammelposten: DISPOSAL ohne Buchung und ohne Betrag; der Abgang mindert den Pool nicht (§ 6 Abs. 2a S. 3 EStG), die
 *   Auflösung läuft weiter.
 * - Konten nie raten: fehlt das AfA- oder Abgangskonto -> `ASSET_ACCOUNT_MISSING` (vor jedem Schreiben).
 * - Idempotenz: Ids der Ereignisse = SHA-256 über Firma und Schlüssel; gleicher Inhalt -> `replayed`, sonst
 *   `IDEMPOTENCY_CONFLICT`. ChangeLog `FIXED_ASSET`/`DISPOSE`.
 */
import type { Prisma } from "@/generated/prisma/client";
import { dbInternal } from "@/lib/db";
import { lockOrganization, lockRow } from "@/lib/db-lock";
import { withChangeLogRetry } from "@/lib/chain-retry";
import { berlinDateKey, berlinParts } from "@/lib/berlin-time";
import { appendChangeLog } from "@/domain/audit";
import { assetDisposeSchema, type DisposalKind } from "@/schemas/accounting-report";
import { ACCOUNTING_CHARTS } from "@/schemas/accounting";
import { AccountingError } from "../errors";
import { assertNotFuture } from "../cash/entry";
import { cleanActor, parseOrValidation, resolveNow, type WriteOptions } from "../incoming/allocation";
import { assertBookableWithinTx } from "../journal/bookable";
import { writeJournalEntryWithinTx } from "../journal/write";
import {
  assetBasis,
  assetDay,
  depreciationEventKey,
  disposalEventKey,
  monthlySchedule,
  planDepreciation,
  planDisposal,
  type AssetRef,
} from "../posting/asset";
import { disposalAfa } from "./schedule";
import {
  EVENT_SELECT,
  FIXED_ASSET_ENTITY,
  activeEvents,
  assertAccountingEnabledWithinTx,
  asGroup,
  asMethod,
  assetIdFor,
  checkedAssetId,
  detailOf,
  loadAssetLedgerWithinTx,
  loadAssetWithinTx,
  planFacts,
  statusOf,
  type AssetDetail,
} from "./read";

type Tx = Prisma.TransactionClient;

const TX_OPTIONS = { timeout: 60_000, maxWait: 10_000 } as const;

export interface DisposeResult {
  asset: AssetDetail;
  /** Zeitanteilige AfA des Abgangsjahres (0 bei Sammelposten oder voll abgeschriebenem Gut). */
  depreciationCents: number;
  /** Restbuchwert zum Abgang (0 bei Sammelposten). */
  bookValueCents: number;
  depreciationEventId: string | null;
  disposalEventId: string;
  journalEntryIds: string[];
  replayed: boolean;
}

async function chartWithinTx(tx: Tx, orgId: string): Promise<(typeof ACCOUNTING_CHARTS)[number]> {
  const s = await tx.accountingSettings.findUnique({ where: { orgId }, select: { chart: true } });
  const chart = ACCOUNTING_CHARTS.find((c) => c === s?.chart);
  if (!chart) throw new AccountingError("NOT_SET_UP");
  return chart;
}

/** Monate des Abgangsjahres mit AfA (vom späteren aus Planbeginn und Jahresanfang bis zum Abgangsmonat, höchstens bis Planende). */
function monthsInYear(start: { year: number; month: number }, months: number, disposal: { year: number; month: number }): number {
  const startIdx = start.year * 12 + start.month - 1;
  const lastIdx = Math.min(startIdx + months - 1, disposal.year * 12 + disposal.month - 1);
  const firstIdx = Math.max(startIdx, disposal.year * 12);
  return Math.max(0, lastIdx - firstIdx + 1);
}

export async function disposeFixedAsset(orgId: string, assetId: string, raw: unknown, actor: string, options: WriteOptions = {}): Promise<DisposeResult> {
  const id = checkedAssetId(assetId);
  const input = parseOrValidation(() => assetDisposeSchema.parse(raw));
  const who = cleanActor(actor);
  const now = resolveNow(options);
  const disposalId = assetIdFor(orgId, "dispose", input.idempotencyKey);
  const deprId = assetIdFor(orgId, "dispose-depreciation", input.idempotencyKey);
  const day = assetDay(input.date);
  const kind: DisposalKind = input.kind;

  return withChangeLogRetry(() =>
    dbInternal.$transaction(async (tx) => {
      await lockOrganization(tx, orgId);
      await assertAccountingEnabledWithinTx(tx, orgId);
      await lockRow(tx, "FixedAsset", id, orgId);

      const earlier = await tx.assetEvent.findFirst({ where: { id: disposalId, orgId }, select: EVENT_SELECT });
      if (earlier) {
        if (earlier.assetId !== id || earlier.kind !== "DISPOSAL" || berlinDateKey(earlier.eventDate) !== input.date || earlier.disposalKind !== kind || earlier.reason !== input.reason) {
          throw new AccountingError("IDEMPOTENCY_CONFLICT");
        }
        const depr = await tx.assetEvent.findFirst({ where: { id: deprId, orgId }, select: { id: true, amountCents: true, journalEntryId: true } });
        const { asset, events } = await loadAssetWithinTx(tx, orgId, id);
        return {
          asset: detailOf(asset, events, now),
          depreciationCents: depr?.amountCents ?? 0,
          bookValueCents: earlier.amountCents,
          depreciationEventId: depr?.id ?? null,
          disposalEventId: earlier.id,
          journalEntryIds: [depr?.journalEntryId ?? null, earlier.journalEntryId].filter((x): x is string => x !== null),
          replayed: true,
        };
      }

      const { asset, events } = await loadAssetWithinTx(tx, orgId, id);
      if (statusOf(events) !== "ACTIVE") throw new AccountingError("ASSET_STATE");
      // Abgang frühestens am Anschaffungstag, beim Altbestand frühestens am Übernahmetag.
      const startDate = asset.method === "POOL" ? asset.acquisitionDate : assetBasis(planFacts(asset)).startDate;
      if (day.getTime() < startDate.getTime()) throw new AccountingError("ASSET_STATE");
      assertNotFuture(input.date, now);
      const disposalMonth = { year: berlinParts(day).year, month: berlinParts(day).month };
      const year = disposalMonth.year;
      const method = asMethod(asset.method);

      let depreciationCents = 0;
      let bookValueCents = 0;
      let depreciationEventId: string | null = null;
      const journalEntryIds: string[] = [];
      let disposalEntryId: string | null = null;

      if (method !== "POOL") {
        const schedule = monthlySchedule(planFacts(asset));
        if (schedule === null) throw new AccountingError("ASSET_STATE");
        const active = activeEvents(events).filter((e) => e.kind === "DEPRECIATION");
        if (active.some((e) => e.year === year)) throw new AccountingError("DEPRECIATION_EXISTS");
        if (active.some((e) => e.year === null || e.year > year)) throw new AccountingError("ASSET_STATE");
        // Vorjahre: jede geplante AfA vor dem Abgangsjahr muss gebucht sein (sonst stimmte der Restbuchwert nicht).
        const bookedYears = new Set(active.map((e) => e.year));
        if (schedule.years.some((y) => y.year < year && y.amountCents > 0 && !bookedYears.has(y.year))) throw new AccountingError("ASSET_STATE");
        const bookedBefore = active.reduce((s, e) => s + e.amountCents, 0);
        const afa = disposalAfa(schedule, disposalMonth);
        depreciationCents = afa.years.find((y) => y.year === year)?.amountCents ?? 0;
        bookValueCents = schedule.basisCents - bookedBefore - depreciationCents;
        if (bookValueCents < 0) throw new AccountingError("ASSET_STATE");

        // Monat offen und Geschäftsjahr vorhanden, auch wenn nichts zu buchen ist.
        await assertBookableWithinTx(tx, orgId, day, "POST", { now });
        const chart = await chartWithinTx(tx, orgId);
        const accounts = await loadAssetLedgerWithinTx(tx, orgId);
        const ref: AssetRef = { number: asset.number, method, group: asGroup(asset.group), accountNumber: asset.ledgerAccount.number };
        // Beide Entwürfe vor dem ersten Schreiben: fehlende Konten brechen ohne Teilbuchung ab.
        const deprDraft = depreciationCents > 0 ? planDepreciation({ asset: ref, eventId: deprId, year, amountCents: depreciationCents, day, chart, accounts }) : null;
        const dispDraft = planDisposal({ asset: ref, eventId: disposalId, bookValueCents, day, chart, accounts });

        if (deprDraft !== null) {
          const entry = await writeJournalEntryWithinTx(tx, orgId, deprDraft, { actor: who, now });
          journalEntryIds.push(entry.id);
          const generation = events.filter((e) => e.kind === "DEPRECIATION" && e.year === year).length;
          await tx.assetEvent.create({
            data: {
              id: deprId,
              orgId,
              assetId: id,
              kind: "DEPRECIATION",
              year,
              eventDate: day,
              amountCents: depreciationCents,
              months: monthsInYear(schedule.start, schedule.months, disposalMonth),
              journalEntryId: entry.id,
              eventKey: depreciationEventKey(id, year, generation),
              createdBy: who,
            },
            select: { id: true },
          });
          depreciationEventId = deprId;
        }
        if (dispDraft !== null) {
          const entry = await writeJournalEntryWithinTx(tx, orgId, dispDraft, { actor: who, now });
          journalEntryIds.push(entry.id);
          disposalEntryId = entry.id;
        }
      }

      await tx.assetEvent.create({
        data: {
          id: disposalId,
          orgId,
          assetId: id,
          kind: "DISPOSAL",
          year,
          eventDate: day,
          amountCents: bookValueCents,
          disposalKind: kind,
          journalEntryId: disposalEntryId,
          eventKey: disposalEventKey(id),
          reason: input.reason,
          createdBy: who,
        },
        select: { id: true },
      });
      await appendChangeLog(tx, {
        orgId,
        entity: FIXED_ASSET_ENTITY,
        entityId: id,
        action: "DISPOSE",
        actor: who,
        at: now,
        diff: {
          number: asset.number,
          date: input.date,
          kind,
          depreciationCents,
          bookValueCents,
          depreciationEventId,
          disposalEventId: disposalId,
          journalEntryIds,
          reason: input.reason,
        },
      });
      const after = await loadAssetWithinTx(tx, orgId, id);
      return {
        asset: detailOf(after.asset, after.events, now),
        depreciationCents,
        bookValueCents,
        depreciationEventId,
        disposalEventId: disposalId,
        journalEntryIds,
        replayed: false,
      };
    }, TX_OPTIONS),
  );
}
