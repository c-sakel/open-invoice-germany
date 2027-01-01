/**
 * Auswertungen per E-Mail an die Steuerberatung: Vorschau (Empfänger, Betreff, Text, Dateien) und Versand mit demselben
 * Mailweg und Protokoll wie Belege (EmailLog QUEUED, dann SENT oder FAILED, `docType` REPORT).
 *
 * - Empfänger ist immer die gespeicherte Adresse, nie eine Eingabe des Aufrufs. Ohne Adresse kein Versand.
 * - Umsatzsteuer und ZM haben eigene Zeiträume (Monat oder Quartal laut Einstellung): mit gehen alle, die im gewählten
 *   Zeitraum enden. Endet keiner, steht der Grund in der Vorschau. EÜR und Salden gelten immer für das ganze Jahr.
 * - Lässt sich eine gewählte Datei nicht erstellen, geht von Hand nichts hinaus (fester Text, welche es ist).
 */
import { createHash } from "node:crypto";
import { dbInternal } from "@/lib/db";
import { lockOrganization } from "@/lib/db-lock";
import { berlinDateKey, berlinMidnight } from "@/lib/berlin-time";
import { MAX_EMAIL_ATTACHMENTS_TOTAL_BYTES } from "@/lib/attachments/mime";
import type { Attachment } from "@/domain/email/attachments";
import type { MailProvider } from "@/lib/mail/provider";
import { createSmtpProvider } from "@/lib/mail/smtp";
import { RateLimitError } from "@/lib/rate-limit";
import { createQueuedEmailLog, finishEmailLog } from "@/domain/email/email-log";
import { withHtmlPart } from "@/domain/email/html-part";
import { loadMailSettings, MailNotConfiguredError } from "@/domain/email/settings";
import { advisorSendSchema, type AdvisorSendInput } from "@/schemas/advisor-report";
import { AccountingError, ACCOUNTING_ERROR_MESSAGES } from "../../errors";
import { readFiscalYearVat } from "../../fiscal-year";
import { getAccountingSettings } from "../../settings";
import { periodMonths, resultPeriodLabel, type ResultPeriod } from "../bwa/period";
import { buildReportFile, type ReportFileRequest } from "../files/build";
import { REPORT_FILE_LABEL, type SendableKind } from "../files/kinds";
import { getAdvisorSettings } from "./settings";

export const REPORT_MAIL_DOC_TYPE = "REPORT";
/** Höchstens so viele Sendungen je Firma und Stunde (Schutz vor Doppelklick und Mailflut). */
export const REPORT_MAIL_MAX_PER_HOUR = 10;
const HOUR_MS = 3_600_000;

/** Fehler des Versands mit festem, anzeigbarem Text. */
export class AdvisorSendError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AdvisorSendError";
  }
}

export interface AdvisorFilePlan {
  kind: SendableKind;
  /** „BWA, Dezember 2026“. */
  label: string;
  request: Omit<ReportFileRequest, "format">;
}

export interface AdvisorPlan {
  files: AdvisorFilePlan[];
  /** Gewählte Auswertungen, die es für diesen Zeitraum nicht gibt, mit Grund. */
  missing: { kind: SendableKind; label: string; reason: string }[];
}

/** Meldezeiträume (Monat oder Quartal), die im Zeitraum enden. */
export function taxPeriodsWithin(unit: "MONTH" | "QUARTER", period: ResultPeriod): string[] {
  const { from, to } = periodMonths(period);
  if (unit === "MONTH") return Array.from({ length: to - from + 1 }, (_, i) => String(from + i).padStart(2, "0"));
  return [1, 2, 3, 4].filter((q) => q * 3 >= from && q * 3 <= to).map((q) => `Q${q}`);
}

/** Welche Dateien für Auswahl und Zeitraum mitgehen; rechnet noch keinen Bericht. */
export async function planAdvisorFiles(orgId: string, input: { kinds: readonly SendableKind[]; year: number; period: ResultPeriod }, now: Date): Promise<AdvisorPlan> {
  const { year, period } = input;
  const settings = await getAccountingSettings(orgId);
  const accounting = settings.setupCompletedAt !== null && settings.enabled;
  const plan: AdvisorPlan = { files: [], missing: [] };
  const add = (kind: SendableKind, when: string, request: Omit<ReportFileRequest, "format" | "kind">): void => void plan.files.push({ kind, label: `${REPORT_FILE_LABEL[kind]}, ${when}`, request: { kind, ...request } });
  const miss = (kind: SendableKind, reason: string): void => void plan.missing.push({ kind, label: REPORT_FILE_LABEL[kind], reason });
  const tax = (kind: "umsatzsteuer" | "zm", unit: "MONTH" | "QUARTER"): void => {
    const periods = taxPeriodsWithin(unit, period);
    if (periods.length === 0) miss(kind, "In diesem Zeitraum endet kein Quartal.");
    for (const p of periods) add(kind, resultPeriodLabel(p, year), { year, period: p });
  };
  for (const kind of input.kinds) {
    if (kind === "offene-posten") {
      // Stand am Ende des Zeitraums, bei laufendem Zeitraum heute.
      const end = new Date(berlinMidnight(year, periodMonths(period).to + 1, 1).getTime() - 1);
      const asOf = berlinDateKey(end < now ? end : now);
      add(kind, `Stand ${asOf.slice(8, 10)}.${asOf.slice(5, 7)}.${asOf.slice(0, 4)}`, { year, asOf });
    } else if (!accounting) miss(kind, "Dafür muss die Buchhaltung eingeschaltet sein.");
    else if (kind === "bwa" || kind === "guv") add(kind, resultPeriodLabel(period, year), { year, period });
    else if (kind === "euer" || kind === "salden") add(kind, `Jahr ${year}`, { year });
    else if (kind === "zm") {
      if (settings.zmPeriod === null) miss(kind, "Es ist noch kein Meldezeitraum festgelegt.");
      else tax(kind, settings.zmPeriod);
    } else {
      let unit: "MONTH" | "QUARTER" | "NONE";
      try {
        unit = (await readFiscalYearVat(dbInternal, orgId, year)).vatPeriod;
      } catch (e) {
        if (!(e instanceof AccountingError)) throw e;
        miss(kind, ACCOUNTING_ERROR_MESSAGES[e.code]);
        continue;
      }
      if (unit === "NONE") miss(kind, "Du gibst keine Voranmeldung ab.");
      else tax(kind, unit);
    }
  }
  return plan;
}

/** Vorbelegung von Betreff und Text. */
export function advisorMailText(company: string, plan: AdvisorPlan, period: ResultPeriod, year: number): { subject: string; text: string } {
  const when = resultPeriodLabel(period, year);
  return {
    subject: `Auswertungen ${when}, ${company}`.slice(0, 200),
    text: ["Guten Tag,", "", `anbei die Auswertungen für ${period === "YEAR" ? `das ${when}` : period.startsWith("Q") ? `das ${when}` : when}:`, ...plan.files.map((f) => `- ${f.label}`), "", "Die Zahlen sind vorläufig. Bei Fragen melden Sie sich gern.", "", "Freundliche Grüße", company].join("\n"),
  };
}

export interface AdvisorSendResult {
  logId: string;
  status: "SENT" | "FAILED";
  to: string;
  files: string[];
  error?: string;
}

export interface AdvisorSendOptions {
  actor: string;
  provider?: MailProvider;
  now?: Date;
}

async function buildAttachments(orgId: string, plan: AdvisorPlan, includeCsv: boolean, now: Date): Promise<Attachment[]> {
  const out: Attachment[] = [];
  for (const f of plan.files) {
    try {
      for (const format of includeCsv ? (["pdf", "csv"] as const) : (["pdf"] as const)) {
        const file = await buildReportFile(orgId, { ...f.request, format }, { now });
        out.push({ filename: file.filename, contentType: file.contentType, content: file.content });
      }
    } catch (e) {
      if (e instanceof AccountingError) throw new AdvisorSendError(`„${f.label}“ lässt sich nicht erstellen: ${ACCOUNTING_ERROR_MESSAGES[e.code]}`);
      throw e;
    }
  }
  return out;
}

export async function sendAdvisorReports(orgId: string, raw: AdvisorSendInput, opts: AdvisorSendOptions): Promise<AdvisorSendResult> {
  const v = advisorSendSchema.parse(raw);
  const now = opts.now ?? new Date();
  const to = (await getAdvisorSettings(orgId)).email;
  if (to === null) throw new AdvisorSendError("Es ist noch keine E-Mail-Adresse der Steuerberatung hinterlegt.");
  const mailSettings = await loadMailSettings(orgId);
  if (!mailSettings) throw new MailNotConfiguredError();

  const plan = await planAdvisorFiles(orgId, v, now);
  if (plan.files.length === 0) throw new AdvisorSendError("Für diesen Zeitraum gibt es keine der gewählten Auswertungen.");
  const attachments = await buildAttachments(orgId, plan, v.includeCsv, now);
  const bytes = attachments.reduce((s, a) => s + a.content.length, 0);
  if (bytes > MAX_EMAIL_ATTACHMENTS_TOTAL_BYTES) throw new AdvisorSendError("Die Dateien sind zusammen zu groß für eine E-Mail. Wähle weniger Auswertungen oder einen kürzeren Zeitraum.");

  const provider = opts.provider ?? createSmtpProvider(mailSettings);
  const docId = `${v.year}-${v.period}`;
  const subject = v.subject.replace(/\s+/g, " ");
  const attachmentsMeta = attachments.map((a) => ({ filename: a.filename, size: a.content.length, sha256: createHash("sha256").update(a.content).digest("hex") }));
  // Grenze je Stunde und Protokollzeile unter einer Sperre, damit zwei Klicks sie nicht überschreiten.
  const log = await dbInternal.$transaction(async (tx) => {
    await lockOrganization(tx, orgId);
    const recent = await tx.emailLog.findMany({ where: { orgId, docType: REPORT_MAIL_DOC_TYPE, createdAt: { gte: new Date(Date.now() - HOUR_MS) } }, orderBy: { createdAt: "asc" }, select: { createdAt: true }, take: REPORT_MAIL_MAX_PER_HOUR });
    if (recent.length >= REPORT_MAIL_MAX_PER_HOUR) throw new RateLimitError(Math.max(recent[0].createdAt.getTime() + HOUR_MS - Date.now(), 1000));
    return createQueuedEmailLog({ orgId, docType: REPORT_MAIL_DOC_TYPE, docId, fromEmail: mailSettings.fromEmail, replyTo: mailSettings.replyTo ?? null, to: [to], cc: [], bcc: [], subject, bodySnapshot: v.text, attachmentsJson: JSON.stringify(attachmentsMeta), sentByUserId: opts.actor }, tx);
  });

  let status: "SENT" | "FAILED" = "SENT";
  let providerId: string | null = null;
  let error: string | undefined;
  let htmlSha256: string | undefined;
  try {
    const mail = await withHtmlPart(orgId, mailSettings, { from: { name: mailSettings.fromName, address: mailSettings.fromEmail }, to: [to], cc: [], bcc: [], replyTo: mailSettings.replyTo ?? undefined, subject, text: v.text, attachments }, { lang: "de" });
    if (mail.html !== undefined) htmlSha256 = createHash("sha256").update(mail.html).digest("hex");
    providerId = (await provider.send(mail)).providerId;
  } catch (e) {
    status = "FAILED";
    error = e instanceof Error ? e.message.slice(0, 500) : "Unbekannter Fehler";
  }
  await finishEmailLog({ orgId, logId: log.id, status, providerId, error: error ?? null, actor: opts.actor, docType: REPORT_MAIL_DOC_TYPE, docId, docNumber: null, to: [to], cc: [], bcc: [], subject, attachmentsMeta, htmlSha256, at: now });
  return { logId: log.id, status, to, files: attachments.map((a) => a.filename), error };
}

export interface SentReportMail {
  id: string;
  to: string;
  subject: string;
  status: string;
  at: Date;
  fileCount: number;
}

/** Zuletzt gesendete Auswertungen, neueste zuerst. */
export async function listSentReports(orgId: string, take = 10): Promise<SentReportMail[]> {
  const rows = await dbInternal.emailLog.findMany({ where: { orgId, docType: REPORT_MAIL_DOC_TYPE }, orderBy: { createdAt: "desc" }, take, select: { id: true, toJson: true, subject: true, status: true, sentAt: true, createdAt: true, attachmentsJson: true } });
  const list = (json: string): unknown[] => {
    try {
      const v: unknown = JSON.parse(json);
      return Array.isArray(v) ? v : [];
    } catch {
      return [];
    }
  };
  return rows.map((r) => ({ id: r.id, to: list(r.toJson).join(", "), subject: r.subject, status: r.status, at: r.sentAt ?? r.createdAt, fileCount: list(r.attachmentsJson).length }));
}
