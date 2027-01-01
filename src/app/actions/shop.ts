"use server";

/** Server-Aktionen der Onlineshops. Zugangsdaten gehen nur hinein, nie zurueck in die Oberflaeche. */
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireActionOrg, requireSessionActor } from "@/lib/auth/require-session";
import { RateLimitError, rateLimit } from "@/lib/rate-limit";
import { ShopError } from "@/lib/shop/types";
import { creditRefund, dismissOrder, dismissRefund, draftOrder, retryAll, retryOrder } from "@/domain/shop/manage";
import { runShopNow, type ShopRunResult } from "@/domain/shop/run";
import { connectShop, removeShop, saveShopSettings, setShopPaused } from "@/domain/shop/store";
import { shopErrorText } from "@/domain/shop/texts";
import { shopRunText } from "@/components/shop/shop-ui";
import { actionError } from "./action-error";
import type { ActionResult } from "./result";

const idSchema = z.string().min(1).max(64);
const LOCKED = "Gerade läuft ein Abruf. Versuch es gleich noch einmal.";

async function act<T extends ActionResult>(what: string, level: "owner" | "work", fn: (orgId: string, actor: string) => Promise<T>): Promise<T | { ok: false; error: string }> {
  const org = await requireActionOrg(level);
  const actor = await requireSessionActor(level);
  try {
    const r = await fn(org.id, actor);
    revalidatePath("/", "layout");
    return r;
  } catch (e) {
    if (e instanceof ShopError) return { ok: false, error: shopErrorText(e.code) };
    if (e instanceof RateLimitError) return { ok: false, error: "Zu viele Versuche. Warte kurz und versuche es noch einmal." };
    return actionError(e, what, "Das hat nicht geklappt. Bitte noch einmal versuchen.");
  }
}

export interface ShopConnectResult extends ActionResult {
  id?: string;
}

/** Verbinden heisst testen: Erst wenn der Shop antwortet, wird etwas gespeichert. `id` erneuert die Schluessel eines vorhandenen Shops. */
export async function connectShopAction(input: unknown, id?: string): Promise<ShopConnectResult> {
  return act<ShopConnectResult>("connectShopAction", "owner", async (orgId, actor) => {
    rateLimit(`shop-connect:${orgId}`, { limit: 20, windowMs: 10 * 60_000 });
    const r = await connectShop(orgId, input, actor, id === undefined ? {} : { id: idSchema.parse(id) });
    return { ok: true, id: r.id, message: "Verbunden. Der Shop hat geantwortet." };
  });
}

export async function saveShopAction(id: string, input: unknown, activate: boolean): Promise<ActionResult> {
  return act("saveShopAction", "owner", async (orgId, actor) => {
    const shopId = idSchema.parse(id);
    await saveShopSettings(orgId, shopId, input, { activate: z.boolean().parse(activate), actor });
    if (!activate) return { ok: true, message: "Gespeichert. Das gilt für alle Bestellungen, die noch kommen." };
    // Gleich das Ergebnis zeigen, statt auf den Zeitplaner zu warten.
    const r = await runShopNow(orgId, shopId, actor);
    return { ok: true, message: r.locked ? "Eingeschaltet. Der erste Abruf läuft in wenigen Minuten." : `Eingeschaltet. ${shopRunText(r.result)}` };
  });
}

export async function pauseShopAction(id: string, paused: boolean): Promise<ActionResult> {
  return act("pauseShopAction", "owner", async (orgId, actor) => {
    await setShopPaused(orgId, idSchema.parse(id), z.boolean().parse(paused), actor);
    return { ok: true, message: paused ? "Pausiert. Es werden keine Bestellungen mehr geholt." : "Der Abruf läuft wieder." };
  });
}

export async function removeShopAction(id: string): Promise<ActionResult> {
  return act("removeShopAction", "owner", async (orgId, actor) => {
    await removeShop(orgId, idSchema.parse(id), actor);
    return { ok: true };
  });
}

const runAnswer = (r: ShopRunResult): ActionResult => (r.error !== null ? { ok: false, error: shopErrorText(r.error) } : { ok: true, message: shopRunText(r) });

export async function fetchShopAction(id: string): Promise<ActionResult> {
  return act("fetchShopAction", "work", async (orgId, actor) => {
    rateLimit(`shop-fetch:${orgId}`, { limit: 10, windowMs: 60_000 });
    const r = await runShopNow(orgId, idSchema.parse(id), actor);
    return r.locked ? { ok: false, error: LOCKED } : runAnswer(r.result);
  });
}

export async function retryShopAction(id: string): Promise<ActionResult> {
  return act("retryShopAction", "work", async (orgId, actor) => {
    await retryAll(orgId, idSchema.parse(id), actor);
    return { ok: true, message: "Alles noch einmal versucht. Was jetzt noch hier steht, braucht dich." };
  });
}

export async function retryShopOrderAction(id: string): Promise<ActionResult> {
  return act("retryShopOrderAction", "work", async (orgId, actor) => {
    await retryOrder(orgId, idSchema.parse(id), actor);
    return { ok: true };
  });
}

export async function draftShopOrderAction(id: string): Promise<ActionResult & { href?: string }> {
  return act<ActionResult & { href?: string }>("draftShopOrderAction", "work", async (orgId, actor) => {
    const r = await draftOrder(orgId, idSchema.parse(id), actor);
    return { ok: true, href: r.invoiceId !== undefined ? `/rechnungen/${r.invoiceId}` : `/einnahmen/${r.incomeId}` };
  });
}

export async function dismissShopOrderAction(id: string): Promise<ActionResult> {
  return act("dismissShopOrderAction", "work", async (orgId, actor) => {
    await dismissOrder(orgId, idSchema.parse(id), new Date(), actor);
    return { ok: true };
  });
}

export async function dismissShopRefundAction(id: string): Promise<ActionResult> {
  return act("dismissShopRefundAction", "work", async (orgId, actor) => {
    await dismissRefund(orgId, idSchema.parse(id), new Date(), actor);
    return { ok: true };
  });
}

export async function creditShopRefundAction(id: string): Promise<ActionResult> {
  return act("creditShopRefundAction", "work", async (orgId, actor) => {
    await creditRefund(orgId, idSchema.parse(id), actor);
    return { ok: true };
  });
}
