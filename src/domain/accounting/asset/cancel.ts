/**
 * Storno eines Anlageguts (Korrektur = Storno + neu anlegen; Beträge, Datum und Methode sind unveränderlich). Schreibpfad
 * GoBD, Ketten-Retry, eine Transaktion, Sperrreihenfolge D14: Org -> FixedAsset.
 *
 * Nur ohne aktive AfA (`DEPRECIATION_EXISTS`) und ohne Abgang bzw. früheres Storno (`ASSET_STATE`). Eine Eröffnungsbuchung
 * (Altbestand) wird per Generalumkehr storniert (Datum nach Spec 3.7: geschlossener Monat -> erster offener Folgemonat).
 * Ereignis `CANCEL` (append-only, verweist auf die Storno-Buchung); die Buchungszeile eines Anlageguts aus einer Buchung wird
 * wieder frei (die Verknüpfung steht im ChangeLog `FIXED_ASSET`/`CANCEL`).
 * Idempotenz: Id des Ereignisses = SHA-256 über Firma und Schlüssel; gleiche Begründung -> `replayed`, sonst
 * `IDEMPOTENCY_CONFLICT`.
 */
import { dbInternal } from "@/lib/db";
import { lockOrganization, lockRow } from "@/lib/db-lock";
import { withChangeLogRetry } from "@/lib/chain-retry";
import { berlinDateKey, berlinMidnight, berlinParts, berlinYear } from "@/lib/berlin-time";
import { appendChangeLog } from "@/domain/audit";
import { assetCancelSchema } from "@/schemas/accounting-report";
import { AccountingError } from "../errors";
import { cleanActor, parseOrValidation, resolveNow, type WriteOptions } from "../incoming/allocation";
import { reverseJournalEntryWithinTx } from "../journal/write";
import { cancelEventKey } from "../posting/asset";
import { EVENT_SELECT, FIXED_ASSET_ENTITY, activeEvents, assertAccountingEnabledWithinTx, assetIdFor, checkedAssetId, detailOf, loadAssetWithinTx, statusOf, type AssetDetail } from "./read";

const TX_OPTIONS = { timeout: 60_000, maxWait: 10_000 } as const;

export interface CancelResult {
  asset: AssetDetail;
  cancelEventId: string;
  /** Storno der Eröffnungsbuchung (nur Altbestand). */
  reversalEntryId: string | null;
  /** Wieder freigegebene Buchungszeile (nur Anlagegut aus einer Buchung). */
  releasedLineId: string | null;
  /** Berliner Tag des Stornos (ISO). */
  date: string;
  replayed: boolean;
}

export async function cancelFixedAsset(orgId: string, assetId: string, raw: unknown, actor: string, options: WriteOptions = {}): Promise<CancelResult> {
  const id = checkedAssetId(assetId);
  const input = parseOrValidation(() => assetCancelSchema.parse(raw));
  const who = cleanActor(actor);
  const now = resolveNow(options);
  const cancelId = assetIdFor(orgId, "cancel", input.idempotencyKey);

  return withChangeLogRetry(() =>
    dbInternal.$transaction(async (tx) => {
      await lockOrganization(tx, orgId);
      await assertAccountingEnabledWithinTx(tx, orgId);
      await lockRow(tx, "FixedAsset", id, orgId);

      const earlier = await tx.assetEvent.findFirst({ where: { id: cancelId, orgId }, select: EVENT_SELECT });
      if (earlier) {
        if (earlier.assetId !== id || earlier.kind !== "CANCEL" || earlier.reason !== input.reason) throw new AccountingError("IDEMPOTENCY_CONFLICT");
        const log = await tx.changeLog.findFirst({ where: { orgId, entity: FIXED_ASSET_ENTITY, entityId: id, action: "CANCEL" }, select: { diffJson: true } });
        const released = log === null ? null : releasedLineOf(log.diffJson);
        const { asset, events } = await loadAssetWithinTx(tx, orgId, id);
        return { asset: detailOf(asset, events, now), cancelEventId: earlier.id, reversalEntryId: earlier.journalEntryId, releasedLineId: released, date: berlinDateKey(earlier.eventDate), replayed: true };
      }

      const { asset, events } = await loadAssetWithinTx(tx, orgId, id);
      if (statusOf(events) !== "ACTIVE") throw new AccountingError("ASSET_STATE");
      if (activeEvents(events).some((e) => e.kind === "DEPRECIATION")) throw new AccountingError("DEPRECIATION_EXISTS");

      let reversalEntryId: string | null = null;
      const today = berlinParts(now);
      let eventDate = berlinMidnight(today.year, today.month, today.day);
      if (asset.openingEntryId !== null) {
        const rev = await reverseJournalEntryWithinTx(tx, orgId, asset.openingEntryId, { actor: who, now, reason: input.reason, allowAssetOpening: true });
        reversalEntryId = rev.id;
        eventDate = rev.bookingDate;
      }
      await tx.assetEvent.create({
        data: {
          id: cancelId,
          orgId,
          assetId: id,
          kind: "CANCEL",
          year: berlinYear(eventDate),
          eventDate,
          amountCents: 0,
          journalEntryId: reversalEntryId,
          eventKey: cancelEventKey(id),
          reason: input.reason,
          createdBy: who,
        },
        select: { id: true },
      });
      const releasedLineId = asset.acquisitionLineId;
      if (releasedLineId !== null) {
        const upd = await tx.fixedAsset.updateMany({ where: { id, orgId, acquisitionLineId: releasedLineId }, data: { acquisitionLineId: null, updatedBy: who } });
        if (upd.count !== 1) throw new AccountingError("ASSET_STATE");
      }
      await appendChangeLog(tx, {
        orgId,
        entity: FIXED_ASSET_ENTITY,
        entityId: id,
        action: "CANCEL",
        actor: who,
        at: now,
        diff: { number: asset.number, cancelEventId: cancelId, releasedLineId, openingEntryId: asset.openingEntryId, reversalEntryId, date: berlinDateKey(eventDate), reason: input.reason },
      });
      const after = await loadAssetWithinTx(tx, orgId, id);
      return { asset: detailOf(after.asset, after.events, now), cancelEventId: cancelId, reversalEntryId, releasedLineId, date: berlinDateKey(eventDate), replayed: false };
    }, TX_OPTIONS),
  );
}

function releasedLineOf(diffJson: string): string | null {
  try {
    const parsed: unknown = JSON.parse(diffJson);
    if (typeof parsed === "object" && parsed !== null && "releasedLineId" in parsed && typeof parsed.releasedLineId === "string") return parsed.releasedLineId;
  } catch {
    return null;
  }
  return null;
}
