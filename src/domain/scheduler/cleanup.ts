/**
 * Retention-Job "cleanup" (Fix-Welle Phase 10, Should-fix 7) — loescht Zeilen, die sonst
 * unbegrenzt wachsen:
 *
 * - `WebhookDelivery` im Endzustand (DELIVERED/DEAD), aelter als 90 Tage (`createdAt`) —
 *   ein Datensatz je Ereignis x Endpunkt, jeweils mit vollem Serializer-Schnappschuss in
 *   `dataJson` (final-review-findings.md #7).
 * - `ApiIdempotency`, aelter als 24h — das Ablaufverhalten in src/api/idempotency.ts ist
 *   rein lazy (eine Zeile wird nur geloescht, wenn GENAU IHR Schluessel erneut verwendet
 *   wird); ohne diesen Job bleibt jede einmal benutzte Idempotency-Key-Zeile fuer immer
 *   stehen, sobald sie nicht zufaellig wiederverwendet wird.
 * - `ApiRequestLog`, je Organisation nach `ApiSettings.retentionDays` (Default 7) **und**
 *   `maxRows` (Default 2000, die neuesten bleiben) — Phase 12d.
 *
 * - Abgelaufene Codes und Token des KI-Zugangs, lange beendete Verbindungen (src/domain/mcp/connections.ts).
 *
 * - 17b: haengengebliebene QUEUED-EmailLogs (> 15 min) werden vorab auf FAILED abgeglichen.
 *
 * - Dateien der Pruefpakete nach ihrer Frist (die Zeile bleibt als Nachweis) und abgebrochene Paketlaeufe.
 *
 * - Arbeitsverzeichnisse unter dem Temp-Verzeichnis, die ein abgebrochener Prozess hinterlassen hat (> 24 h);
 *   im Regelfall raeumt jeder Vorgang sein Verzeichnis selbst weg.
 *
 * Laeuft als LETZTER Job (JOB_ORDER, src/domain/scheduler/runner.ts, nach "webhooks") —
 * raeumt damit nie eine Zeile weg, die derselbe Lauf gerade erst als faellig behandelt hat.
 */
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { dbInternal } from "@/lib/db";
import { purgeApiRequestLogs } from "@/domain/api-log/purge";
import { purgeMcp } from "@/domain/mcp/connections";
import { cleanupAuditPackages } from "@/domain/audit/packages";
import { reconcileStaleQueuedEmails } from "@/domain/email/email-log";
import { JOB_ORDER } from "@/domain/scheduler/runner";

export const WEBHOOK_DELIVERY_RETENTION_MS = 90 * 24 * 60 * 60 * 1000;
export const API_IDEMPOTENCY_RETENTION_MS = 24 * 60 * 60 * 1000;
/** Abrufprotokoll des Kundenportals: 24 Monate (730 Tage). */
export const PORTAL_EVENT_RETENTION_MS = 730 * 24 * 60 * 60 * 1000;

/** SchedulerRun: erfolgreiche Laeufe 90 Tage, fehlgeschlagene 365 Tage; der juengste OK-Lauf je Job bleibt immer. */
export const SCHEDULER_RUN_OK_RETENTION_MS = 90 * 24 * 60 * 60 * 1000;
export const SCHEDULER_RUN_FAILED_RETENTION_MS = 365 * 24 * 60 * 60 * 1000;

/** Praefixe der eigenen `mkdtemp`-Verzeichnisse (domain/audit/export, domain/incoming/engine und handover). */
const TEMP_DIR_PREFIXES = ["oig-audit-csv-", "oig-audit-export-", "oig-validate-", "oig-incoming-handover-"];
export const TEMP_DIR_RETENTION_MS = 24 * 60 * 60 * 1000;

/** Loescht verwaiste Arbeitsverzeichnisse. Das Alter zaehlt nach der echten Uhr (Dateizeit), nicht nach `now` des Laufs. */
export async function removeStaleTempDirs(root: string = os.tmpdir(), nowMs: number = Date.now()): Promise<number> {
  let removed = 0;
  for (const name of await fs.readdir(root).catch(() => [] as string[])) {
    if (!TEMP_DIR_PREFIXES.some((p) => name.startsWith(p))) continue;
    const abs = path.join(root, name);
    try {
      const st = await fs.lstat(abs);
      if (!st.isDirectory() || nowMs - st.mtimeMs < TEMP_DIR_RETENTION_MS) continue;
      await fs.rm(abs, { recursive: true, force: true });
      removed++;
    } catch (e) {
      console.error("cleanup: Temp-Verzeichnis nicht entfernt:", e instanceof Error ? (e as NodeJS.ErrnoException).code : "unbekannt");
    }
  }
  return removed;
}

export interface CleanupResult {
  tempDirsDeleted: number;
  schedulerRunsDeleted: number;
  emailsReconciled: number;
  webhookDeliveriesDeleted: number;
  apiIdempotencyDeleted: number;
  apiRequestLogsDeleted: number;
  mcpRowsDeleted: number;
  portalEventsDeleted: number;
  /** Abgelaufene Portal-Links, deren verschluesseltes Token geleert wurde. */
  portalTokensCleared: number;
  /** Pruefpakete, deren Datei nach der Frist entfernt wurde. */
  auditPackagesRemoved: number;
}

export async function runCleanupJob(now: Date = new Date()): Promise<CleanupResult> {
  // Zuerst: haengengebliebene QUEUED-Mails auf FAILED (17b), vor dem Loeschen alter Zeilen.
  const emailsReconciled = await reconcileStaleQueuedEmails(now);
  const webhookThreshold = new Date(now.getTime() - WEBHOOK_DELIVERY_RETENTION_MS);
  const idempotencyThreshold = new Date(now.getTime() - API_IDEMPOTENCY_RETENTION_MS);

  const webhookDeliveries = await dbInternal.webhookDelivery.deleteMany({
    where: { status: { in: ["DELIVERED", "DEAD"] }, createdAt: { lt: webhookThreshold } },
  });
  const apiIdempotency = await dbInternal.apiIdempotency.deleteMany({
    where: { createdAt: { lt: idempotencyThreshold } },
  });
  const apiRequestLogsDeleted = await purgeApiRequestLogs(now);
  const mcpRowsDeleted = await purgeMcp(now);

  // Alte Laeufe: Status RUNNING wird nie geloescht; der juengste OK-Lauf je Job bleibt als Lebenszeichen.
  const keepIds: string[] = [];
  for (const job of JOB_ORDER) {
    const latestOk = await dbInternal.schedulerRun.findFirst({ where: { job, status: "OK" }, orderBy: { startedAt: "desc" }, select: { id: true } });
    if (latestOk) keepIds.push(latestOk.id);
  }
  const schedulerRuns = await dbInternal.schedulerRun.deleteMany({
    where: {
      id: { notIn: keepIds },
      OR: [
        { status: "OK", startedAt: { lt: new Date(now.getTime() - SCHEDULER_RUN_OK_RETENTION_MS) } },
        { status: "FAILED", startedAt: { lt: new Date(now.getTime() - SCHEDULER_RUN_FAILED_RETENTION_MS) } },
      ],
    },
  });

  // Das Abrufprotokoll ist append-only (Guard); nur diese Aufbewahrungsloeschung nutzt dbInternal.
  const portalEvents = await dbInternal.customerPortalEvent.deleteMany({
    where: { at: { lt: new Date(now.getTime() - PORTAL_EVENT_RETENTION_MS) } },
  });

  // Abgelaufene Links: das wiederabrufbare Token wird nicht laenger gebraucht (nur Update, kein Loeschen).
  const portalTokens = await dbInternal.customerPortalLink.updateMany({
    where: { expiresAt: { lt: now }, tokenEnc: { not: "" } },
    data: { tokenEnc: "" },
  });

  const auditPackagesRemoved = await cleanupAuditPackages(now);
  const tempDirsDeleted = await removeStaleTempDirs();

  return {
    tempDirsDeleted,
    schedulerRunsDeleted: schedulerRuns.count,
    emailsReconciled,
    webhookDeliveriesDeleted: webhookDeliveries.count,
    apiIdempotencyDeleted: apiIdempotency.count,
    apiRequestLogsDeleted,
    mcpRowsDeleted,
    portalEventsDeleted: portalEvents.count,
    portalTokensCleared: portalTokens.count,
    auditPackagesRemoved,
  };
}
