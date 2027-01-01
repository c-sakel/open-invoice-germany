"use server";

/**
 * Auswertungen an die Steuerberatung: Adresse und Automatik speichern (nur Inhaber), Dateien senden. Empfänger ist immer
 * die gespeicherte Adresse, nie eine Eingabe des Aufrufs.
 */
import { headers } from "next/headers";
import { revalidatePath } from "next/cache";
import { requireActionOrg, requireSessionActor } from "@/lib/auth/require-session";
import { isSameOriginHeaders } from "@/lib/http/same-origin";
import { RateLimitError } from "@/lib/rate-limit";
import { MailNotConfiguredError } from "@/domain/email/settings";
import { saveAdvisorSettings } from "@/domain/accounting/report/advisor/settings";
import { AdvisorSendError, sendAdvisorReports } from "@/domain/accounting/report/advisor/send";
import type { AdvisorSendInput, AdvisorSettingsInput } from "@/schemas/advisor-report";
import { actionError } from "./action-error";
import type { ActionResult } from "./result";

const FORBIDDEN = "Anfrage nicht zulässig.";

async function guard(level: "owner" | "work"): Promise<{ orgId: string; actor: string } | null> {
  const h = await headers();
  if (!isSameOriginHeaders(h, h.get("host") ?? "")) return null;
  const org = await requireActionOrg(level);
  return { orgId: org.id, actor: await requireSessionActor(level) };
}

export async function saveAdvisorSettingsAction(input: AdvisorSettingsInput): Promise<ActionResult> {
  const g = await guard("owner");
  if (!g) return { ok: false, error: FORBIDDEN };
  try {
    await saveAdvisorSettings(g.orgId, input, g.actor);
    revalidatePath("/buchhaltung/auswertungen", "layout");
    revalidatePath("/einstellungen/buchhaltung");
    return { ok: true };
  } catch (e) {
    return actionError(e, "saveAdvisorSettingsAction", "Speichern fehlgeschlagen.");
  }
}

export async function sendAdvisorReportsAction(input: AdvisorSendInput): Promise<ActionResult> {
  const g = await guard("work");
  if (!g) return { ok: false, error: FORBIDDEN };
  try {
    const r = await sendAdvisorReports(g.orgId, input, { actor: g.actor });
    revalidatePath("/buchhaltung/auswertungen/senden");
    if (r.status === "FAILED") return { ok: false, error: `Die E-Mail ging nicht hinaus. Der Mailserver meldet: ${r.error ?? "unbekannter Fehler"}` };
    return { ok: true, message: `${r.files.length === 1 ? "1 Datei ist" : `${r.files.length} Dateien sind`} unterwegs an ${r.to}.` };
  } catch (e) {
    if (e instanceof AdvisorSendError) return { ok: false, error: e.message };
    if (e instanceof MailNotConfiguredError) return { ok: false, error: "Der E-Mail-Versand ist noch nicht eingerichtet." };
    if (e instanceof RateLimitError) return { ok: false, error: "In der letzten Stunde gingen schon viele Sendungen hinaus. Versuche es später noch einmal." };
    return actionError(e, "sendAdvisorReportsAction", "Senden fehlgeschlagen.");
  }
}
