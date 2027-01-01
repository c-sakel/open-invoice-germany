/**
 * One-Stop-Shop einstellen (nur Inhaber): Beginn und Voreinstellung speichern, fehlende Konten anlegen und wartende
 * Buchungsaufgaben freigeben. Gebuchte Rechnungen bleiben, wie sie sind.
 */
import type { Prisma } from "@/generated/prisma/client";
import { dbInternal } from "@/lib/db";
import { lockOrganization } from "@/lib/db-lock";
import { withChangeLogRetry } from "@/lib/chain-retry";
import { chunkIds } from "@/lib/id-filter";
import { berlinDateKey, berlinMidnight } from "@/lib/berlin-time";
import { InvalidOperationError, NotFoundError } from "@/domain/errors";
import { appendChangeLog } from "@/domain/audit";
import { logActivity } from "@/domain/activity/log";
import { chartRows, type ChartRow } from "@/domain/accounting/chart";
import { OSS_SYSTEM_KEYS } from "@/domain/accounting/chart/system-keys";
import { LEDGER_ACCOUNT_ENTITY } from "@/domain/accounting/clarify";
import type { PostingBlockedReason } from "@/domain/accounting/constants";
import { seedAccountsAndCategories } from "@/domain/accounting/seed";
import { ACCOUNTING_CHARTS, type AccountingChart, type LedgerKind } from "@/schemas/accounting";
import { ossDecisionSchema, ossSettingsSchema, type OssDecisionInput, type OssSettingsInput } from "@/schemas/oss";
import { loadOssConfig } from "./config";
import { loadOssSources } from "./source";
import { recordChanges, recordedTx } from "@/domain/audit/record";

type Tx = Prisma.TransactionClient;

/** Klärgründe, die ein neues Datum lösen kann; der Buchungslauf prüft jede Aufgabe danach neu. */
const RELEASE_ON_SAVE: readonly PostingBlockedReason[] = ["OSS_NOT_SET", "OSS_RATE_CHECK", "MISSING_TAX_ACCOUNT", "MISSING_MAPPING"];

export interface OssAccountGap {
  systemKey: string;
  number: number | null;
  name: string;
  kind: LedgerKind;
}

const ossRows = (chart: AccountingChart): ChartRow[] => chartRows(chart).filter((r) => r.systemKey !== undefined && OSS_SYSTEM_KEYS.includes(r.systemKey));

const gapsOf = (rows: readonly ChartRow[], have: ReadonlySet<string | null>): OssAccountGap[] =>
  rows.flatMap((r) => (r.systemKey === undefined || have.has(r.systemKey) ? [] : [{ systemKey: r.systemKey, number: r.number, name: r.name, kind: r.kind }]));

async function chartOf(db: Tx | typeof dbInternal, orgId: string): Promise<AccountingChart | null> {
  const s = await db.accountingSettings.findUnique({ where: { orgId }, select: { chart: true, setupCompletedAt: true } });
  return s?.setupCompletedAt ? (ACCOUNTING_CHARTS.find((c) => c === s.chart) ?? null) : null;
}

/** Konten des One-Stop-Shops, die nicht von selbst angelegt werden konnten (Nummer schon anders belegt). */
export async function missingOssAccounts(orgId: string): Promise<OssAccountGap[]> {
  const [config, chart] = await Promise.all([loadOssConfig(orgId), chartOf(dbInternal, orgId)]);
  if (config.since === null || chart === null) return [];
  const have = await dbInternal.ledgerAccount.findMany({ where: { orgId, systemKey: { in: [...OSS_SYSTEM_KEYS] } }, select: { systemKey: true } });
  return gapsOf(ossRows(chart), new Set(have.map((a) => a.systemKey)));
}

/**
 * Legt fehlende Konten und Kategorien an. Gibt es die Nummer schon als eigenes Konto derselben Art, wird dieses Konto verwendet;
 * bei anderer Kontoart bleibt es unberührt und die Lücke wird gemeldet.
 */
async function ensureOssAccounts(tx: Tx, orgId: string, chart: AccountingChart, actor: string, now: Date): Promise<OssAccountGap[]> {
  const rows = ossRows(chart);
  const before = await tx.ledgerAccount.findMany({ where: { orgId }, select: { id: true, number: true, kind: true, systemKey: true, euerKey: true, defaultTaxCode: true, archived: true } });
  const keys = new Set(before.map((a) => a.systemKey));
  const byNumber = new Map(before.map((a) => [a.number, a]));
  for (const r of rows) {
    if (r.systemKey === undefined || r.number === null || keys.has(r.systemKey)) continue;
    const own = byNumber.get(r.number);
    if (!own || own.systemKey !== null || own.kind !== r.kind || own.archived) continue;
    await tx.ledgerAccount.update({
      where: { id: own.id },
      data: { systemKey: r.systemKey, euerKey: own.euerKey ?? r.euerKey ?? null, defaultTaxCode: own.defaultTaxCode ?? r.defaultTaxCode ?? null },
      select: { id: true },
    });
    await appendChangeLog(tx, { orgId, entity: LEDGER_ACCOUNT_ENTITY, entityId: own.id, action: "UPDATE", actor, at: now, diff: { number: r.number, systemKey: r.systemKey, via: "OSS" } });
  }
  await seedAccountsAndCategories(tx, orgId, chart, [], rows);
  const after = await tx.ledgerAccount.findMany({ where: { orgId, systemKey: { in: [...OSS_SYSTEM_KEYS] } }, select: { id: true, number: true, name: true, kind: true, systemKey: true } });
  const known = new Set(before.map((a) => a.id));
  for (const a of after) {
    if (known.has(a.id)) continue;
    await appendChangeLog(tx, { orgId, entity: LEDGER_ACCOUNT_ENTITY, entityId: a.id, action: "CREATE", actor, at: now, diff: { number: a.number, name: a.name, kind: a.kind, systemKey: a.systemKey, via: "OSS" } });
  }
  return gapsOf(rows, new Set(after.map((a) => a.systemKey)));
}

async function release(tx: Tx, orgId: string, reasons: readonly PostingBlockedReason[]): Promise<number> {
  const r = await tx.postingTask.updateMany({
    where: { orgId, status: "BLOCKED", reasonCode: { in: [...reasons] } },
    data: { status: "PENDING", reasonCode: null, reasonText: null, retryAfter: null, attempts: 0 },
  });
  return r.count;
}

export interface OssSettingsResult {
  since: string | null;
  defaultKind: OssSettingsInput["defaultKind"];
  /** Wieder geöffnete Buchungsaufgaben. */
  released: number;
  missingAccounts: OssAccountGap[];
}

export async function saveOssSettings(orgId: string, raw: OssSettingsInput, actor: string, now: Date = new Date()): Promise<OssSettingsResult> {
  const input = ossSettingsSchema.parse(raw);
  return withChangeLogRetry(() =>
    dbInternal.$transaction(async (tx) => {
      await lockOrganization(tx, orgId);
      const before = await loadOssConfig(orgId, tx);
      const oldDay = before.since === null ? null : berlinDateKey(before.since);
      if (oldDay !== null && oldDay !== input.since && (await tx.ossReturn.count({ where: { orgId } })) > 0) {
        throw new InvalidOperationError("Du hast schon eine OSS-Meldung als abgegeben markiert. Das Datum lässt sich deshalb nicht mehr ändern.");
      }
      const [y, m, d] = (input.since ?? "").split("-").map(Number);
      const since = input.since === null ? null : berlinMidnight(y!, m!, d!);
      const data = { ossSince: since, ossDefaultKind: input.defaultKind };
      await recordChanges(tx, { orgId, actor, at: now }, { table: "DOCUMENT_SETTINGS", where: { orgId } }, () =>
        tx.documentSettings.upsert({ where: { orgId }, create: { orgId, ...data }, update: data, select: { orgId: true } }),
      );
      const chart = since === null ? null : await chartOf(tx, orgId);
      const missingAccounts = chart === null ? [] : await ensureOssAccounts(tx, orgId, chart, actor, now);
      const released = await release(tx, orgId, RELEASE_ON_SAVE);
      await logActivity(tx, { orgId, entityType: "ACCOUNTING", entityId: orgId, type: "OSS_SETTINGS_SAVED", actor, at: now, data: { from: oldDay, since: input.since, defaultKind: input.defaultKind, released } });
      return { since: input.since, defaultKind: input.defaultKind, released, missingAccounts };
    }),
  );
}

/**
 * Hält fest, ob 19 % oder 7 % auf einer Rechnung an einen EU-Privatkunden die deutsche Steuer ist. Die Antwort gilt für die
 * ursprüngliche Rechnung, Gutschriften folgen ihr.
 */
export async function decideOssInvoices(orgId: string, raw: OssDecisionInput, actor: string, now: Date = new Date()): Promise<{ decided: number; released: number }> {
  const input = ossDecisionSchema.parse(raw);
  return recordedTx(orgId, async (tx) => {
    const sources = await loadOssSources(tx, orgId, input.invoiceIds);
    const ids = [...new Set([...sources.values()].map((s) => s.sourceId))];
    if (ids.length === 0) throw new NotFoundError("Rechnung nicht gefunden");
    if (input.decision === "OSS") await assertNotBookedGerman(tx, orgId, ids);
    const other = [...sources.values()].some((s) => s.source.decision !== null && s.source.decision !== input.decision);
    if (other && (await tx.ossReturn.count({ where: { orgId } })) > 0) {
      throw new InvalidOperationError("Diese Rechnung ist schon bestätigt, und es gibt schon eine abgegebene OSS-Meldung. Storniere die Rechnung, wenn der Satz falsch ist.");
    }
    await recordChanges(tx, { orgId, actor, at: now }, { table: "OSS_DECISION", where: { orgId, invoiceId: { in: ids } } }, async () => {
    for (const invoiceId of ids) {
      await tx.ossInvoiceDecision.upsert({
        where: { invoiceId },
        create: { orgId, invoiceId, decision: input.decision, createdBy: actor, createdAt: now },
        update: { decision: input.decision, createdBy: actor, createdAt: now },
        select: { id: true },
      });
    }
    });
    const released = await release(tx, orgId, ["OSS_RATE_CHECK"]);
    await logActivity(tx, { orgId, entityType: "ACCOUNTING", entityId: orgId, type: "OSS_DECISION_SAVED", actor, at: now, data: { decision: input.decision, invoiceIds: ids.slice(0, 50), count: ids.length } });
    return { decided: ids.length, released };
  });
}

/** Schon mit deutscher Steuer gebucht: Die Meldung würde der Buchhaltung widersprechen. */
async function assertNotBookedGerman(tx: Tx, orgId: string, invoiceIds: readonly string[]): Promise<void> {
  for (const chunk of chunkIds(invoiceIds)) {
    const booked = await tx.journalEntry.findFirst({
      where: { orgId, origin: "INVOICE", originId: { in: chunk }, reversesEntryId: null, reversedBy: { is: null }, lines: { some: { taxCode: { in: ["UST19", "UST7"] } } } },
      select: { id: true },
    });
    if (booked) throw new InvalidOperationError("Diese Rechnung ist schon mit deutscher Steuer gebucht. Storniere sie und schreibe sie mit dem richtigen Satz neu.");
  }
}
