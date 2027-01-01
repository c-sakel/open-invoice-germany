/**
 * Annahme von Belegen aus einer mitgelieferten Browser-Erweiterung. Der Schluessel gehoert zu genau einem Plugin einer
 * Firma und erlaubt nur das Einliefern: Lesen, Aendern oder Buchen ist damit nicht moeglich. Gespeichert wird nur seine
 * Pruefsumme; angezeigt wird er einmal beim Erzeugen.
 */
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { dbInternal } from "@/lib/db";
import { logActivity } from "@/domain/activity/log";
import { decodeIncomingBase64 } from "@/domain/incoming/base64";
import { IncomingFormatError } from "@/domain/incoming/errors";
import { MAX_INCOMING_BYTES } from "@/domain/incoming/limits";
import { findPlugin } from "@/lib/plugin/registry";
import { PluginError, type ReceiptPushPlugin } from "@/lib/plugin/types";
import { acceptDocument } from "./run";
import { requirePush } from "./store";
import { recordedChange } from "@/domain/audit/record";

const HASH_PREFIX = "sha256:";
const KEY = /^oigb_([a-z0-9]{10,40})_([A-Za-z0-9_-]{43})$/;

const digest = (secret: string) => `${HASH_PREFIX}${createHash("sha256").update(secret).digest("hex")}`;

/** Erzeugt einen neuen Schluessel und schaltet die Annahme ein; ein frueherer Schluessel gilt sofort nicht mehr. */
export async function createPushKey(orgId: string, pluginId: string, actor: string, now: Date = new Date()): Promise<string> {
  requirePush(pluginId);
  const secret = randomBytes(32).toString("base64url");
  const data = { tokenEnc: digest(secret), connectedAt: now, enabled: true };
  const row = await recordedChange({ orgId, actor, at: now }, { table: "PLUGIN", where: { orgId, pluginId } }, (tx) =>
    tx.pluginConnection.upsert({ where: { orgId_pluginId: { orgId, pluginId } }, create: { orgId, pluginId, ...data }, update: data, select: { id: true } }),
  );
  await logActivity(dbInternal, { orgId, entityType: "PLUGIN", entityId: row.id, type: "UPDATED", actor, at: now, data: { pluginId, changed: ["key"] } });
  return `oigb_${row.id}_${secret}`;
}

export interface PushAccess {
  orgId: string;
  connectionId: string;
  plugin: ReceiptPushPlugin;
}

/** Prueft den Schluessel aus `Authorization: Bearer …`; `null` bei jedem Fehler, ohne Grund. */
export async function authorizePush(pluginId: string, authorization: string | null): Promise<PushAccess | null> {
  const plugin = findPlugin(pluginId);
  const m = KEY.exec(authorization?.replace(/^Bearer /, "") ?? "");
  if (plugin?.kind !== "PUSH" || !m) return null;
  const [, id = "", secret = ""] = m;
  const row = await dbInternal.pluginConnection.findUnique({ where: { id }, select: { id: true, orgId: true, pluginId: true, enabled: true, tokenEnc: true } });
  const expected = Buffer.from(row?.tokenEnc ?? "");
  const given = Buffer.from(digest(secret));
  if (!row || row.pluginId !== pluginId || expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
  if (!row.enabled) throw new PluginError("DISABLED");
  return { orgId: row.orgId, connectionId: row.id, plugin };
}

export const pushedDocumentSchema = z
  .object({
    externalId: z.string().max(200),
    label: z.string().trim().min(1).max(200),
    documentDate: z.iso.date().nullable(),
    kind: z.enum(["INVOICE", "CREDIT_NOTE"]),
    contentBase64: z.string().min(1),
  })
  .strict();

export async function receivePushed(access: PushAccess, raw: unknown, now: Date = new Date()): Promise<"RECEIVED" | "DUPLICATE"> {
  const { orgId, plugin, connectionId } = access;
  const input = pushedDocumentSchema.extend({ externalId: z.string().regex(plugin.externalId) }).parse(raw);
  const known = await dbInternal.pluginDocument.findUnique({ where: { orgId_pluginId_externalId: { orgId, pluginId: plugin.id, externalId: input.externalId } }, select: { status: true } });
  if (known !== null && known.status !== "FAILED") return "DUPLICATE";
  let bytes: Uint8Array;
  try {
    bytes = decodeIncomingBase64(input.contentBase64, MAX_INCOMING_BYTES);
  } catch (e) {
    if (e instanceof IncomingFormatError) throw new PluginError("TOO_LARGE");
    throw e;
  }
  // Eine Fehlerseite des Anbieters darf nie als Beleg landen.
  if (Buffer.from(bytes.subarray(0, 5)).toString("latin1") !== "%PDF-") throw new PluginError("NOT_A_PDF");
  const outcome = await acceptDocument(
    orgId,
    plugin.id,
    { externalId: input.externalId, label: input.label, documentDate: input.documentDate === null ? null : new Date(`${input.documentDate}T00:00:00.000Z`), fileName: `${input.externalId.replace(/[^A-Za-z0-9-]/g, "_")}.pdf`, kind: input.kind },
    bytes,
  );
  if (outcome === "FAILED") throw new PluginError("FILE_REJECTED");
  await dbInternal.pluginConnection.updateMany({ where: { id: connectionId }, data: { lastRunAt: now, lastRunOk: true, lastRunError: null } });
  return outcome;
}
