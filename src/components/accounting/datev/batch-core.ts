/**
 * Kern der Seite „DATEV-Stapel“: Anzeige laden, Vorschau, Übergabe und Kreditoren. Die Server-Actions
 * (`src/app/actions/accounting-datev.ts`) prüfen Ursprung und Sitzung und rufen nur diese Funktionen.
 */
import { ZodError } from "zod";
import { dbInternal } from "@/lib/db";
import { chunkIds } from "@/lib/id-filter";
import { describeError } from "@/lib/safe-error";
import { AccountingError } from "@/domain/accounting/errors";
import type { UiResult } from "@/components/accounting/accounting-actions-core";
import { accountingErrorMessage, GENERIC_ACCOUNTING_ERROR } from "@/components/accounting/accounting-ui";
import type { JournalBatchPlan } from "@/domain/accounting/datev/batch";
import { creditorSettings, saveCreditorSettings, setCreditorAccount, type CreditorSettings } from "@/domain/accounting/datev/creditors";
import { journalBatchStatus, planJournalBatch, runJournalBatch, type BatchMonthStatus } from "@/domain/accounting/datev/run";
import { DatevError, DatevExportError } from "@/domain/export/datev/errors";
import { listDatevExports } from "@/domain/export/datev/run";
import { toHistoryRow, type HistoryRowDto } from "@/domain/export/datev/ui";
import { creditorAccountSchema, journalBatchRequestSchema, journalBatchSettingsSchema } from "@/schemas/accounting-datev";
import { firstError } from "@/lib/forms/issue-text";

/** Höchstzahl der Lieferanten in der Nummernliste; darüber nennt die Seite die Restzahl. */
export const SUPPLIER_LIMIT = 200;

export interface BatchSupplierDto {
  id: string;
  name: string;
  account: number | null;
}

export type BatchMonthDto = Omit<BatchMonthStatus, "handedOverAt"> & { handedOverAt: string | null };

export interface BatchPageDto {
  months: BatchMonthDto[];
  settings: CreditorSettings;
  suppliers: BatchSupplierDto[];
  supplierTotal: number;
}

function failure(e: unknown, what: string): { ok: false; error: string } {
  if (e instanceof ZodError) return { ok: false, error: firstError(e.issues) };
  if (e instanceof AccountingError) return { ok: false, error: accountingErrorMessage(e.code, e.details) };
  if (e instanceof DatevExportError || e instanceof DatevError) return { ok: false, error: e.message };
  console.error(`DATEV-Stapel ${what}:`, describeError(e));
  return { ok: false, error: GENERIC_ACCOUNTING_ERROR };
}

/** Läufe aus dem Journal, neueste zuerst (auch bei ausgeschalteter Buchhaltung lesbar). */
export async function loadBatchHistory(orgId: string): Promise<HistoryRowDto[]> {
  return (await listDatevExports(orgId, { limit: 50, source: "JOURNAL" })).map(toHistoryRow);
}

/** Kontakte mit Kreditorennummer oder mit gebuchten Eingangsbelegen, nach Name. */
async function suppliersOf(orgId: string): Promise<BatchSupplierDto[]> {
  const booked = await dbInternal.incomingInvoice.findMany({ where: { orgId, bookedEntryId: { not: null }, supplierContactId: { not: null } }, distinct: ["supplierContactId"], select: { supplierContactId: true } });
  const numbered = await dbInternal.customer.findMany({ where: { orgId, datevCreditorAccount: { not: null } }, select: { id: true } });
  const ids = [...new Set([...numbered.map((c) => c.id), ...booked.flatMap((b) => b.supplierContactId ?? [])])];
  const out: BatchSupplierDto[] = [];
  for (const part of chunkIds(ids)) {
    for (const c of await dbInternal.customer.findMany({ where: { orgId, id: { in: part } }, select: { id: true, name: true, datevCreditorAccount: true } })) out.push({ id: c.id, name: c.name, account: c.datevCreditorAccount });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name, "de") || (a.id < b.id ? -1 : 1));
}

export async function loadBatchPage(orgId: string, year: number, now: Date = new Date()): Promise<BatchPageDto> {
  const settings = await creditorSettings(orgId);
  const [months, suppliers] = await Promise.all([journalBatchStatus(orgId, year, now), settings.creditorMode === "PERSONAL" ? suppliersOf(orgId) : []]);
  return {
    months: months.map((m) => ({ ...m, handedOverAt: m.handedOverAt?.toISOString() ?? null })),
    settings,
    suppliers: suppliers.slice(0, SUPPLIER_LIMIT),
    supplierTotal: suppliers.length,
  };
}

export async function previewBatchCore(orgId: string, input: unknown, now?: Date): Promise<UiResult<JournalBatchPlan>> {
  try {
    return { ok: true, data: await planJournalBatch(orgId, journalBatchRequestSchema.parse(input), now) };
  } catch (e) {
    return failure(e, "Vorschau");
  }
}

export async function runBatchCore(orgId: string, actor: string, input: unknown, now?: Date): Promise<UiResult<HistoryRowDto>> {
  try {
    return { ok: true, data: toHistoryRow(await runJournalBatch(orgId, journalBatchRequestSchema.parse(input), actor, now)) };
  } catch (e) {
    return failure(e, "Übergabe");
  }
}

export async function saveBatchSettingsCore(orgId: string, actor: string, input: unknown): Promise<UiResult<CreditorSettings>> {
  try {
    return { ok: true, data: await saveCreditorSettings(orgId, journalBatchSettingsSchema.parse(input), actor) };
  } catch (e) {
    return failure(e, "Einstellungen");
  }
}

export async function setCreditorAccountCore(orgId: string, actor: string, input: unknown): Promise<UiResult<null>> {
  try {
    const { contactId, account } = creditorAccountSchema.parse(input);
    await setCreditorAccount(orgId, contactId, account, actor);
    return { ok: true, data: null };
  } catch (e) {
    return failure(e, "Kreditorennummer");
  }
}
