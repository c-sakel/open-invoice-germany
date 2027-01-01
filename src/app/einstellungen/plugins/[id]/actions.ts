"use server";

/** Server-Actions der Plugins: Same-Origin, Organisation und Benutzer aus der Sitzung, Zod in der Domain. */
import { headers } from "next/headers";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireActionOrg, requireSessionActor } from "@/lib/auth/require-session";
import { isSameOriginHeaders } from "@/lib/http/same-origin";
import { pluginIdSchema } from "@/schemas/plugin";
import {
  connectPluginCore,
  createPushKeyCore,
  disconnectPluginCore,
  fetchPluginNowCore,
  registerPluginCore,
  savePluginCore,
  setPluginEnabledCore,
  testPluginCore,
  type PluginClientView,
  type PluginUiResult,
} from "@/components/plugins/plugin-actions-core";

async function run<T>(id: unknown, fn: (orgId: string, actor: string, id: string) => Promise<PluginUiResult<T>>): Promise<PluginUiResult<T>> {
  const h = await headers();
  if (!isSameOriginHeaders(h, h.get("host") ?? "")) return { ok: false, error: "Anfrage nicht zulässig." };
  const org = await requireActionOrg("owner");
  const actor = await requireSessionActor("owner");
  const parsed = pluginIdSchema.safeParse(id);
  if (!parsed.success) return { ok: false, error: "Ungültige Eingabe." };
  const r = await fn(org.id, actor, parsed.data);
  revalidatePath("/einstellungen/plugins");
  revalidatePath(`/einstellungen/plugins/${parsed.data}`);
  return r;
}

export async function savePluginAction(id: unknown, input: unknown): Promise<PluginUiResult<PluginClientView>> {
  return run(id, (orgId, actor, pluginId) => savePluginCore(orgId, actor, pluginId, input));
}

export async function setPluginEnabledAction(id: unknown, enabled: unknown): Promise<PluginUiResult<PluginClientView>> {
  return run(id, async (orgId, actor, pluginId) => {
    const parsed = z.boolean().safeParse(enabled);
    return parsed.success ? setPluginEnabledCore(orgId, actor, pluginId, parsed.data) : { ok: false, error: "Ungültige Eingabe." };
  });
}

export async function disconnectPluginAction(id: unknown): Promise<PluginUiResult<PluginClientView>> {
  return run(id, disconnectPluginCore);
}

export async function registerPluginAction(id: unknown): Promise<PluginUiResult<null>> {
  return run(id, (orgId, actor, pluginId) => registerPluginCore(orgId, actor, pluginId));
}

export async function testPluginAction(id: unknown): Promise<PluginUiResult<null>> {
  return run(id, (orgId, actor, pluginId) => testPluginCore(orgId, actor, pluginId));
}

export async function createPushKeyAction(id: unknown): Promise<PluginUiResult<string>> {
  return run(id, createPushKeyCore);
}

export async function connectPluginAction(id: unknown): Promise<PluginUiResult<{ url: string }>> {
  return run(id, (orgId, _actor, pluginId) => connectPluginCore(orgId, pluginId));
}

export async function fetchPluginNowAction(id: unknown): Promise<PluginUiResult<string>> {
  const r = await run(id, (orgId, _actor, pluginId) => fetchPluginNowCore(orgId, pluginId));
  revalidatePath("/eingang");
  return r;
}
