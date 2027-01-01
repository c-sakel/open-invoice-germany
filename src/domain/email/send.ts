/**
 * Versand eines Belegs per E-Mail (Lastenheft 19/21): Protokoll (`EmailLog`) VOR dem
 * SMTP-Aufruf anlegen (Status QUEUED), damit bei einem Prozessabbruch waehrend des
 * Versands ein Log existiert; Ergebnis danach in EINER Transaktion mit dem ChangeLog-
 * Eintrag verbuchen. Kein SMTP-Aufruf innerhalb einer Prisma-Transaktion (SQLite-Sperre).
 *
 * Statuswerte hier nur QUEUED/SENT/FAILED — BOUNCED setzt spaeter ein Zustellbericht aus dem
 * Postfach-Abruf (bounce.ts); DELIVERED gibt es nicht.
 */
import { createHash } from "node:crypto";
import type { Prisma } from "@/generated/prisma/client";
import { dbInternal } from "@/lib/db";
import { buildStandardAttachments, attachmentDocTypeFor, pickStandardAttachments, type Attachment } from "@/domain/email/attachments";
import { loadAttachmentForSend } from "@/domain/attachment/manage";
import { buildTemplateContext, DocumentNotFoundError, invoiceTypesFor } from "@/domain/email/context";
import { carryOverMailText, currentMailText, type MailText } from "@/domain/email/compose";
import { loadMailSettings, MailNotConfiguredError } from "@/domain/email/settings";
import { loadDocumentSettings } from "@/domain/document/settings";
import { finalizeInvoice } from "@/domain/invoice/finalize";
import { assertDunningSendable } from "@/domain/dunning/sendable";
import { DeliveryNoteValidationError } from "@/domain/delivery-note/errors";
import { createQueuedEmailLog, finishEmailLog, type CreateQueuedEmailLogInput } from "@/domain/email/email-log";
import { setQuoteStatus, setDeliveryNoteStatus } from "@/domain/document/status";
import { createSmtpProvider } from "@/lib/mail/smtp";
import { withHtmlPart } from "@/domain/email/html-part";
import { AUTO_SEND_ACTOR, acquireManualSendLock } from "@/domain/recurring/auto-send-guard";
import { MailSendError, type MailProvider } from "@/lib/mail/provider";
import { sendEmailInputSchema, type SendEmailRawInput } from "@/schemas/email";
import { MAX_EMAIL_ATTACHMENTS_TOTAL_BYTES } from "@/lib/attachments/mime";

export interface SendDocumentEmailResult {
  logId: string;
  status: "SENT" | "FAILED";
  error?: string;
  /** Nur bei FAILED: NOT_SENT = sicher nicht angenommen, UNKNOWN = unklar (auch Nicht-SMTP-Fehler). */
  outcome?: "NOT_SENT" | "UNKNOWN";
  /** Nur bei FAILED nach automatischem Festschreiben: nachgezogener Text (mit Nummer) fuer den erneuten Versuch. */
  finalizedText?: MailText;
}

export class EmailAttachmentsTooLargeError extends Error {
  constructor(totalBytes: number) {
    super(`Anhaenge ueberschreiten insgesamt ${MAX_EMAIL_ATTACHMENTS_TOTAL_BYTES / (1024 * 1024)} MB (${(totalBytes / (1024 * 1024)).toFixed(1)} MB).`);
    this.name = "EmailAttachmentsTooLargeError";
  }
}

/** Der Aufrufer hat den Besitz am Versandversuch verloren (`beforeQueue` lieferte false); es wurde nichts angelegt oder gesendet. */
export class SendOwnershipLostError extends Error {
  constructor() {
    super("Versandversuch nicht mehr im Besitz des Aufrufers");
    this.name = "SendOwnershipLostError";
  }
}

export async function sendDocumentEmail(
  orgId: string,
  actor: string,
  rawInput: SendEmailRawInput,
  extra: Attachment[],
  provider?: MailProvider,
  /** Optional: unmittelbar vor dem QUEUED-Protokoll aufgerufen; `false` bricht ab (SendOwnershipLostError). */
  beforeQueue?: () => Promise<boolean>,
  /** Optional: laeuft in DERSELBEN Transaktion wie das Anlegen des QUEUED-Protokolls; ein Wurf verhindert Protokoll und Versand. */
  guardQueue?: (tx: Prisma.TransactionClient) => Promise<void>,
): Promise<SendDocumentEmailResult> {
  // Die Domain validiert selbst (G5, Lastenheft 55: kein Bypass ueber MCP oder eine
  // zukuenftige zweite Route). Die HTTP-Route parst zusaetzlich fuer eine fruehe 400-
  // Antwort — doppelt ist hier gewollt, massgeblich ist dieser Aufruf.
  let finalizedText: MailText | undefined;
  let input = sendEmailInputSchema.parse(rawInput);

  const settings = await loadMailSettings(orgId);
  if (!settings) throw new MailNotConfiguredError();
  const prov = provider ?? createSmtpProvider(settings);

  // G4: templateId/resendOfId auf Existenz UND Mandantenzugehoerigkeit pruefen, bevor
  // festgeschrieben oder ein Log angelegt wird — verhindert Logs mit toten/fremden Fremdschluesseln.
  if (input.templateId) {
    const tpl = await dbInternal.emailTemplate.findFirst({ where: { id: input.templateId, orgId }, select: { id: true } });
    if (!tpl) throw new DocumentNotFoundError("Vorlage nicht gefunden");
  }
  if (input.resendOfId) {
    const resendOf = await dbInternal.emailLog.findFirst({ where: { id: input.resendOfId, orgId }, select: { id: true } });
    if (!resendOf) throw new DocumentNotFoundError("Versandprotokoll nicht gefunden");
  }

  // autoFinalizeOnSend (Phase 7, §33): ein Rechnungsentwurf (INVOICE-Familie:
  // INVOICE/CORRECTION/PARTIAL/DOWNPAYMENT/FINAL/CREDIT_NOTE) wird vor dem Versand
  // automatisch festgeschrieben, wenn die Org-Einstellung aktiv ist. Ein Fehler beim
  // Festschreiben (z. B. fehlende Pflichtangaben) bricht den Versand mit derselben
  // Fehlerklasse ab — VOR jeder Log-Anlage, also ohne Eintrag im EmailLog.
  if (input.docType === "INVOICE" || input.docType === "CREDIT_NOTE") {
    const inv = await dbInternal.invoice.findFirst({ where: { id: input.docId, orgId, type: { in: invoiceTypesFor(input.docType) } }, select: { id: true, status: true } });
    if (inv && inv.status === "DRAFT") {
      const docSettings = await loadDocumentSettings(orgId);
      if (docSettings.autoFinalizeOnSend) {
        // Ein unbekannter Anhang bricht ab, BEVOR unwiderruflich festgeschrieben wird.
        pickStandardAttachments(await buildStandardAttachments(orgId, input.docType, input.docId, { render: false }), input.standardAttachments);
        // Betreff und Text entstanden aus dem Entwurf (ohne Nummer, ggf. altes Datum): nach dem Festschreiben nachziehen.
        const before = await currentMailText(orgId, input.docType, input.docId, input.templateId);
        // Auto-Festschreiben bleibt ohne Festschreibe-Warnungen/VIES (kein Bediener, siehe finalize-warnings.ts).
        await finalizeInvoice(input.docId, { actor });
        const after = await currentMailText(orgId, input.docType, input.docId, input.templateId);
        finalizedText = {
          subject: carryOverMailText(input.subject, before.subject, after.subject).trim(),
          body: carryOverMailText(input.body, before.body, after.body),
          signature: carryOverMailText(input.signature, before.signature, after.signature),
        };
        input = { ...input, ...finalizedText };
      }
    }
  }

  // Mahnung zu einer inzwischen bezahlten oder stornierten Rechnung: nie senden, ebenfalls VOR jeder Log-Anlage.
  if (input.docType === "DUNNING") await assertDunningSendable(orgId, input.docId);

  // Lieferschein-Entwurf (17b): ohne Nummer nicht versendbar — VOR jeder Log-Anlage ablehnen.
  if (input.docType === "DELIVERY_NOTE") {
    const dn = await dbInternal.deliveryNote.findFirst({ where: { id: input.docId, orgId }, select: { status: true } });
    if (dn && dn.status === "DRAFT") throw new DeliveryNoteValidationError("Lieferschein-Entwurf zuerst erstellen (Nummer vergeben).");
  }

  // shareLinkDefaultOn (Phase 7, §33): Linkerzeugung fuer Angebote wurde nach
  // `resolveOfferLink` (src/domain/email/compose.ts, `prefillEmail`) verschoben — dort
  // entsteht der Text der Mail, ein hier nachtraeglich geminteter Link wuerde den
  // bereits gerenderten {{offer.link}}-Platzhalter (leer oder Zeile entfernt) nicht mehr
  // rueckwirkend befuellen (Fix-Runde 1).

  // Mandanten-Gate: wirft DocumentNotFoundError bei Fremd-Org, falschem Belegtyp oder
  // Nichtexistenz — VOR jeder Log-Anlage. buildStandardAttachments allein reicht nicht,
  // da es bei fremder/erfundener docId still [] liefert statt zu werfen.
  const { docNumber } = await buildTemplateContext(orgId, input.docType, input.docId);

  const std = await buildStandardAttachments(orgId, input.docType, input.docId);
  // Zusaetzliche Beleganhaenge (Phase 4b, DocumentAttachment) — org- und beleggeprueft
  // ueber loadAttachmentForSend, damit keine fremde/erfundene id einen Anhang eines
  // anderen Belegs oder einer anderen Organisation mitversendet (Lastenheft §38).
  const stored = await loadAttachmentForSend(orgId, attachmentDocTypeFor(input.docType), input.docId, input.attachmentIds);
  const attachments = [...pickStandardAttachments(std, input.standardAttachments), ...stored, ...extra];

  // G3: die Send-Route prueft nur die Zusatzanhaenge (extra) frueh gegen 20 MB — Standard-
  // (PDF/XML) und Beleganhaenge kommen erst HIER dazu. Massgeblich fuer den tatsaechlichen
  // Versand ist deshalb die Gesamtgroesse ALLER Anhaenge, VOR dem Anlegen des EmailLog.
  const attachmentsTotalBytes = attachments.reduce((sum, a) => sum + a.content.length, 0);
  if (attachmentsTotalBytes > MAX_EMAIL_ATTACHMENTS_TOTAL_BYTES) {
    throw new EmailAttachmentsTooLargeError(attachmentsTotalBytes);
  }

  const bcc = input.copyToSelf && !input.bcc.includes(settings.fromEmail) ? [...input.bcc, settings.fromEmail] : input.bcc;
  const text = input.signature.trim() ? `${input.body}\n\n${input.signature}` : input.body;

  const attachmentsMeta = attachments.map((a) => ({
    filename: a.filename,
    size: a.content.length,
    sha256: createHash("sha256").update(a.content).digest("hex"),
  }));

  // Manueller Versand und Versandautomatik schliessen sich aus: atomare Sperre unmittelbar vor dem QUEUED-Protokoll
  // (laeuft die Automatik fuer diese Rechnung, wird abgelehnt; die Automatik kann die gesperrte Zeile nicht claimen).
  const autoLock = input.docType === "INVOICE" && actor !== AUTO_SEND_ACTOR ? await acquireManualSendLock(orgId, input.docId) : null;
  let lockReleased = false;
  const releaseLock = async (outcome: "SENT" | "NOT_SENT" | "UNCLEAR") => {
    if (!autoLock || lockReleased) return;
    lockReleased = true;
    try {
      await autoLock.release(outcome);
    } catch (e) {
      console.error("sendDocumentEmail: Sperre nicht freigegeben", e instanceof Error ? e.name : "unknown");
    }
  };
  if (beforeQueue && !(await beforeQueue().catch(() => false))) {
    await releaseLock("NOT_SENT");
    throw new SendOwnershipLostError();
  }
  const queued: CreateQueuedEmailLogInput = {
    orgId,
    docType: input.docType,
    docId: input.docId,
    templateId: input.templateId ?? null,
    resendOfId: input.resendOfId ?? null,
    fromEmail: settings.fromEmail,
    replyTo: settings.replyTo ?? null,
    to: input.to,
    cc: input.cc,
    bcc,
    subject: input.subject,
    bodySnapshot: text,
    attachmentsJson: JSON.stringify(attachmentsMeta),
    warningsJson: JSON.stringify(input.warnings),
    sentByUserId: actor,
  };
  const log = await (guardQueue
    ? dbInternal.$transaction(async (tx) => {
        await guardQueue(tx);
        return createQueuedEmailLog(queued, tx);
      })
    : createQueuedEmailLog(queued)
  ).catch(async (e: unknown) => {
    await releaseLock("NOT_SENT");
    throw e;
  });

  let status: "SENT" | "FAILED" = "SENT";
  let providerId: string | null = null;
  let error: string | undefined;
  let outcome: "NOT_SENT" | "UNKNOWN" | undefined;
  let htmlSha256: string | undefined;
  try {
    const mail = await withHtmlPart(orgId, settings, {
      from: { name: settings.fromName, address: settings.fromEmail },
      to: input.to,
      cc: input.cc,
      bcc,
      replyTo: settings.replyTo ?? undefined,
      subject: input.subject,
      text,
      attachments,
    });
    if (mail.html !== undefined) htmlSha256 = createHash("sha256").update(mail.html).digest("hex");
    const res = await prov.send(mail);
    providerId = res.providerId;
  } catch (e) {
    status = "FAILED";
    outcome = e instanceof MailSendError ? e.outcome : "UNKNOWN";
    error = e instanceof Error ? e.message.slice(0, 500) : "Unbekannter Fehler";
  }

  await finishEmailLog({
    orgId,
    logId: log.id,
    status,
    providerId,
    error: error ?? null,
    actor,
    docType: input.docType,
    docId: input.docId,
    docNumber,
    to: input.to,
    cc: input.cc,
    bcc,
    subject: input.subject,
    attachmentsMeta,
    htmlSha256,
    outcome,
  }).catch(async (e: unknown) => {
    // Protokoll konnte nicht abgeschlossen werden: Ausgang nicht gesichert, nie automatisch wiederholen.
    await releaseLock("UNCLEAR");
    throw e;
  });
  await releaseLock(status === "SENT" ? "SENT" : outcome === "NOT_SENT" ? "NOT_SENT" : "UNCLEAR");

  // SENT-Hook (Addendum Task 4): erfolgreicher Versand setzt bei Angebot/AB/Proforma
  // (Status DRAFT/EXPIRED) bzw. Lieferschein (Status CREATED) automatisch SENT. Laeuft
  // BEWUSST nach der obigen Transaktion und darf den bereits protokollierten Mailversand
  // nie rueckabwickeln — ein Fehler hier wird nur geloggt, nie geworfen.
  if (status === "SENT") {
    try {
      if (input.docType === "ANGEBOT" || input.docType === "AUFTRAGSBESTAETIGUNG" || input.docType === "PROFORMA") {
        const q = await dbInternal.quote.findFirst({ where: { id: input.docId, orgId }, select: { status: true } });
        if (q && (q.status === "DRAFT" || q.status === "EXPIRED")) {
          await setQuoteStatus(orgId, input.docId, "SENT", { actor });
        }
      } else if (input.docType === "DELIVERY_NOTE") {
        const dn = await dbInternal.deliveryNote.findFirst({ where: { id: input.docId, orgId }, select: { status: true } });
        if (dn && dn.status === "CREATED") {
          await setDeliveryNoteStatus(orgId, input.docId, "SENT", { actor });
        }
      }
    } catch (e) {
      console.warn("sendDocumentEmail: SENT-Statuswechsel nach Versand fehlgeschlagen", e);
    }
  }

  return { logId: log.id, status, error, ...(outcome ? { outcome } : {}), ...(status === "FAILED" && finalizedText ? { finalizedText } : {}) };
}
