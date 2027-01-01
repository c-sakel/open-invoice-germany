/**
 * Abos mit automatischem Versand schicken E-Mails. Wer ueber die Schnittstelle einen solchen Versand einrichtet oder ausloest,
 * braucht deshalb neben `write` auch den Scope `send`, genau wie bei /send und /dunning.
 */
import { requireScope, type VerifiedApiKey } from "@/domain/api-key/verify";
import { loadDocumentSettings } from "@/domain/document/settings";
import { dbInternal } from "@/lib/db";

/** Anlage: `autoSend` ohne Angabe uebernimmt die Voreinstellung der Organisation (wie createRecurring). */
export async function requireSendForNewRecurring(key: VerifiedApiKey, autoSend: boolean | undefined): Promise<void> {
  if (autoSend ?? (await loadDocumentSettings(key.orgId)).recurringAutoSendDefault) requireScope(key, "send");
}

/** Aendert weder Zeitpunkt noch Inhalt der Mail; alles Uebrige (auch spaeter ergaenzte Felder) braucht `send`. */
const WITHOUT_EFFECT = new Set(["title", "autoSend", "status"]);

/**
 * Aenderung: Solange danach automatisch versendet wird, braucht alles `send`, was Termin oder Inhalt beruehrt, ebenso
 * Einschalten und Fortsetzen. Ohne `send` bleiben Titel aendern, Pausieren, Beenden und den Versand abschalten moeglich.
 */
export async function requireSendForRecurringChange(key: VerifiedApiKey, id: string, body: unknown): Promise<void> {
  const existing = await dbInternal.recurringInvoice.findFirst({ where: { id, orgId: key.orgId }, select: { autoSend: true, status: true } });
  if (!existing || typeof body !== "object" || body === null) return;
  const patch = body as { autoSend?: unknown; status?: unknown };
  const after = patch.autoSend === undefined ? existing.autoSend : patch.autoSend === true;
  if (!after) return;
  const turnsOn = !existing.autoSend;
  const resumes = patch.status === "ACTIVE" && existing.status !== "ACTIVE";
  const changesMail = Object.entries(patch).some(([field, value]) => value !== undefined && !WITHOUT_EFFECT.has(field));
  if (turnsOn || resumes || changesMail) requireScope(key, "send");
}
