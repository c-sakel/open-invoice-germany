/**
 * Automatischer Monatsversand an die Steuerberatung (Scheduler-Job `reports`), nur für Firmen mit ausdrücklich
 * eingeschalteter Automatik. Ab dem gewählten Tag geht der Vormonat einmal hinaus.
 *
 * - Höchstens ein Versuch je Monat: der Monat wird VOR dem Versand belegt (bedingtes Update). Ein Abbruch kann also eine
 *   Sendung verlieren, aber nie doppelt senden.
 * - Ein Fehlschlag meldet sich als Benachrichtigung mit Weg zum Senden von Hand; es gibt keinen stillen zweiten Versuch.
 */
import { dbInternal } from "@/lib/db";
import { berlinParts } from "@/lib/berlin-time";
import { describeError } from "@/lib/safe-error";
import type { MailProvider } from "@/lib/mail/provider";
import { createNotification } from "@/domain/notifications/create";
import { MailNotConfiguredError } from "@/domain/email/settings";
import { resultPeriodLabel } from "../bwa/period";
import { AdvisorSendError, planAdvisorFiles, sendAdvisorReports } from "./send";
import { advisorMailText } from "./mail-text";
import { getAdvisorSettings, previousMonthKey } from "./settings";

export interface AdvisorJobResult {
  sent: number;
  failed: number;
}

export async function runAdvisorReportJob(now: Date, opts: { provider?: MailProvider } = {}): Promise<AdvisorJobResult> {
  const target = previousMonthKey(now);
  const { day } = berlinParts(now);
  const due = await dbInternal.advisorReportSettings.findMany({
    where: { autoEnabled: true, autoDay: { lte: day }, OR: [{ lastAutoPeriod: null }, { lastAutoPeriod: { not: target } }] },
    select: { id: true, orgId: true },
    orderBy: { id: "asc" },
  });
  const result: AdvisorJobResult = { sent: 0, failed: 0 };
  for (const row of due) {
    const claimed = await dbInternal.advisorReportSettings.updateMany({
      where: { id: row.id, autoEnabled: true, OR: [{ lastAutoPeriod: null }, { lastAutoPeriod: { not: target } }] },
      data: { lastAutoPeriod: target },
    });
    if (claimed.count === 0) continue;
    const reason = await sendFor(row.orgId, target, now, opts.provider);
    if (reason === null) {
      result.sent += 1;
      continue;
    }
    result.failed += 1;
    const [year, month] = target.split("-");
    await createNotification({
      orgId: row.orgId,
      type: "ADVISOR_REPORT_FAILED",
      title: "Auswertungen nicht an die Steuerberatung gesendet",
      body: `${resultPeriodLabel(month, Number(year))}: ${reason} Du kannst sie von Hand senden.`,
      link: `/buchhaltung/auswertungen/senden?year=${year}&period=${month}`,
      dedupeKey: `ADVISOR_REPORT_FAILED:${target}`,
      at: now,
    });
  }
  return result;
}

/** null = gesendet, sonst der Grund als fester Text. */
async function sendFor(orgId: string, target: string, now: Date, provider: MailProvider | undefined): Promise<string | null> {
  const [y, period] = target.split("-");
  const year = Number(y);
  try {
    const s = await getAdvisorSettings(orgId);
    const plan = await planAdvisorFiles(orgId, { kinds: s.kinds, year, period }, now);
    const org = await dbInternal.organization.findUniqueOrThrow({ where: { id: orgId }, select: { legalName: true } });
    const r = await sendAdvisorReports(orgId, { kinds: s.kinds, year, period, includeCsv: s.includeCsv, ...advisorMailText(org.legalName, plan.files, period, year) }, { actor: "scheduler", now, provider });
    return r.status === "SENT" ? null : "Der Mailserver hat die E-Mail nicht angenommen.";
  } catch (e) {
    if (e instanceof AdvisorSendError || e instanceof MailNotConfiguredError) return e.message.endsWith(".") ? e.message : `${e.message}.`;
    console.error("Auswertungen an Steuerberatung:", describeError(e));
    return "Es gab einen Fehler, Details stehen im Serverprotokoll.";
  }
}
