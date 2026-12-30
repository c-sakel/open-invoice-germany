/**
 * Weitergabe vorhandener Belege an ein Ziel (z. B. DATEV Upload Mail) ueber die Mail-Einstellungen der Firma. Laeuft
 * immer unter der Scheduler-Sperre `plugins`. Jeder Beleg geht hoechstens einmal hinaus: Vor dem Versand steht eine Zeile
 * SENDING; ein abgebrochener oder unklarer Versand wird UNCLEAR und nie automatisch wiederholt. Die Empfaengeradresse
 * ist geheim und erscheint weder im Versandprotokoll noch in Fehlertexten.
 */
import { dbInternal } from "@/lib/db";
import { berlinDateKey, berlinMidnight } from "@/lib/berlin-time";
import { withChangeLogRetry } from "@/lib/chain-retry";
import { appendChangeLog } from "@/domain/audit";
import { loadMailSettings } from "@/domain/email/settings";
import { getIncomingFile } from "@/domain/incoming/files";
import { createSmtpProvider } from "@/lib/mail/smtp";
import { MailSendError, type MailProvider } from "@/lib/mail/provider";
import { pluginNetworkBlocked } from "@/lib/plugin/transport";
import { PluginError, type PluginErrorCode, type ReceiptTargetPlugin } from "@/lib/plugin/types";
import { notifyPlugin, type PluginRunResult } from "./run";
import { findConnection, requireConfig } from "./store";
import { MAX_DOCUMENT_ATTEMPTS, MAX_DOCUMENTS_PER_RUN } from "./limits";

/** Nach so vielen Ablehnungen in Folge endet der Lauf: dann ist der Mailserver gestoert, nicht der einzelne Beleg. */
const MAX_FAILURES_IN_A_ROW = 2;

function dayStart(day: Date): Date {
  return berlinMidnight(day.getUTCFullYear(), day.getUTCMonth() + 1, day.getUTCDate());
}

function attachmentName(original: string): string {
  const base = original.replace(/\.[A-Za-z0-9]{1,5}$/, "").replace(/[^A-Za-z0-9ÄÖÜäöüß._ -]/g, "_").slice(0, 100).trim();
  return `${base || "beleg"}.pdf`;
}

export async function forwardForOrg(orgId: string, plugin: ReceiptTargetPlugin, now: Date, mail?: MailProvider, retryFailed = false): Promise<PluginRunResult> {
  const result: PluginRunResult = { received: 0, duplicates: 0, failed: 0, more: false, error: null };
  const row = await findConnection(orgId, plugin.id);
  if (!row || !row.enabled) return { ...result, error: "DISABLED" };
  const mark = (externalId: string, status: string, reason: PluginErrorCode | null) =>
    dbInternal.pluginDocument.update({ where: { orgId_pluginId_externalId: { orgId, pluginId: plugin.id, externalId } }, data: { status, reason }, select: { id: true } });
  let unclear = 0;
  try {
    // Ein frueherer Lauf ist mitten im Versand abgebrochen: ob die Mail ankam, ist nicht feststellbar.
    unclear += (await dbInternal.pluginDocument.updateMany({ where: { orgId, pluginId: plugin.id, status: "SENDING" }, data: { status: "UNCLEAR", reason: "MAIL_UNCLEAR" } })).count;
    const config = requireConfig(plugin, row);
    const settings = await loadMailSettings(orgId);
    if (!settings) throw new PluginError("MAIL_NOT_CONFIGURED");
    if (!mail && pluginNetworkBlocked()) throw new PluginError("NETWORK_BLOCKED");
    const provider = mail ?? createSmtpProvider(settings);
    const channel = plugin.channel(config);
    const done = { pluginId: plugin.id, OR: [{ status: { not: "FAILED" } }, ...(retryFailed ? [] : [{ attempts: { gte: MAX_DOCUMENT_ATTEMPTS } }])] };
    const invoices = await dbInternal.incomingInvoice.findMany({
      where: {
        orgId,
        receivedAt: { gte: dayStart(row.fetchSince ?? now) },
        status: { in: [...plugin.statuses(config)] },
        ...(channel === null ? {} : { channel }),
        pluginDocuments: { none: done },
      },
      orderBy: [{ receivedAt: "asc" }, { id: "asc" }],
      take: MAX_DOCUMENTS_PER_RUN + 1,
      select: { id: true, originalFileName: true, originalMime: true, originalSha256: true, supplierName: true, number: true, issueDate: true },
    });
    result.more = invoices.length > MAX_DOCUMENTS_PER_RUN;
    let inARow = 0;
    for (const inv of invoices.slice(0, MAX_DOCUMENTS_PER_RUN)) {
      const label = [inv.supplierName, inv.number].filter(Boolean).join(" ").slice(0, 200) || inv.originalFileName;
      await dbInternal.pluginDocument.upsert({
        where: { orgId_pluginId_externalId: { orgId, pluginId: plugin.id, externalId: inv.id } },
        create: { orgId, pluginId: plugin.id, externalId: inv.id, incomingInvoiceId: inv.id, label, documentDate: inv.issueDate, status: "SENDING" },
        update: { status: "SENDING", reason: null, label, documentDate: inv.issueDate, attempts: { increment: 1 } },
        select: { id: true },
      });
      let content: Uint8Array | null;
      try {
        const file = await getIncomingFile(orgId, inv.id, "original");
        content = plugin.convert({ bytes: file.bytes, mime: file.mime });
      } catch (e) {
        console.error("Belegweitergabe: Datei nicht lesbar", e instanceof Error ? e.name : "unbekannt");
        await mark(inv.id, "FAILED", "FILE_UNREADABLE");
        result.failed += 1;
        continue;
      }
      if (content === null) {
        await mark(inv.id, "SKIPPED", "FORMAT_NOT_ACCEPTED");
        result.failed += 1;
        continue;
      }
      try {
        await provider.send({
          from: { name: settings.fromName, address: settings.fromEmail },
          to: [plugin.recipient(config)],
          cc: [],
          bcc: [],
          subject: `Beleg ${attachmentName(inv.originalFileName)}`,
          text: "Beleg im Anhang.",
          attachments: [{ filename: attachmentName(inv.originalFileName), content: Buffer.from(content), contentType: "application/pdf" }],
        });
      } catch (e) {
        const refused = e instanceof MailSendError && e.outcome === "NOT_SENT";
        await mark(inv.id, refused ? "FAILED" : "UNCLEAR", refused ? "MAIL_NOT_SENT" : "MAIL_UNCLEAR");
        if (refused) result.failed += 1;
        else unclear += 1;
        inARow += 1;
        if (inARow >= MAX_FAILURES_IN_A_ROW) throw new PluginError("MAIL_NOT_SENT");
        continue;
      }
      inARow = 0;
      result.received += 1;
      await withChangeLogRetry(() =>
        dbInternal.$transaction(async (tx) => {
          await tx.pluginDocument.update({ where: { orgId_pluginId_externalId: { orgId, pluginId: plugin.id, externalId: inv.id } }, data: { status: "SENT", reason: null }, select: { id: true } });
          await appendChangeLog(tx, { orgId, entity: "INCOMING_INVOICE", entityId: inv.id, action: "FORWARD", actor: `plugin:${plugin.id}`, at: new Date(), diff: { pluginId: plugin.id, sha256: inv.originalSha256 } });
        }),
      );
    }
  } catch (e) {
    if (!(e instanceof PluginError)) throw e;
    result.error = e.code;
  }
  result.failed += unclear;
  await dbInternal.pluginConnection.updateMany({
    where: { id: row.id, configJson: row.configJson, fetchSince: row.fetchSince },
    data: { lastRunAt: now, lastRunOk: result.error === null, lastRunError: result.error, lastRunFetched: result.received, ...(result.error === null && !result.more ? { syncedUntil: now } : {}) },
  });
  if (result.error !== null || result.failed > 0) {
    const title = result.error === null ? "Nicht alle Belege wurden weitergeleitet." : "Die Weiterleitung ist gestört.";
    await notifyPlugin(orgId, plugin, "PLUGIN_ERROR", `${plugin.name}: ${title}`, `/einstellungen/plugins/${plugin.id}`, `${result.error ?? "DOCUMENTS"}:${berlinDateKey(now)}`, now);
  }
  return result;
}
