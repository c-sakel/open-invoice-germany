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

/** Aenderung: Einschalten, Fortsetzen und eine andere Mailvorlage zaehlen, solange danach automatisch versendet wird. */
export async function requireSendForRecurringChange(key: VerifiedApiKey, id: string, body: unknown): Promise<void> {
  const existing = await dbInternal.recurringInvoice.findFirst({ where: { id, orgId: key.orgId }, select: { autoSend: true, status: true, emailTemplateId: true } });
  if (!existing || typeof body !== "object" || body === null) return;
  const patch = body as { autoSend?: unknown; status?: unknown; emailTemplateId?: unknown };
  const after = patch.autoSend === undefined ? existing.autoSend : patch.autoSend === true;
  if (!after) return;
  const turnsOn = !existing.autoSend;
  const resumes = patch.status === "ACTIVE" && existing.status !== "ACTIVE";
  const otherMail = patch.emailTemplateId !== undefined && (patch.emailTemplateId || null) !== existing.emailTemplateId;
  if (turnsOn || resumes || otherMail) requireScope(key, "send");
}
