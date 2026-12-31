"use server";

/** Belege ohne Betrag neu auslesen: startet den Lauf im Hintergrund und wartet nicht auf ihn. Nichts Erfasstes wird geaendert. */
import { headers } from "next/headers";
import { revalidatePath } from "next/cache";
import { requireActionOrg, requireSessionActor } from "@/lib/auth/require-session";
import { isSameOriginHeaders } from "@/lib/http/same-origin";
import { describeError } from "@/lib/safe-error";
import { startReread } from "@/domain/incoming/extract/reread";

export async function rereadIncomingAction(): Promise<{ ok: true } | { ok: false; error: string }> {
  const h = await headers();
  if (!isSameOriginHeaders(h, h.get("host") ?? "")) return { ok: false, error: "Anfrage nicht zulässig." };
  const org = await requireActionOrg();
  const actor = await requireSessionActor();
  try {
    await startReread(org.id, actor);
    revalidatePath("/eingang");
    return { ok: true };
  } catch (e) {
    console.error("Belege neu auslesen:", describeError(e));
    return { ok: false, error: "Das Auslesen konnte nicht gestartet werden." };
  }
}
