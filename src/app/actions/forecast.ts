"use server";

import { revalidatePath } from "next/cache";
import { requireActionOrg, requireSessionActor } from "@/lib/auth/require-session";
import { toCents } from "@/lib/editor/parse";
import { setManualBalance } from "@/domain/forecast/balance";
import type { ActionResult } from "./result";
import { actionError } from "./action-error";

/** Heutiger Kontostand von Hand, nur fuer die Geldvorschau; ein Minus davor steht fuer ein ueberzogenes Konto. */
export async function setManualBalanceAction(_prev: ActionResult, fd: FormData): Promise<ActionResult> {
  try {
    const org = await requireActionOrg();
    const actor = await requireSessionActor();
    const raw = String(fd.get("balance") ?? "").trim().replace(/^[−–]/, "-");
    const abs = toCents(raw.replace(/^-\s*/, ""));
    if (abs === null || abs < 0) return { ok: false, error: "Bitte einen Betrag eingeben, zum Beispiel 2.500,00 oder -300,00." };
    await setManualBalance(org.id, raw.startsWith("-") ? -abs : abs, actor);
    revalidatePath("/buchhaltung/geldvorschau");
    return { ok: true };
  } catch (e) {
    return actionError(e, "setManualBalanceAction", "Speichern fehlgeschlagen.");
  }
}
