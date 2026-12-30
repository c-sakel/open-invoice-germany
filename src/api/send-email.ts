/**
 * Gemeinsamer Kern der Versandaktionen /api/v1/{Invoice,Quote,OrderConfirmation}/{id}/send: Anfrage- und
 * Antwortschema und der Aufruf von `sendDocumentEmail` (dieselbe Domain-Funktion wie Oberflaeche und MCP, die selbst
 * noch einmal validiert). Der Belegtyp kommt vom Aufrufer der Funktion, nie aus der Anfrage. Spontane Datei-Uploads
 * wie im Versand-Dialog gibt es hier bewusst nicht, nur Beleg- (`attachmentIds`) und Standardanhaenge.
 */
import { z } from "zod";
import { apiData } from "@/api/response";
import { sendDocumentEmail, EmailAttachmentsTooLargeError } from "@/domain/email/send";
import { DocumentNotFoundError } from "@/domain/email/context";
import { resolveStandardAttachmentSelection } from "@/domain/email/attachments";
import { NotFoundError, InvalidOperationError } from "@/domain/errors";
import type { SendEmailRawInput } from "@/schemas/email";

export const sendActionResponseSchema = z.object({ emailLogId: z.string(), status: z.string() });

export const sendActionBodySchema = z.object({
  to: z.array(z.string()).min(1),
  cc: z.array(z.string()).optional(),
  bcc: z.array(z.string()).optional(),
  subject: z.string().min(1).max(300),
  body: z.string().min(1).max(50000),
  signature: z.string().max(5000).optional(),
  copyToSelf: z.boolean().default(false),
  standardAttachments: z
    .array(z.string())
    .optional()
    .describe(
      "Standardanhaenge: exakte Dateinamen (z. B. RE-50001.pdf) oder Kuerzel \"pdf\" / \"xml\". Feld fehlt = dieselbe Vorbelegung wie im Versand-Dialog (PDF, XRechnung-XML nur bei Rechnungen mit aktivem E-Rechnungs-Default); leeres Array = bewusst keine Standardanhaenge; unbekannter Wert = 400.",
    ),
  attachmentIds: z.array(z.string()).optional(),
  templateId: z.string().optional(),
});

export async function sendDocumentAction(ctx: { orgId: string; actor: string; body: unknown }, docType: SendEmailRawInput["docType"], docId: string) {
  const body = sendActionBodySchema.parse(ctx.body);
  const rawInput: SendEmailRawInput = {
    docType,
    docId,
    to: body.to.join(","),
    cc: (body.cc ?? []).join(","),
    bcc: (body.bcc ?? []).join(","),
    subject: body.subject,
    body: body.body,
    signature: body.signature ?? "",
    copyToSelf: body.copyToSelf,
    standardAttachments: await resolveStandardAttachmentSelection(ctx.orgId, docType, docId, body.standardAttachments),
    templateId: body.templateId,
    attachmentIds: body.attachmentIds ?? [],
    warnings: [],
  };
  try {
    const result = await sendDocumentEmail(ctx.orgId, ctx.actor, rawInput, []);
    if (result.status === "FAILED") throw new InvalidOperationError(result.error ?? "Versand fehlgeschlagen.");
    return apiData({ emailLogId: result.logId, status: result.status });
  } catch (e) {
    if (e instanceof DocumentNotFoundError) throw new NotFoundError(e.message);
    if (e instanceof EmailAttachmentsTooLargeError) throw new InvalidOperationError(e.message);
    throw e;
  }
}
