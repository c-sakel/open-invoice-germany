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
import { runExtractionJob } from "@/domain/incoming/extract/job";
import { runBankFetchJob } from "@/domain/bank-fetch/job";
import { runAccountingJob } from "@/domain/accounting/posting/runner";
import { runAutoBookJob } from "@/domain/accounting/bank/rule-run";
import type { SchedulerJob } from "./runner";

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
  accounting: async (now) => {
    const result = await runAccountingJob(now);
    const autoBook = await runAutoBookJob(now);
    return { ...result, autoBook };
  },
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
  cleanup: async (now) => {
    const result = await runCleanupJob(now);
    return { ...result };
  },
};
