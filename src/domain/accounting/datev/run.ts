/**
 * Übergabe an die Kanzlei als DATEV-Stapel aus dem Journal: Vorschau, Lauf mit Protokoll und Übergabestand je Monat.
 * Der Lauf schreibt in einer Transaktion unter der Organisationssperre: `DatevExport` (source JOURNAL), je Buchung einen
 * `JournalExportItem` JOURNAL, den Übergabevermerk der Perioden und das Änderungsprotokoll; das ZIP liegt danach write-once im
 * Archiv. Zwei gleichzeitige Läufe übergeben jede Buchung nur einmal (Sperre, dazu `handoverKey` eindeutig).
 */
import { randomUUID } from "node:crypto";
import { dbInternal } from "@/lib/db";
import { lockOrganization } from "@/lib/db-lock";
import { withChangeLogRetry } from "@/lib/chain-retry";
import { berlinMonthKey } from "@/lib/berlin-time";
import { chunkIds } from "@/lib/id-filter";
import { removeArchiveFile, sha256Hex, writeArchiveFile } from "@/lib/archive/storage";
import { appendChangeLog } from "@/domain/audit";
import { logActivity } from "@/domain/activity/log";
import { DatevExportError } from "@/domain/export/datev/errors";
import { getDatevExport, type DatevExportView } from "@/domain/export/datev/run";
import { journalBatchRequestSchema } from "@/schemas/accounting-datev";
import { recordJournalExportItemsWithinTx } from "../journal/write";
import { assertEnabledWithinTx, markHandedOverWithinTx } from "../period";
import { assertBatchReady, batchedMonths, buildJournalBatch, openEntriesPerMonth, partialYearsOf, type JournalBatchPlan } from "./batch";

const TX_OPTIONS = { timeout: 120_000, maxWait: 20_000 } as const;

class Rollback extends Error {
  constructor(public readonly plan: JournalBatchPlan) {
    super("rollback");
  }
}

/** Vorschau: baut den Stapel vollständig und rollt alles zurück. */
export async function planJournalBatch(orgId: string, raw: unknown, now: Date = new Date()): Promise<JournalBatchPlan> {
  const req = journalBatchRequestSchema.parse(raw);
  try {
    await dbInternal.$transaction(async (tx) => {
      await lockOrganization(tx, orgId);
      await assertEnabledWithinTx(tx, orgId);
      throw new Rollback((await buildJournalBatch(tx, orgId, req, now)).plan);
    }, TX_OPTIONS);
  } catch (e) {
    if (e instanceof Rollback) return e.plan;
    throw e;
  }
  throw new Error("unreachable");
}

/** Übergibt den Monat samt Nachträgen. Fehler: CHECKS_FAILED (422, alle Prüfungen in `details`), NOTHING_TO_EXPORT (409). */
export async function runJournalBatch(orgId: string, raw: unknown, actor: string, now: Date = new Date()): Promise<DatevExportView> {
  const req = journalBatchRequestSchema.parse(raw);
  if (req.dryRun === true) throw new DatevExportError("INVALID_PERIOD", "Eine Vorschau (dryRun) erzeugt keinen Export; dafür die Vorschau-Funktion verwenden.");
  let written: string | null = null;
  try {
    const id = await withChangeLogRetry(() =>
      dbInternal.$transaction(async (tx) => {
        await lockOrganization(tx, orgId);
        await assertEnabledWithinTx(tx, orgId);
        if (written) {
          await removeArchiveFile(written);
          written = null;
        }
        const { plan, entryIds, zip, stored, settingsJson } = await buildJournalBatch(tx, orgId, req, now, actor);
        assertBatchReady(plan);
        if (zip === null) throw new DatevExportError("NOTHING_TO_EXPORT", "Keine Buchungen im Stapel.");
        const exportId = randomUUID();
        const archivePath = `datev/${orgId}/${exportId}.zip`;
        const sha256 = sha256Hex(zip);
        await writeArchiveFile(archivePath, zip);
        written = archivePath;
        const months = Object.keys(stored.monthHashes).sort();
        const mode = plan.supplementCount === plan.entryCount ? "SUPPLEMENT" : "PERIOD";
        await tx.datevExport.create({
          data: {
            id: exportId, orgId, source: "JOURNAL", mode, fromMonth: months[0], toMonth: months[months.length - 1], lineCount: plan.lineCount, itemCount: plan.entryCount,
            manualCount: 0, debtorCount: plan.personCount, sha256, archivePath, filesJson: JSON.stringify(stored), settingsJson, createdBy: actor, createdAt: now,
          },
          select: { id: true },
        });
        for (const part of chunkIds(entryIds)) await recordJournalExportItemsWithinTx(tx, orgId, "JOURNAL", part.map((journalEntryId) => ({ journalEntryId, datevExportId: exportId })));
        for (const m of months) await markHandedOverWithinTx(tx, orgId, Number(m.slice(0, 4)), Number(m.slice(5)), actor, now);
        await appendChangeLog(tx, {
          orgId, entity: "DATEV_EXPORT", entityId: exportId, action: "EXPORT", actor, at: now,
          diff: { source: "JOURNAL", mode, months, entries: plan.entryCount, supplements: plan.supplementCount, lines: plan.lineCount, sha256 },
        });
        await logActivity(tx, { orgId, entityType: "DATEV", entityId: exportId, type: "DATEV_EXPORT_CREATED", actor, at: now, data: { source: "JOURNAL", mode, month: plan.month, entries: plan.entryCount, lines: plan.lineCount } });
        return exportId;
      }, TX_OPTIONS),
    );
    written = null;
    return await getDatevExport(orgId, id);
  } catch (e) {
    if (written) await removeArchiveFile(written).catch(() => undefined);
    throw e;
  }
}

export interface BatchMonthStatus {
  month: string;
  /**
   * RUNNING läuft noch, NOT_CLOSED offen, READY geschlossen und nicht übergeben, HANDED_OVER übergeben, SUPPLEMENT übergeben
   * mit neuen Buchungen, PARTIAL Geschäftsjahr unvollständig, EMPTY ohne unübergebene Buchungen.
   */
  state: "RUNNING" | "NOT_CLOSED" | "READY" | "HANDED_OVER" | "SUPPLEMENT" | "PARTIAL" | "EMPTY";
  /** Buchungen, die noch in keinem Export stehen. */
  openEntries: number;
  handedOverAt: Date | null;
  /** Erster Stapel aus dem Journal mit diesem Monat; null bei Übergabe von Hand. */
  exportId: string | null;
}

/** Früher mit einem Stapel übergebene Monate, die wieder unübergebene Buchungen haben (Nachträge), aufsteigend. */
export async function pendingSupplements(orgId: string): Promise<{ month: string; count: number }[]> {
  return dbInternal.$transaction(async (tx) => {
    const batched = await batchedMonths(tx, orgId);
    if (batched.size === 0) return [];
    const open = await openEntriesPerMonth(tx, orgId, await partialYearsOf(tx, orgId));
    return [...open].filter(([m]) => batched.has(m)).map(([month, count]) => ({ month, count })).sort((a, b) => (a.month < b.month ? -1 : 1));
  }, TX_OPTIONS);
}

/** Übergabestand der zwölf Monate eines Jahres. */
export async function journalBatchStatus(orgId: string, year: number, now: Date = new Date()): Promise<BatchMonthStatus[]> {
  return dbInternal.$transaction(async (tx) => {
    const partial = await partialYearsOf(tx, orgId);
    const open = await openEntriesPerMonth(tx, orgId, partial);
    const batched = await batchedMonths(tx, orgId);
    const periods = new Map((await tx.accountingPeriod.findMany({ where: { orgId, year }, select: { month: true, status: true, handedOverAt: true } })).map((p) => [p.month, p]));
    const running = berlinMonthKey(now);
    return Array.from({ length: 12 }, (_, i): BatchMonthStatus => {
      const month = `${year}-${String(i + 1).padStart(2, "0")}`;
      const p = periods.get(i + 1);
      const openEntries = open.get(month) ?? 0;
      const handedOverAt = p?.handedOverAt ?? null;
      const state = ((): BatchMonthStatus["state"] => {
        if (partial.includes(year)) return "PARTIAL";
        if (month >= running) return "RUNNING";
        if (handedOverAt !== null) return openEntries > 0 && batched.has(month) ? "SUPPLEMENT" : "HANDED_OVER";
        if (p?.status !== "CLOSED") return "NOT_CLOSED";
        return openEntries > 0 ? "READY" : "EMPTY";
      })();
      return { month, state, openEntries, handedOverAt, exportId: batched.get(month)?.exportId ?? null };
    });
  }, TX_OPTIONS);
}
