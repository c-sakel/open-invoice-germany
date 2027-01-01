/**
 * Rechnungen ohne Umsatzsteuer im Schema "Regelbesteuerung" (Kategorie je Position: G = Kunde ausserhalb der EU, AE = Kunde
 * schuldet die Steuer). Konto und Kennzahl haengen davon ab, ob Ware oder Dienstleistung verkauft wurde; das steht nicht im
 * Beleg und wird nie geraten. Statt einer Kontonummer beantwortet der Bediener eine Frage, daraus entsteht die Zuordnung.
 */
import { dbInternal } from "@/lib/db";
import { recordCreated, recordedTx } from "@/domain/audit/record";
import { logActivity } from "@/domain/activity/log";
import { datevTemplateRows } from "@/domain/export/datev/templates";
import { ACCOUNTING_CHARTS } from "@/schemas/accounting";
import { AccountingError } from "./errors";

export const ZERO_RATE_QUESTIONS = [
  {
    category: "G",
    choices: [
      { value: "SERVICE", template: "NICHT_STEUERBAR|O|0" },
      { value: "GOODS", template: "AUSFUHR|G|0" },
    ],
  },
  {
    category: "AE",
    choices: [
      { value: "SERVICE", template: "IG_LEISTUNG|AE|0" },
      { value: "DOMESTIC", template: "REVERSE_CHARGE|AE|0" },
    ],
  },
] as const;

export type ZeroRateCategory = (typeof ZERO_RATE_QUESTIONS)[number]["category"];
export type ZeroRateChoice = (typeof ZERO_RATE_QUESTIONS)[number]["choices"][number]["value"];

export interface OpenZeroRateQuestion {
  category: ZeroRateCategory;
  /** Festgeschriebene Rechnungen ab dem Buchfuehrungsbeginn, die auf die Antwort warten. */
  count: number;
}

const mappingKey = (category: ZeroRateCategory): string => `REGULAR|${category}|0`;

/** Offene Fragen: Es gibt solche Rechnungen, aber noch kein Konto. */
export async function openZeroRateQuestions(orgId: string): Promise<OpenZeroRateQuestion[]> {
  const settings = await dbInternal.accountingSettings.findUnique({ where: { orgId }, select: { setupCompletedAt: true, bookkeepingStart: true } });
  if (!settings?.setupCompletedAt || settings.bookkeepingStart === null) return [];
  const start = settings.bookkeepingStart;
  const mapped = await dbInternal.datevAccountMapping.findMany({
    where: { orgId, kind: "REVENUE", key: { in: ZERO_RATE_QUESTIONS.map((q) => mappingKey(q.category)) } },
    select: { key: true },
  });
  const known = new Set(mapped.map((m) => m.key));
  const open = await Promise.all(
    ZERO_RATE_QUESTIONS.filter((q) => !known.has(mappingKey(q.category))).map(async (q) => ({
      category: q.category,
      count: await dbInternal.invoice.count({
        where: { orgId, status: { not: "DRAFT" }, number: { not: null }, taxScheme: "REGULAR", type: { not: "DOWNPAYMENT" }, issueDate: { gte: start }, taxBreakdownJson: { contains: `"taxCategory":"${q.category}"` } },
      }),
    })),
  );
  return open.filter((q) => q.count > 0);
}

/** Speichert die Antwort als Zuordnung (nur solange keine besteht) und gibt die darauf wartenden Aufgaben frei. */
export async function answerZeroRateQuestion(orgId: string, category: ZeroRateCategory, choice: ZeroRateChoice, actor: string): Promise<{ account: number; released: number }> {
  const template = ZERO_RATE_QUESTIONS.find((q) => q.category === category)?.choices.find((c) => c.value === choice)?.template;
  if (!template) throw new AccountingError("VALIDATION");
  return recordedTx(orgId, async (tx) => {
    const settings = await tx.accountingSettings.findUnique({ where: { orgId }, select: { chart: true, setupCompletedAt: true } });
    const chart = ACCOUNTING_CHARTS.find((c) => c === settings?.chart);
    if (!settings?.setupCompletedAt || !chart) throw new AccountingError("NOT_SET_UP");
    const account = datevTemplateRows(chart).find((r) => r.kind === "REVENUE" && r.key === template)?.account ?? null;
    if (account === null) throw new AccountingError("VALIDATION");
    const ledger = await tx.ledgerAccount.findUnique({ where: { orgId_number: { orgId, number: account } }, select: { archived: true } });
    if (!ledger) throw new AccountingError("ACCOUNT_UNKNOWN");
    if (ledger.archived) throw new AccountingError("ACCOUNT_ARCHIVED");
    const key = mappingKey(category);
    if (await tx.datevAccountMapping.findUnique({ where: { orgId_kind_key: { orgId, kind: "REVENUE", key } }, select: { id: true } })) throw new AccountingError("VALIDATION");
    const mapping = await tx.datevAccountMapping.create({ data: { orgId, kind: "REVENUE", key, account, buKey: null }, select: { id: true } });
    await recordCreated(tx, { orgId, actor }, "DATEV_MAPPING", mapping.id);
    await logActivity(tx, { orgId, entityType: "DATEV", entityId: orgId, type: "DATEV_MAPPING_SAVED", actor, data: { rows: 1, key, account } });
    const released = await tx.postingTask.updateMany({
      where: { orgId, status: "BLOCKED", reasonCode: "MISSING_MAPPING" },
      data: { status: "PENDING", reasonCode: null, reasonText: null, retryAfter: null, attempts: 0 },
    });
    return { account, released: released.count };
  });
}
