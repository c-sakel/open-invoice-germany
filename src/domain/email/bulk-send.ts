/**
 * Sammelversand der Rechnungsliste. Kein eigener Versandweg: je Rechnung laeuft dieselbe Vorbelegung
 * (`prefillEmail`) und derselbe Versand (`sendDocumentEmail`) wie im Einzeldialog, nacheinander und mit
 * Ergebnis je Rechnung; ein Fehler haelt die uebrigen nicht auf.
 *
 * Nie doppelt: Die Vorschau nennt je Rechnung die Zahl der vorhandenen Versandprotokolle. Der Versand legt sein
 * Protokoll nur an, wenn diese Zahl noch stimmt, und prueft das in derselben Transaktion (Zeilensperre). Ein zweiter
 * Klick, ein zweiter Tab oder ein Einzelversand dazwischen fuehrt deshalb zu einer Meldung statt zu einer zweiten Mail.
 */
import { z } from "zod";
import type { Prisma } from "@/generated/prisma/client";
import { dbInternal } from "@/lib/db";
import { lockRow } from "@/lib/db-lock";
import type { MailProvider } from "@/lib/mail/provider";
import { describeError } from "@/lib/safe-error";
import { bulkSendPreviewSchema, bulkSendSchema } from "@/schemas";
import { addressListSchema } from "@/schemas/email";
import { parseContactSnapshot } from "@/domain/snapshot";
import { prefillEmail } from "@/domain/email/compose";
import { DocumentNotFoundError, resolveRecipientEmail } from "@/domain/email/context";
import { EmailAttachmentsTooLargeError, sendDocumentEmail } from "@/domain/email/send";
import { loadMailSettings, MailNotConfiguredError } from "@/domain/email/settings";
import { AutoSendRunningError } from "@/domain/recurring/auto-send-guard";

export interface BulkSendPreviewItem {
  id: string;
  number: string | null;
  customerName: string;
  to: string | null;
  /** Anzahl Versandprotokolle im Moment der Vorschau; geht unveraendert an den Versand zurueck. */
  logCount: number;
  sendable: boolean;
  /** Vorauswahl: nur Rechnungen, bei denen nichts dagegen spricht. */
  preselected: boolean;
  /** Warum es nicht geht oder warum das Haekchen fehlt. */
  note: string | null;
}
export interface BulkSendPreview {
  from: string;
  items: BulkSendPreviewItem[];
  /** Unbekannte oder fremde Ids, ununterscheidbar. */
  missing: string[];
}

export type BulkSendCode = "SENT" | "NOT_FOUND" | "DRAFT" | "CANCELLED" | "NO_ADDRESS" | "CHANGED" | "BUSY" | "FAILED" | "INTERNAL";
export interface BulkSendItemResult {
  id: string;
  number: string | null;
  code: BulkSendCode;
  ok: boolean;
  text: string;
  to: string | null;
}

/** Der Stand weicht von der Vorschau ab; es wurde nichts protokolliert und nichts gesendet. */
class BulkSendSkip extends Error {
  constructor(
    readonly code: BulkSendCode,
    message: string,
  ) {
    super(message);
    this.name = "BulkSendSkip";
  }
}

const TEXT = {
  DRAFT: "Entwurf. Erst festschreiben, dann senden.",
  CANCELLED: "Storniert. Wird nicht mehr gesendet.",
  NO_ADDRESS: "Keine E-Mail-Adresse beim Kunden.",
  BAD_ADDRESS: "Die E-Mail-Adresse beim Kunden ist ungültig.",
  CHANGED: "Inzwischen schon ein Versand gelaufen. Nicht noch einmal gesendet.",
  ADDRESS_CHANGED: "Die Adresse hat sich geändert. Bitte den Dialog neu öffnen.",
  NOT_FOUND: "Rechnung nicht gefunden.",
} as const;

/** Dieselbe Pruefung wie im Versand (`sendEmailInputSchema`). */
const validAddress = (s: string) => addressListSchema.safeParse(s).success;
const deDate = (d: Date) => new Intl.DateTimeFormat("de-DE", { timeZone: "Europe/Berlin" }).format(d);

/** Gescheiterte Versuche, bei denen sicher keine Mail angenommen wurde (Ausgang steht im Aenderungsprotokoll). */
async function surelyNotSent(orgId: string, logIds: string[]): Promise<Set<string>> {
  if (logIds.length === 0) return new Set();
  const rows = await dbInternal.changeLog.findMany({
    where: { orgId, entity: "EMAIL", entityId: { in: logIds }, action: "FAILED" },
    select: { entityId: true, diffJson: true },
  });
  return new Set(rows.filter((r) => (r.diffJson ?? "").includes('"outcome":"NOT_SENT"')).map((r) => r.entityId));
}

export async function previewBulkSend(orgId: string, raw: unknown): Promise<BulkSendPreview> {
  const ids = [...new Set(bulkSendPreviewSchema.parse(raw).ids)];
  const settings = await loadMailSettings(orgId);
  if (!settings) throw new MailNotConfiguredError();
  const [invoices, logs, auto] = await Promise.all([
    dbInternal.invoice.findMany({
      where: { orgId, id: { in: ids } },
      select: { id: true, number: true, status: true, contactSnapshotJson: true, customer: { select: { name: true, email: true, invoiceEmail: true, deliveryChannel: true } } },
    }),
    dbInternal.emailLog.findMany({ where: { orgId, docId: { in: ids } }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], select: { id: true, docId: true, status: true, createdAt: true } }),
    dbInternal.invoiceAutoSend.findMany({ where: { orgId, invoiceId: { in: ids } }, select: { invoiceId: true, status: true } }),
  ]);
  const byId = new Map(invoices.map((i) => [i.id, i]));
  const autoOf = new Map(auto.map((a) => [a.invoiceId, a.status]));
  const notSent = await surelyNotSent(orgId, logs.filter((l) => l.status === "FAILED").map((l) => l.id));

  const items: BulkSendPreviewItem[] = [];
  for (const id of ids) {
    const inv = byId.get(id);
    if (!inv) continue;
    const own = logs.filter((l) => l.docId === id);
    const to = resolveRecipientEmail(parseContactSnapshot(inv.contactSnapshotJson, null, `bulk-send:${id}`), inv.customer.invoiceEmail, inv.customer.email)?.trim() || null;
    const blocked =
      inv.status === "DRAFT"
        ? TEXT.DRAFT
        : inv.status === "CANCELLED"
          ? TEXT.CANCELLED
          : !to
            ? TEXT.NO_ADDRESS
            : !validAddress(to)
              ? TEXT.BAD_ADDRESS
              : autoOf.get(id) === "SENDING"
                ? "Der automatische Versand läuft gerade."
                : null;
    const sent = own.filter((l) => l.status !== "FAILED" && l.status !== "QUEUED").at(-1);
    const unclear = own.some((l) => l.status === "QUEUED" || (l.status === "FAILED" && !notSent.has(l.id)));
    const note =
      blocked ??
      (sent
        ? `Schon versendet am ${deDate(sent.createdAt)}${sent.status === "BOUNCED" ? ", kam aber zurück" : ""}.`
        : unclear
          ? "Ein früherer Versuch ist ungeklärt. Bitte erst im Verlauf nachsehen."
          : ["PENDING", "RETRY"].includes(autoOf.get(id) ?? "")
            ? "Geht von selbst per automatischem Versand raus."
            : inv.customer.deliveryChannel === "POST"
              ? "Dieser Kunde bekommt Rechnungen sonst per Post."
              : null);
    items.push({
      id,
      number: inv.number,
      customerName: inv.customer.name,
      to,
      logCount: own.length,
      sendable: blocked === null,
      preselected: note === null,
      note: note ?? (own.length > 0 ? "Der letzte Versuch ist gescheitert." : null),
    });
  }
  return { from: settings.fromEmail, items, missing: ids.filter((id) => !byId.has(id)) };
}

export interface BulkSendOptions {
  actor: string;
  /** Nur Tests: Mail nicht ueber SMTP. */
  provider?: MailProvider;
}

async function sendOne(orgId: string, item: { id: string; to: string; logCount: number }, opts: BulkSendOptions): Promise<Omit<BulkSendItemResult, "id" | "number">> {
  const inv = await dbInternal.invoice.findFirst({ where: { id: item.id, orgId }, select: { type: true, status: true } });
  if (!inv) throw new BulkSendSkip("NOT_FOUND", TEXT.NOT_FOUND);
  // Entwuerfe nie ueber den Sammelweg festschreiben, auch wenn der Einzelversand das darf (autoFinalizeOnSend).
  if (inv.status === "DRAFT") throw new BulkSendSkip("DRAFT", TEXT.DRAFT);
  if (inv.status === "CANCELLED") throw new BulkSendSkip("CANCELLED", TEXT.CANCELLED);
  // Frueh und billig, bevor PDF und Text entstehen; massgeblich ist die Pruefung in `guard`.
  if ((await dbInternal.emailLog.count({ where: { orgId, docId: item.id } })) !== item.logCount) throw new BulkSendSkip("CHANGED", TEXT.CHANGED);

  const docType = inv.type === "CREDIT_NOTE" ? "CREDIT_NOTE" : "INVOICE";
  const pre = await prefillEmail(orgId, { docType, docId: item.id });
  const to = pre.to.join(", ").trim();
  if (!to) throw new BulkSendSkip("NO_ADDRESS", TEXT.NO_ADDRESS);
  if (to !== item.to) throw new BulkSendSkip("CHANGED", TEXT.ADDRESS_CHANGED);

  const guard = async (tx: Prisma.TransactionClient) => {
    await lockRow(tx, "Invoice", item.id, orgId);
    if ((await tx.emailLog.count({ where: { orgId, docId: item.id } })) !== item.logCount) throw new BulkSendSkip("CHANGED", TEXT.CHANGED);
    const now = await tx.invoice.findFirst({ where: { id: item.id, orgId }, select: { status: true } });
    if (!now || now.status === "CANCELLED") throw new BulkSendSkip("CANCELLED", TEXT.CANCELLED);
  };
  const res = await sendDocumentEmail(
    orgId,
    opts.actor,
    {
      docType,
      docId: item.id,
      to,
      cc: pre.cc.join(","),
      bcc: pre.bcc.join(","),
      subject: pre.subject,
      body: pre.body,
      signature: pre.signature,
      copyToSelf: pre.copyToSelf,
      standardAttachments: pre.defaultStandardAttachments,
      templateId: pre.templateId,
      warnings: pre.warnings,
    },
    [],
    opts.provider,
    undefined,
    guard,
  );
  if (res.status === "SENT") return { ok: true, code: "SENT", text: `Gesendet an ${to}`, to };
  return {
    ok: false,
    code: "FAILED",
    text: res.outcome === "NOT_SENT" ? `Nicht gesendet: ${res.error ?? "Versand fehlgeschlagen."}` : `Ausgang unklar: ${res.error ?? "Versand fehlgeschlagen."} Bitte im Verlauf nachsehen.`,
    to,
  };
}

function classify(e: unknown): { code: BulkSendCode; text: string } {
  if (e instanceof BulkSendSkip) return { code: e.code, text: e.message };
  if (e instanceof AutoSendRunningError) return { code: "BUSY", text: e.message };
  if (e instanceof DocumentNotFoundError) return { code: "NOT_FOUND", text: TEXT.NOT_FOUND };
  if (e instanceof EmailAttachmentsTooLargeError) return { code: "FAILED", text: e.message };
  if (e instanceof z.ZodError) return { code: "FAILED", text: `Nicht gesendet: ${e.issues[0]?.message ?? "Angaben unvollständig."}` };
  console.error("[bulk-send]", describeError(e));
  return { code: "INTERNAL", text: "Versand fehlgeschlagen. Bitte im Verlauf der Rechnung nachsehen." };
}

export async function sendInvoicesBulk(orgId: string, raw: unknown, opts: BulkSendOptions): Promise<{ items: BulkSendItemResult[] }> {
  const input = bulkSendSchema.parse(raw);
  const unique = [...new Map(input.items.map((i) => [i.id, i])).values()];
  if (!(await loadMailSettings(orgId))) throw new MailNotConfiguredError();
  const numbers = new Map(
    (await dbInternal.invoice.findMany({ where: { orgId, id: { in: unique.map((i) => i.id) } }, select: { id: true, number: true } })).map((i) => [i.id, i.number]),
  );
  const items: BulkSendItemResult[] = [];
  for (const item of unique) {
    const base = { id: item.id, number: numbers.get(item.id) ?? null };
    try {
      items.push({ ...base, ...(await sendOne(orgId, item, opts)) });
    } catch (e) {
      items.push({ ...base, ok: false, to: null, ...classify(e) });
    }
  }
  return { items };
}
