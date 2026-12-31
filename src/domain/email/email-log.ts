/**
 * Log-Hilfsfunktionen fuer den Mailversand, herausgezogen aus `send.ts` (Phase 3b,
 * Task 2), damit `sendInternalNotification` (src/domain/quote-share/decide.ts) dieselbe
 * Log-/ChangeLog-Logik verwendet wie `sendDocumentEmail` — kein Duplikat.
 *
 * Zwei Schritte, wie im Kommentar von `send.ts` beschrieben: `createQueuedEmailLog` legt
 * das Protokoll VOR dem SMTP-Aufruf mit Status QUEUED an (bei einem Prozessabbruch
 * waehrend des Versands existiert so ein Log); `finishEmailLog` verbucht das Ergebnis
 * NACH dem SMTP-Aufruf in EINER Transaktion mit dem ChangeLog-Eintrag. Kein SMTP-Aufruf
 * innerhalb einer Prisma-Transaktion (SQLite-Sperre).
 */
import { dbInternal } from "@/lib/db";
import { withChangeLogRetry } from "@/lib/chain-retry";
import { appendChangeLog } from "@/domain/audit";
import { logActivity, type ActivityEntityType } from "@/domain/activity/log";
import { emitEvent } from "@/domain/webhook/emit";
import { serializeEmailLog } from "@/api/serializers/email-log";
import { onEmailBounced } from "@/domain/notifications/hooks";
import { maskPortalLinks } from "@/domain/portal/mask";

/**
 * Bildet den Mail-Belegtyp (EmailLog.docType — INVOICE/CREDIT_NOTE/DUNNING/ANGEBOT/
 * AUFTRAGSBESTAETIGUNG/PROFORMA/DELIVERY_NOTE) auf den ActivityLog-Entitaetstyp ab.
 * DUNNING liefert `null` — eine Mahnung ist kein eigener ActivityEntityType (INVOICE|
 * QUOTE|DELIVERY_NOTE|CUSTOMER|RECURRING); der Versand einer Mahnung wird stattdessen
 * ueber `DUNNING_SENT` an der Rechnung protokolliert (`src/domain/dunning/send.ts`).
 */
function activityEntityTypeForDocType(docType: string): ActivityEntityType | null {
  if (docType === "INVOICE" || docType === "CREDIT_NOTE") return "INVOICE";
  if (docType === "DELIVERY_NOTE") return "DELIVERY_NOTE";
  if (docType === "ANGEBOT" || docType === "AUFTRAGSBESTAETIGUNG" || docType === "PROFORMA") return "QUOTE";
  return null;
}

export interface CreateQueuedEmailLogInput {
  orgId: string;
  docType: string;
  docId: string;
  templateId?: string | null;
  resendOfId?: string | null;
  fromEmail: string;
  replyTo?: string | null;
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string;
  bodySnapshot: string;
  attachmentsJson?: string;
  warningsJson?: string;
  sentByUserId: string;
}

/** Legt das EmailLog VOR dem eigentlichen Versand mit Status QUEUED an. */
export async function createQueuedEmailLog(input: CreateQueuedEmailLogInput, client: Pick<typeof dbInternal, "emailLog"> = dbInternal) {
  return client.emailLog.create({
    data: {
      orgId: input.orgId,
      docType: input.docType,
      docId: input.docId,
      templateId: input.templateId ?? null,
      resendOfId: input.resendOfId ?? null,
      fromEmail: input.fromEmail,
      replyTo: input.replyTo ?? null,
      toJson: JSON.stringify(input.to),
      ccJson: JSON.stringify(input.cc),
      bccJson: JSON.stringify(input.bcc),
      // Portal-Links (Token) nie im Protokoll: Betreff und Text tragen "[Portal-Link]".
      subject: maskPortalLinks(input.subject),
      bodySnapshot: maskPortalLinks(input.bodySnapshot),
      attachmentsJson: input.attachmentsJson ?? "[]",
      status: "QUEUED",
      warningsJson: input.warningsJson ?? "[]",
      sentByUserId: input.sentByUserId,
    },
  });
}

export interface FinishEmailLogInput {
  orgId: string;
  logId: string;
  status: "SENT" | "FAILED";
  providerId: string | null;
  error?: string | null;
  actor: string;
  /** Fuer den ChangeLog-Diff — dieselbe Form wie bisher in send.ts. */
  docType: string;
  docId: string;
  docNumber?: string | null;
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string;
  attachmentsMeta?: unknown;
  /** SHA-256 des gesendeten HTML-Teils (nur wenn ein HTML-Teil mitging); der HTML-Text selbst wird nicht gespeichert. */
  htmlSha256?: string;
  /** Nur bei FAILED: NOT_SENT = sicher nicht angenommen (Mahnautomatik darf wiederholen), UNKNOWN = unklar. */
  outcome?: "NOT_SENT" | "UNKNOWN";
  at?: Date;
}

/** Verbucht das Versandergebnis (Update des Logs + ChangeLog EMAIL) in EINER Transaktion. */
export async function finishEmailLog(input: FinishEmailLogInput): Promise<void> {
  const at = input.at ?? new Date();
  await withChangeLogRetry(() => dbInternal.$transaction(async (tx) => {
    const updated = await tx.emailLog.update({
      where: { id: input.logId },
      data: {
        status: input.status,
        providerId: input.providerId,
        error: input.error ?? null,
        sentAt: input.status === "SENT" ? at : null,
      },
    });
    await appendChangeLog(tx, {
      orgId: input.orgId,
      entity: "EMAIL",
      entityId: input.logId,
      action: input.status,
      actor: input.actor,
      at,
      diff: {
        docType: input.docType,
        docId: input.docId,
        docNumber: input.docNumber ?? null,
        to: input.to,
        cc: input.cc,
        bcc: input.bcc,
        subject: maskPortalLinks(input.subject),
        attachments: input.attachmentsMeta ?? [],
        error: input.error ?? null,
        ...(input.outcome ? { outcome: input.outcome } : {}),
        ...(input.htmlSha256 ? { htmlSha256: input.htmlSha256 } : {}),
      },
    });

    // EmailLog-Statuswechsel (Task-3-Brief): nur bei erfolgreichem Versand — ACTIVITY_TYPES
    // kennt keinen eigenen "Versand fehlgeschlagen"-Typ, FAILED bleibt im ChangeLog-Eintrag
    // oben nachvollziehbar.
    if (input.status === "SENT") {
      const entityType = activityEntityTypeForDocType(input.docType);
      if (entityType) {
        await logActivity(tx, {
          orgId: input.orgId,
          entityType,
          entityId: input.docId,
          type: "SENT",
          actor: input.actor,
          at,
          data: { subject: maskPortalLinks(input.subject), to: input.to },
        });
      }
    }

    // Webhook-Outbox (Phase 10, Task 5): "email.sent"/"email.failed" — IN DERSELBEN Tx
    // wie ChangeLog. Deckt sowohl sendDocumentEmail als auch sendInternalNotification
    // (beide rufen finishEmailLog) ab — ein Emit-Call-Site.
    await emitEvent(tx, {
      orgId: input.orgId,
      type: input.status === "SENT" ? "email.sent" : "email.failed",
      objectName: "EmailLog",
      objectId: input.logId,
      data: serializeEmailLog(updated),
      now: at,
    });
  }));
}

/**
 * Markiert ein versendetes EmailLog als unzustellbar (BOUNCED). Aufrufer ist `applyBounce`
 * (domain/email/bounce.ts) fuer Zustellberichte aus dem Postfach-Abruf. Wirkt nur auf Status SENT
 * (atomar, idempotent: ein zweiter Bericht aendert nichts). Liefert, ob der Status geaendert wurde.
 */
export async function markEmailBounced(orgId: string, logId: string, actor = "system", now: Date = new Date()): Promise<boolean> {
  const log = await dbInternal.emailLog.findFirst({ where: { id: logId, orgId } });
  if (!log || log.status !== "SENT") return false;

  const changed = await withChangeLogRetry(() => dbInternal.$transaction(async (tx) => {
    const upd = await tx.emailLog.updateMany({ where: { id: logId, orgId, status: "SENT" }, data: { status: "BOUNCED" } });
    if (upd.count !== 1) return false;
    await appendChangeLog(tx, {
      orgId,
      entity: "EMAIL",
      entityId: logId,
      action: "BOUNCED",
      actor,
      at: now,
      diff: { docType: log.docType, docId: log.docId, to: JSON.parse(log.toJson) as string[] },
    });
    const entityType = activityEntityTypeForDocType(log.docType);
    if (entityType) {
      await logActivity(tx, { orgId, entityType, entityId: log.docId, type: "BOUNCED", actor, at: now });
    }
    return true;
  }));
  if (!changed) return false;

  const to = (JSON.parse(log.toJson) as string[])[0];
  await onEmailBounced(orgId, { logId, docType: log.docType, docId: log.docId, to });
  return true;
}


/** Ab dieser Zeit seit Anlage gilt ein QUEUED-Protokoll als haengengeblieben (Prozessabbruch). */
export const QUEUED_STALE_MS = 15 * 60 * 1000;
/** Neutral formuliert: ob die SMTP-Zustellung vor dem Abbruch noch geklappt hat, ist unbekannt. */
export const QUEUED_RECONCILE_ERROR = "Versand abgebrochen, Zustellung unbekannt (Abgleich) — vor erneutem Versand beim Empfänger nachfragen";

function parseJson<T>(json: string, fallback: T): T {
  try {
    return JSON.parse(json) as T;
  } catch {
    return fallback;
  }
}

/**
 * Setzt haengengebliebene QUEUED-EmailLogs (aelter als `QUEUED_STALE_MS`, z. B. nach einem
 * Prozessabbruch zwischen Anlage und SMTP-Ergebnis) auf FAILED — je Zeile eine eigene
 * Transaktion (ChangeLog-Kette je Org, seriell; kein `Promise.all`). Der bedingte
 * `updateMany` (nur wenn noch QUEUED) schuetzt vor einem Wettlauf mit `finishEmailLog`:
 * wurde die Zeile zwischenzeitlich SENT, passiert nichts. Wird ein Versand spaeter doch
 * noch erfolgreich, ueberschreibt `finishEmailLog` mit SENT (zweiter ChangeLog-Satz, damit
 * nachvollziehbar). Gibt die Anzahl abgeglichener Zeilen zurueck.
 */
export async function reconcileStaleQueuedEmails(now: Date, opts: { limit?: number } = {}): Promise<number> {
  const threshold = new Date(now.getTime() - QUEUED_STALE_MS);
  const rows = await dbInternal.emailLog.findMany({
    where: { status: "QUEUED", createdAt: { lt: threshold } },
    select: { id: true, orgId: true, docType: true, docId: true, toJson: true, ccJson: true, bccJson: true, subject: true, attachmentsJson: true },
    orderBy: { createdAt: "asc" },
    take: opts.limit ?? 500,
  });

  let reconciled = 0;
  for (const row of rows) {
    // Je Zeile abgefangen: eine Kollision der ChangeLog-Kette mit einem parallelen Schreiber
    // derselben Org darf den Cleanup-Job (und die nachfolgenden Loeschschritte) nicht abbrechen;
    // die Zeile bleibt QUEUED und wird im naechsten Lauf erneut versucht.
    const done = await withChangeLogRetry(() => dbInternal.$transaction(async (tx) => {
      const res = await tx.emailLog.updateMany({
        where: { id: row.id, status: "QUEUED" },
        data: { status: "FAILED", error: QUEUED_RECONCILE_ERROR, sentAt: null },
      });
      if (res.count !== 1) return false;
      const updated = await tx.emailLog.findUniqueOrThrow({ where: { id: row.id } });
      await appendChangeLog(tx, {
        orgId: row.orgId,
        entity: "EMAIL",
        entityId: row.id,
        action: "FAILED",
        actor: "scheduler",
        at: now,
        diff: {
          docType: row.docType,
          docId: row.docId,
          docNumber: null,
          to: parseJson<unknown[]>(row.toJson, []),
          cc: parseJson<unknown[]>(row.ccJson, []),
          bcc: parseJson<unknown[]>(row.bccJson, []),
          subject: row.subject,
          attachments: parseJson<unknown[]>(row.attachmentsJson, []),
          error: QUEUED_RECONCILE_ERROR,
        },
      });
      await emitEvent(tx, {
        orgId: row.orgId,
        type: "email.failed",
        objectName: "EmailLog",
        objectId: row.id,
        data: serializeEmailLog(updated),
        now,
      });
      return true;
    })).catch((e: unknown) => {
      console.warn("[email-reconcile] Zeile uebersprungen:", row.id, e instanceof Error ? e.message : e);
      return false;
    });
    if (done) reconciled += 1;
  }
  return reconciled;
}
