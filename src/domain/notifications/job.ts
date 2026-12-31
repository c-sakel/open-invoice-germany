/**
 * Scheduler-Job `notifications` (Phase 8b, Task 3) — registriert in
 * `src/domain/scheduler/jobs.ts` (Reihenfolge recurring -> dunning -> notifications,
 * Task-3-Facts). Erzeugt je Organisation Kandidaten-Benachrichtigungen (faellig/
 * ueberfaellig/Mahnstufe/Angebot laeuft ab) und versendet — wenn `emailDigest` aktiv ist
 * und seit `lastDigestAt` ungelesene Benachrichtigungen bestehen — eine taegliche
 * Sammel-Mail ueber den konfigurierten `MailProvider`.
 *
 * Dieselben mahnbaren Typen/Status wie `dunning/auto.ts` (DUNNABLE_TYPES/-STATUSES) —
 * kein zweites, abweichendes Kandidaten-Set.
 */
import { processIncomingDue } from "@/domain/incoming/due-notify";
import { processExpenses } from "@/domain/expense/notify";
import { dbInternal } from "@/lib/db";
import { runWatchdog } from "@/domain/system/watchdog";
import { createNotification } from "@/domain/notifications/create";
import { sendAlarmMailIfDue } from "@/domain/notifications/alarm-mail";
import { loadNotificationSettings, markDigestSent, type NotificationType } from "@/domain/notifications/settings";
import { DUNNABLE_TYPES } from "@/domain/dunning/create";
import { dunningScheduleFor, latestDunning, reachedStageIds } from "@/domain/dunning/schedule";
import { loadDunningSettings } from "@/domain/dunning/settings";
import { openAmountCents } from "@/domain/invoice/amounts";
import { loadMailSettings } from "@/domain/email/settings";
import { createSmtpProvider } from "@/lib/mail/smtp";
import type { MailProvider } from "@/lib/mail/provider";
import { loadBrand } from "@/domain/settings/brand";
import { withHtmlPart } from "@/domain/email/html-part";
import { checkOssNotifications } from "@/domain/reporting/oss-notify";
import { checkBaseRateNotifications } from "@/domain/dunning/base-rate-notify";
import { checkKuNotifications } from "@/domain/reporting/ku-notify";
import { pendingSupplements } from "@/domain/accounting/datev/run";
import { datevStatus } from "@/domain/export/datev/late";
import { berlinDateKey, berlinDayStart } from "@/lib/berlin-time";
import { calendarDay } from "@/lib/date-only";
import { countMissingReceipts } from "@/domain/accounting/bank/receipts";
import { RECEIPT_MISSING_NOTIFY_DAYS } from "@/domain/accounting/constants";
import { checkCustomerReminders } from "@/domain/customer/notes";
import { checkTaskReminders } from "@/domain/task/tasks";
import { checkReportDueNotifications } from "@/domain/accounting/report/vat/due-notify";

const DUNNABLE_STATUSES = new Set(["FINALIZED", "SENT", "PARTIALLY_PAID"]);
const QUOTE_EXPIRING_WINDOW_DAYS = 3;
const DAY_MS = 24 * 60 * 60 * 1000;

export interface RunNotificationsJobOptions {
  provider?: MailProvider;
  orgId?: string;
}

export interface RunNotificationsJobResult {
  orgs: number;
  created: number;
  byType: Record<string, number>;
  digestsSent: string[];
  errors: { orgId: string; message: string }[];
}

function bump(byType: Record<string, number>, type: NotificationType): void {
  byType[type] = (byType[type] ?? 0) + 1;
}

async function processDueAndOverdue(orgId: string, now: Date, enabled: Set<NotificationType>, byType: Record<string, number>): Promise<void> {
  if (!enabled.has("INVOICE_DUE_TODAY") && !enabled.has("INVOICE_OVERDUE")) return;

  const candidates = await dbInternal.invoice.findMany({
    where: { orgId, status: { in: [...DUNNABLE_STATUSES] }, dueDate: { not: null } },
    select: { id: true, number: true, dueDate: true, grossTotalCents: true, paidAmountCents: true, payableCents: true },
  });

  const today = calendarDay(now);
  for (const inv of candidates) {
    if (!inv.dueDate) continue;
    if (openAmountCents(inv) <= 0) continue;
    const due = calendarDay(inv.dueDate);

    if (enabled.has("INVOICE_DUE_TODAY") && due === today) {
      const res = await createNotification({
        orgId,
        type: "INVOICE_DUE_TODAY",
        title: `Rechnung ${inv.number ?? inv.id} heute faellig`,
        link: `/rechnungen/${inv.id}`,
        entityType: "INVOICE",
        entityId: inv.id,
        dedupeKey: `INVOICE_DUE_TODAY:${inv.id}`,
        at: now,
      });
      if (res) bump(byType, "INVOICE_DUE_TODAY");
    }

    // Ruling (Task-3-Facts): dedupeKey OHNE Datum — nur einmal je Rechnung ueber die
    // gesamte Laufzeit, nicht taeglich neu.
    if (enabled.has("INVOICE_OVERDUE") && due < today) {
      const res = await createNotification({
        orgId,
        type: "INVOICE_OVERDUE",
        title: `Rechnung ${inv.number ?? inv.id} ueberfaellig`,
        link: `/rechnungen/${inv.id}`,
        entityType: "INVOICE",
        entityId: inv.id,
        dedupeKey: `INVOICE_OVERDUE:${inv.id}`,
        at: now,
      });
      if (res) bump(byType, "INVOICE_OVERDUE");
    }
  }
}

async function processDunningStages(orgId: string, now: Date, enabled: Set<NotificationType>, byType: Record<string, number>): Promise<void> {
  if (!enabled.has("DUNNING_STAGE_REACHED")) return;

  const settings = await loadDunningSettings(orgId);
  const stages = await dbInternal.dunningStage.findMany({ where: { orgId }, select: { id: true, order: true, enabled: true, daysAfterDue: true } });

  const candidates = await dbInternal.invoice.findMany({
    where: { orgId, type: { in: Array.from(DUNNABLE_TYPES) }, status: { in: [...DUNNABLE_STATUSES] }, dunningState: { not: "STOPPED" } },
    select: {
      id: true,
      number: true,
      dueDate: true,
      issueDate: true,
      grossTotalCents: true,
      paidAmountCents: true,
      payableCents: true,
      dunnings: { select: { createdAt: true, dueDate: true, sentAt: true, level: true, stageId: true, stage: { select: { order: true } } } },
    },
  });

  for (const inv of candidates) {
    if (openAmountCents(inv) <= 0) continue;
    const dueDate = inv.dueDate ?? inv.issueDate;
    const last = latestDunning(inv.dunnings);
    const lastOrder = last ? (last.stage?.order ?? last.level) : null;
    const schedule = dunningScheduleFor({
      invoiceDueDate: dueDate,
      lastDunning: last ? { order: lastOrder!, dueDate: last.dueDate, sentAt: last.sentAt } : null,
      stages,
      reachedStageIds: reachedStageIds(inv.dunnings),
      gracePeriodDays: settings.gracePeriodDays,
      now,
    });
    if (!schedule.isDue || !schedule.nextStage) continue;

    const res = await createNotification({
      orgId,
      type: "DUNNING_STAGE_REACHED",
      title: `Mahnstufe faellig fuer Rechnung ${inv.number ?? inv.id}`,
      link: `/rechnungen/${inv.id}`,
      entityType: "INVOICE",
      entityId: inv.id,
      dedupeKey: `DUNNING_STAGE_REACHED:${inv.id}:${schedule.nextStage.order}`,
      at: now,
    });
    if (res) bump(byType, "DUNNING_STAGE_REACHED");
  }
}

async function processQuoteExpiring(orgId: string, now: Date, enabled: Set<NotificationType>, byType: Record<string, number>): Promise<void> {
  if (!enabled.has("QUOTE_EXPIRING")) return;

  const windowEnd = new Date(now.getTime() + QUOTE_EXPIRING_WINDOW_DAYS * DAY_MS);
  const candidates = await dbInternal.quote.findMany({
    where: { orgId, status: { in: ["DRAFT", "SENT"] }, validUntil: { not: null, gte: berlinDayStart(now), lte: windowEnd } },
    select: { id: true, number: true, validUntil: true },
  });

  for (const q of candidates) {
    const res = await createNotification({
      orgId,
      type: "QUOTE_EXPIRING",
      title: `Angebot ${q.number ?? q.id} laeuft bald ab`,
      link: `/dokumente/${q.id}`,
      entityType: "QUOTE",
      entityId: q.id,
      dedupeKey: `QUOTE_EXPIRING:${q.id}`,
      at: now,
    });
    if (res) bump(byType, "QUOTE_EXPIRING");
  }
}

async function processOssThreshold(orgId: string, now: Date, enabled: Set<NotificationType>, byType: Record<string, number>): Promise<void> {
  if (!enabled.has("OSS_THRESHOLD")) return;
  const created = await checkOssNotifications(orgId, now);
  if (created > 0) byType.OSS_THRESHOLD = (byType.OSS_THRESHOLD ?? 0) + created;
}

async function processKuThreshold(orgId: string, now: Date, enabled: Set<NotificationType>, byType: Record<string, number>): Promise<void> {
  if (!enabled.has("KU_THRESHOLD")) return;
  const created = await checkKuNotifications(orgId, now);
  if (created > 0) byType.KU_THRESHOLD = (byType.KU_THRESHOLD ?? 0) + created;
}

/** Nachtraege in bereits exportierten DATEV-Monaten: je Weg zur Kanzlei eine Meldung je Berliner Tag, solange welche offen sind. */
export async function processDatevLateItems(orgId: string, now: Date, enabled: Set<NotificationType>, byType: Record<string, number>): Promise<void> {
  if (!enabled.has("DATEV_LATE_ITEMS")) return;
  const status = await datevStatus(orgId, now);
  // Mit Buchhaltung: Nachbuchungen in Monate, die schon mit einem Stapel aus dem Journal übergeben sind; der bisherige Export
  // meldet daneben nur noch Vorgaenge vor dem Buchfuehrungsbeginn.
  const sources = [
    { late: status.pendingLate, link: "/einstellungen/datev", key: status.replacedByJournal ? "late-vor-beginn" : "late" },
    ...(status.replacedByJournal ? [{ late: await pendingSupplements(orgId), link: "/buchhaltung/datev", key: "late" }] : []),
  ];
  for (const { late, link, key } of sources) {
    const total = late.reduce((s, p) => s + p.count, 0);
    if (total === 0) continue;
    const res = await createNotification({
      orgId,
      type: "DATEV_LATE_ITEMS",
      title: `${total} Buchungen in bereits exportierten Monaten (${late.map((p) => p.month).join(", ")}) — Nachtrag exportieren`,
      link,
      entityType: "DATEV",
      entityId: orgId,
      dedupeKey: `datev:${key}:${berlinDateKey(now)}`,
      at: now,
    });
    if (res) bump(byType, "DATEV_LATE_ITEMS");
  }
}

/**
 * Belege fehlen: höchstens eine Meldung je Berliner Tag mit der Anzahl der Bank- und Kassenbuchungen mit Belegpflicht ohne
 * Beleg, die mindestens `RECEIPT_MISSING_NOTIFY_DAYS` Tage zurückliegen. Nie Beträge oder Namen.
 */
export async function processReceiptMissing(orgId: string, now: Date, enabled: Set<NotificationType>, byType: Record<string, number>): Promise<void> {
  if (!enabled.has("RECEIPT_MISSING")) return;
  const total = await countMissingReceipts(orgId, RECEIPT_MISSING_NOTIFY_DAYS, now);
  if (total === 0) return;
  const res = await createNotification({
    orgId,
    type: "RECEIPT_MISSING",
    title: `${total} ${total === 1 ? "Buchung" : "Buchungen"} ohne Beleg seit mindestens ${RECEIPT_MISSING_NOTIFY_DAYS} Tagen`,
    link: "/buchhaltung/belege-fehlen",
    entityType: "RECEIPT_MISSING",
    entityId: orgId,
    dedupeKey: `RECEIPT_MISSING:${berlinDateKey(now)}`,
    at: now,
  });
  if (res) bump(byType, "RECEIPT_MISSING");
}

async function sendDigestIfDue(orgId: string, now: Date, provider: MailProvider | undefined, result: RunNotificationsJobResult): Promise<void> {
  const settings = await loadNotificationSettings(orgId);
  if (!settings.emailDigest) return;

  const unread = await dbInternal.notification.findMany({
    where: { orgId, readAt: null, ...(settings.lastDigestAt ? { createdAt: { gt: settings.lastDigestAt } } : {}) },
    orderBy: { createdAt: "asc" },
    take: 100,
  });
  if (unread.length === 0) return;

  try {
    const mailSettings = await loadMailSettings(orgId);
    if (!mailSettings) return;
    const org = await dbInternal.organization.findUnique({ where: { id: orgId }, select: { email: true } });
    const to = org?.email || mailSettings.fromEmail;
    const prov = provider ?? createSmtpProvider(mailSettings);
    const brand = await loadBrand(orgId);

    const lines = unread.map((n) => `- ${n.title}${n.body ? `: ${n.body}` : ""}`);
    await prov.send(
      await withHtmlPart(orgId, mailSettings, {
        from: { name: mailSettings.fromName, address: mailSettings.fromEmail },
        to: [to],
        cc: [],
        bcc: [],
        replyTo: mailSettings.replyTo ?? undefined,
        subject: `Tagesuebersicht ${brand.appName}`,
        text: `${unread.length} neue Benachrichtigung(en):\n\n${lines.join("\n")}`,
        attachments: [],
      }),
    );
    await markDigestSent(orgId, now);
    result.digestsSent.push(orgId);
  } catch (e) {
    result.errors.push({ orgId, message: e instanceof Error ? e.message : String(e) });
  }
}

export async function runNotificationsJob(now: Date = new Date(), opts: RunNotificationsJobOptions = {}): Promise<RunNotificationsJobResult> {
  const result: RunNotificationsJobResult = { orgs: 0, created: 0, byType: {}, digestsSent: [], errors: [] };

  const orgs = opts.orgId
    ? [{ id: opts.orgId }]
    : await dbInternal.organization.findMany({ select: { id: true }, orderBy: { createdAt: "asc" } });

  for (const org of orgs) {
    result.orgs += 1;
    try {
      const settings = await loadNotificationSettings(org.id);
      const enabled = new Set(settings.enabledTypes);

      await processDueAndOverdue(org.id, now, enabled, result.byType);
      await processDunningStages(org.id, now, enabled, result.byType);
      await processQuoteExpiring(org.id, now, enabled, result.byType);
      await processOssThreshold(org.id, now, enabled, result.byType);
      await processKuThreshold(org.id, now, enabled, result.byType);
      try {
        await processDatevLateItems(org.id, now, enabled, result.byType);
      } catch (e) {
        result.errors.push({ orgId: org.id, message: `DATEV-Nachtraege: ${e instanceof Error ? e.message : String(e)}` });
      }
      try {
        await processReceiptMissing(org.id, now, enabled, result.byType);
      } catch (e) {
        result.errors.push({ orgId: org.id, message: `Belege fehlen: ${e instanceof Error ? e.name : "Fehler"}` });
      }
      try {
        const created = await checkBaseRateNotifications(org.id, now);
        if (created > 0) result.byType.BASE_RATE_MISSING = (result.byType.BASE_RATE_MISSING ?? 0) + created;
      } catch (e) {
        result.errors.push({ orgId: org.id, message: `Basiszinssatz: ${e instanceof Error ? e.message : String(e)}` });
      }
      try {
        const due = await checkReportDueNotifications(org.id, now, enabled);
        if (due.VAT_RETURN_DUE > 0) result.byType.VAT_RETURN_DUE = (result.byType.VAT_RETURN_DUE ?? 0) + due.VAT_RETURN_DUE;
        if (due.ZM_DUE > 0) result.byType.ZM_DUE = (result.byType.ZM_DUE ?? 0) + due.ZM_DUE;
      } catch (e) {
        result.errors.push({ orgId: org.id, message: `Meldefristen: ${e instanceof Error ? e.name : "Fehler"}` });
      }
      try {
        await processIncomingDue(org.id, now, enabled, result.byType);
      } catch (e) {
        result.errors.push({ orgId: org.id, message: `Eingangsrechnungen: ${e instanceof Error ? e.message : String(e)}` });
      }
      try {
        await processExpenses(org.id, now, enabled, result.byType);
      } catch (e) {
        result.errors.push({ orgId: org.id, message: `Regelmaessige Ausgaben: ${e instanceof Error ? e.name : "Fehler"}` });
      }
      try {
        const reminders = await checkCustomerReminders(org.id, now);
        if (reminders > 0) result.byType.CUSTOMER_REMINDER = reminders + (result.byType.CUSTOMER_REMINDER ?? 0);
      } catch (e) {
        result.errors.push({ orgId: org.id, message: `Kundennotizen: ${e instanceof Error ? e.name : "Fehler"}` });
      }
      try {
        const tasks = enabled.has("TASK_DUE") ? await checkTaskReminders(org.id, now) : 0;
        if (tasks > 0) result.byType.TASK_DUE = tasks + (result.byType.TASK_DUE ?? 0);
      } catch (e) {
        result.errors.push({ orgId: org.id, message: `Aufgaben: ${e instanceof Error ? e.name : "Fehler"}` });
      }
      try {
        await sendAlarmMailIfDue(org.id, now, opts.provider);
      } catch (e) {
        result.errors.push({ orgId: org.id, message: `Alarm-Mail: ${e instanceof Error ? e.name : "Fehler"}` });
      }
      await sendDigestIfDue(org.id, now, opts.provider, result);
    } catch (e) {
      result.errors.push({ orgId: org.id, message: e instanceof Error ? e.message : String(e) });
    }
  }

  if (!opts.orgId) {
    // Instanzweiter Waechter, einmal je Lauf (nicht je Organisation).
    try {
      await runWatchdog(now);
    } catch (e) {
      result.errors.push({ orgId: "", message: `Waechter: ${e instanceof Error ? e.name : "Fehler"}` });
    }
  }

  result.created = Object.values(result.byType).reduce((s, n) => s + n, 0);
  return result;
}
