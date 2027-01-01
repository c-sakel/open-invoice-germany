/**
 * Job-Registry des Scheduler-Runners (Phase 6, Task 3) — bildet den Namen eines Jobs auf
 * die tatsaechlich auszufuehrende Domain-Funktion ab. `runner.ts` kennt nur die Namen und
 * die feste Reihenfolge, nicht die Implementierung — neue Jobs kommen ausschliesslich hier
 * dazu.
 */
import { runDueRecurring } from "@/domain/recurring/run";
import { runAutoSendJob } from "@/domain/recurring/auto-send";
import { runDunningJob } from "@/domain/dunning/auto";
import { runNotificationsJob } from "@/domain/notifications/job";
import { runWebhookDeliveries } from "@/domain/webhook/deliver";
import { runAuditJob } from "@/domain/audit/verify-chain";
import { runFxJob } from "@/domain/fx/job";
import { runCleanupJob } from "./cleanup";
import { pollPostalJobs } from "@/domain/postal/poll";
import { runArchiveJob } from "./archive-job";
import { processOnlinePaymentPolls } from "@/domain/online-payment/poll";
import { processPaymentRuleRuns } from "@/domain/payment-rule/execute";
import { runMailboxJob } from "@/domain/mailbox/job";
import { runPluginsJob } from "@/domain/plugin/job";
import { runExternalArchiveJob } from "@/domain/external-archive/run";
import { runShopsJob } from "@/domain/shop/run";
import { runExtractionJob } from "@/domain/incoming/extract/job";
import { runBankFetchJob } from "@/domain/bank-fetch/job";
import { runAccountingJob } from "@/domain/accounting/posting/runner";
import { runAutoCloseJob } from "@/domain/accounting/auto-close";
import { runControlsJob } from "@/domain/audit/controls/job";
import { runAutoBookJob } from "@/domain/accounting/bank/rule-run";
import { runAdvisorReportJob } from "@/domain/accounting/report/advisor/job";
import { describeError } from "@/lib/safe-error";
import type { SchedulerJob } from "./runner";

type JobStep = (now: Date) => Promise<Record<string, unknown>>;
type StepOutcome = { ok: true; value: Record<string, unknown> } | { ok: false; error: string };

async function settleStep(label: string, step: JobStep, now: Date): Promise<StepOutcome> {
  try {
    return { ok: true, value: await step(now) };
  } catch (e) {
    const d = describeError(e);
    console.error(`scheduler: ${label} fehlgeschlagen`, d);
    return { ok: false, error: `${d.name}${d.code !== undefined ? ` ${d.code}` : ""}${d.message !== undefined ? `: ${d.message}` : ""}` };
  }
}

/**
 * Job `accounting`: Buchungslauf, Autobuchung und das selbsttaetige Abschliessen vergangener Monate, voneinander isoliert — ein Fehler des einen verhindert den
 * anderen nicht. Schlägt einer fehl, endet der Job mit einem Fehler, dessen Text beide Ergebnisse nennt (Protokoll/Alarm).
 */
export async function runAccountingSteps(now: Date, posting: JobStep = runAccountingJob, autoBook: JobStep = async (n) => ({ ...(await runAutoBookJob(n)) }), autoClose: JobStep = async (n) => ({ ...(await runAutoCloseJob(n)) })): Promise<Record<string, unknown>> {
  const p = await settleStep("Buchungslauf", posting, now);
  const a = await settleStep("Autobuchung", autoBook, now);
  // Erst buchen, dann abschliessen: was im selben Lauf noch gebucht wurde, haelt den Monat nicht auf.
  const c = await settleStep("Monatsabschluss", autoClose, now);
  if (p.ok && a.ok && c.ok) return { ...p.value, autoBook: a.value, autoClose: c.value };
  const part = (label: string, o: StepOutcome) => (o.ok ? `${label} OK ${JSON.stringify(o.value)}` : `${label} FEHLER ${o.error}`);
  throw new Error([part("Buchungslauf", p), part("Autobuchung", a), ...(c.ok ? [] : [part("Monatsabschluss", c)])].join("; "));
}

export const jobs: Record<SchedulerJob, (now: Date) => Promise<Record<string, unknown>>> = {
  fx: (now) => runFxJob(now),
  recurring: async (now) => {
    const summaries = await runDueRecurring({ now });
    const generated = summaries.reduce((n, s) => n + s.emitted.length, 0);
    // Nicht "skipped": der Runner belegt diesen Schluessel fuer uebersprungene Jobs.
    const emptyPeriods = summaries.reduce((n, s) => n + s.skipped.length, 0);
    return { generated, emptyPeriods, abos: summaries };
  },
  "auto-send": async (now) => ({ ...(await runAutoSendJob(now)) }),
  dunning: async (now) => {
    const result = await runDunningJob(now);
    return { ...result };
  },
  postal: async (now) => {
    const result = await pollPostalJobs(now);
    return { ...result };
  },
  archive: async (now) => {
    const result = await runArchiveJob(now);
    return { ...result };
  },
  mailbox: async (now) => {
    const result = await runMailboxJob(now);
    return { ...result };
  },
  // Belegquellen (Plugins) vor dem Auslesen, damit neue Belege im selben Lauf ausgelesen werden.
  plugins: async (now) => ({ ...(await runPluginsJob(now)) }),
  // Onlineshops: Bestellungen lesen und Belege schreiben, vor dem Buchungslauf.
  shops: async (now) => ({ ...(await runShopsJob(now)) }),
  extraction: async (now) => {
    const result = await runExtractionJob(now);
    return { ...result };
  },
  "bank-fetch": async (now) => {
    const result = await runBankFetchJob(now);
    return { ...result };
  },
  "online-payments": async (now) => {
    const result = await processOnlinePaymentPolls({ now });
    return { ...result };
  },
  "payment-rules": async (now) => {
    const { skipped, ...rest } = await processPaymentRuleRuns({ now });
    // "skipped" ist im Runner fuer uebersprungene Jobs reserviert.
    return { ...rest, skippedRuns: skipped };
  },
  // Buchungslauf (Outbox -> Journal) nach den Zahlungsaktionen; uebergangene Aufgaben heissen skippedTasks.
  // Danach die Autobuchung der Bankregeln (Standard AUS; nur Firmen mit eingeschalteter Buchhaltung und Autoregel).
  accounting: (now) => runAccountingSteps(now),
  reports: async (now) => ({ ...(await runAdvisorReportJob(now)) }),
  notifications: async (now) => {
    const result = await runNotificationsJob(now);
    return { ...result };
  },
  webhooks: async (now) => {
    const result = await runWebhookDeliveries({ now });
    return { ...result };
  },
  audit: async (now) => {
    const result = await runAuditJob(now);
    return { ...result };
  },
  // Zweites Archiv (S3): neue Dateien und Auszuege ablegen, vorhandene nachsehen. Nach "audit", damit ein neuer Pruefstand gleich mitgeht.
  "external-archive": async (now) => runExternalArchiveJob(now),
  // Kontrollen: Stand fuer die Startseite, Monatsbericht, Meldung neuer Punkte.
  controls: async (now) => ({ ...(await runControlsJob(now)) }),
  cleanup: async (now) => {
    const result = await runCleanupJob(now);
    return { ...result };
  },
};
