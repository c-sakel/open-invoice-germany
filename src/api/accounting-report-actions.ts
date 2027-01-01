/**
 * Gemeinsame Aktionen der Auswertungs-Schnittstellen. REST (`/api/v1/Accounting/Report/...`, `FixedAsset`, `Depreciation`,
 * `AssetRegister`, `AssetCandidate`, `Withdrawal`) und MCP rufen dieselben Funktionen mit denselben Zod-Schemas auf. Hier liegen
 * die Eingabeprüfung mit den Meldungen der Schemas, die Übernahme des Idempotenz-Schlüssels und die Serialisierung.
 * Fremde oder unbekannte Kennungen liefern die Dienste als 404 (Anlagegut, AfA-Ereignis, Buchung, Buchungszeile).
 * Meldung markieren, USt-Jahreseinstellungen, ZM-Zeitraum und Kontenplan ergänzen gibt es hier bewusst nicht (nur Oberfläche).
 */
import { dbInternal } from "@/lib/db";
import { NotFoundError } from "@/domain/errors";
import { cancelFixedAsset } from "@/domain/accounting/asset/cancel";
import { createFixedAsset, updateFixedAssetText } from "@/domain/accounting/asset/create";
import { previewDepreciation, reverseDepreciation, runDepreciation } from "@/domain/accounting/asset/depreciation-run";
import { disposeFixedAsset } from "@/domain/accounting/asset/dispose";
import { getAsset, listAssetCandidates, listAssets } from "@/domain/accounting/asset/read";
import { assetRegister } from "@/domain/accounting/asset/register";
import { bookWithdrawal } from "@/domain/accounting/withdrawal";
import { getAccountSheet } from "@/domain/accounting/report/account-sheet";
import { getBwa } from "@/domain/accounting/report/bwa/bwa";
import { getGuv } from "@/domain/accounting/report/bwa/guv";
import { getEuerReport } from "@/domain/accounting/report/euer/report";
import { decideTenDay, listTenDayCandidates } from "@/domain/accounting/report/euer/ten-day";
import { getReportDeviation, listSnapshots } from "@/domain/accounting/report/snapshot";
import { getSummary } from "@/domain/accounting/report/summary";
import { getSpecialPrepayment } from "@/domain/accounting/report/vat/prepayment";
import { getVatReturn } from "@/domain/accounting/report/vat/report";
import { getZmReport } from "@/domain/accounting/report/zm/report";
import { zmPortalCsv } from "@/domain/accounting/report/zm/csv";
import {
  assetCancelSchema,
  assetDisposeSchema,
  depreciationReverseSchema,
  depreciationRunSchema,
  fixedAssetCreateSchema,
  fixedAssetPatchSchema,
  reportDeviationQuerySchema,
  reportYearQuerySchema,
  snapshotListQuerySchema,
  tenDayDecisionSchema,
  vatPeriodQuerySchema,
  withdrawalSchema,
} from "@/schemas/accounting-report";
import { accountSheetQuerySchema, depreciationPreviewQuerySchema, reportApiIdSchema, resultQuerySchema, tenDayQuerySchema, zmQuerySchema } from "@/schemas/accounting-report-api";
import {
  serializeAccountSheet,
  serializeAssetCandidate,
  serializeAssetDetail,
  serializeAssetListItem,
  serializeAssetRegister,
  serializeAssetWrite,
  serializeBwa,
  serializeCancel,
  serializeDepreciationPreview,
  serializeDepreciationReverse,
  serializeDepreciationRun,
  serializeDeviation,
  serializeDispose,
  serializeEuerReport,
  serializeGuv,
  serializeSnapshot,
  serializeSpecialPrepayment,
  serializeSummary,
  serializeTenDayCandidate,
  serializeTenDayDecision,
  serializeVatReturn,
  serializeWithdrawal,
  serializeZmReport,
} from "@/api/serializers/accounting-report";
import { withKey } from "@/api/bank-accounting-actions";

/** Meldung bei fehlendem Idempotency-Key (Pflicht bei allen schreibenden Aufrufen). */
export const REPORT_IDEMPOTENCY_REQUIRED = "Idempotency-Key ist bei dieser Aktion Pflicht.";

const ASSET_NOT_FOUND = "Anlagegut nicht gefunden.";
const ACCOUNT_NOT_FOUND = "Konto nicht gefunden.";
const EVENT_NOT_FOUND = "Abschreibung nicht gefunden.";

function checkedId(id: string, message: string): string {
  const r = reportApiIdSchema.safeParse(id);
  if (!r.success) throw new NotFoundError(message);
  return r.data;
}

const clock = (): Date => new Date();

// ── Berichte lesen ──

export async function readEuer(orgId: string, raw: unknown) {
  const q = reportYearQuerySchema.strict().parse(raw);
  return serializeEuerReport(await getEuerReport(orgId, { ...q, now: clock() }));
}

export async function readVatReturn(orgId: string, raw: unknown) {
  const q = vatPeriodQuerySchema.strict().parse(raw);
  return serializeVatReturn(await getVatReturn(orgId, { ...q, now: clock() }));
}

export async function readSpecialPrepayment(orgId: string, raw: unknown) {
  const q = reportYearQuerySchema.strict().parse(raw);
  return serializeSpecialPrepayment(await getSpecialPrepayment(orgId, q.year, { ...(q.formYear !== undefined ? { formYear: q.formYear } : {}), now: clock() }));
}

export async function readZm(orgId: string, raw: unknown) {
  const q = zmQuerySchema.strict().parse(raw);
  return serializeZmReport(await getZmReport(orgId, { ...q, now: clock() }));
}

/** Portal-CSV der ZM (Bytes unverändert, ohne BOM) mit festem Dateinamen. Kleinunternehmer, laufender Meldezeitraum, Klärposten oder mehr als 1.500 Zeilen -> Fehler. */
export async function readZmCsv(orgId: string, raw: unknown): Promise<{ bytes: Uint8Array; filename: string }> {
  const q = zmQuerySchema.strict().parse(raw);
  const report = await getZmReport(orgId, { ...q, now: clock() });
  return { bytes: zmPortalCsv(report), filename: `zm-${q.year}-${q.period}.csv` };
}

export async function readSummary(orgId: string, raw: unknown) {
  const q = reportYearQuerySchema.strict().parse(raw);
  return serializeSummary(await getSummary(orgId, { ...q, now: clock() }));
}

export async function readBwa(orgId: string, raw: unknown) {
  return serializeBwa(await getBwa(orgId, { ...resultQuerySchema.strict().parse(raw), now: clock() }));
}

export async function readGuv(orgId: string, raw: unknown) {
  return serializeGuv(await getGuv(orgId, { ...resultQuerySchema.strict().parse(raw), now: clock() }));
}

export async function readAccountSheet(orgId: string, raw: unknown) {
  return serializeAccountSheet(await getAccountSheet(orgId, accountSheetQuerySchema.strict().parse(raw)));
}

export async function readSnapshots(orgId: string, raw: unknown) {
  return (await listSnapshots(orgId, snapshotListQuerySchema.strict().parse(raw))).map(serializeSnapshot);
}

export async function readDeviation(orgId: string, raw: unknown) {
  return serializeDeviation(await getReportDeviation(orgId, reportDeviationQuerySchema.strict().parse(raw), { now: clock() }));
}

// ── 10-Tage-Regel ──

export async function readTenDayCandidates(orgId: string, raw: unknown) {
  const q = tenDayQuerySchema.strict().parse(raw);
  return (await listTenDayCandidates(orgId, q.year)).map(serializeTenDayCandidate);
}

export async function decideTenDayAction(orgId: string, raw: unknown, key: string, actor: string) {
  return serializeTenDayDecision(await decideTenDay(orgId, tenDayDecisionSchema.parse(withKey(raw, key)), actor, { now: clock() }));
}

// ── Anlagen ──

export async function readAssets(orgId: string) {
  return (await listAssets(orgId, { now: clock() })).map(serializeAssetListItem);
}

export async function readAsset(orgId: string, id: string) {
  return serializeAssetDetail(await getAsset(orgId, checkedId(id, ASSET_NOT_FOUND), { now: clock() }));
}

export async function createAsset(orgId: string, raw: unknown, key: string, actor: string) {
  const input = fixedAssetCreateSchema.parse(withKey(raw, key));
  // Org-Scope vor dem Dienst: fremdes oder unbekanntes Anlagekonto -> 404 (wie fremde Buchungszeile).
  if (input.source !== "LINE") {
    const own = await dbInternal.ledgerAccount.findFirst({ where: { id: input.ledgerAccountId, orgId }, select: { id: true } });
    if (!own) throw new NotFoundError(ACCOUNT_NOT_FOUND);
  }
  return serializeAssetWrite(await createFixedAsset(orgId, input, actor, { now: clock() }));
}

export async function updateAsset(orgId: string, id: string, raw: unknown, key: string, actor: string) {
  const body = fixedAssetPatchSchema.parse(withKey(raw, key));
  return serializeAssetWrite(await updateFixedAssetText(orgId, checkedId(id, ASSET_NOT_FOUND), body, actor, { now: clock() }));
}

export async function disposeAsset(orgId: string, id: string, raw: unknown, key: string, actor: string) {
  const body = assetDisposeSchema.parse(withKey(raw, key));
  return serializeDispose(await disposeFixedAsset(orgId, checkedId(id, ASSET_NOT_FOUND), body, actor, { now: clock() }));
}

export async function cancelAsset(orgId: string, id: string, raw: unknown, key: string, actor: string) {
  const body = assetCancelSchema.parse(withKey(raw, key));
  return serializeCancel(await cancelFixedAsset(orgId, checkedId(id, ASSET_NOT_FOUND), body, actor, { now: clock() }));
}

export async function readAssetCandidates(orgId: string) {
  return (await listAssetCandidates(orgId)).map(serializeAssetCandidate);
}

export async function readAssetRegister(orgId: string, raw: unknown) {
  const q = reportYearQuerySchema.strict().parse(raw);
  return serializeAssetRegister(await assetRegister(orgId, q.year, q.formYear !== undefined ? { formYear: q.formYear } : {}));
}

// ── AfA-Lauf ──

export async function readDepreciationPreview(orgId: string, raw: unknown) {
  const q = depreciationPreviewQuerySchema.strict().parse(raw);
  return serializeDepreciationPreview(await previewDepreciation(orgId, q.year, { now: clock() }));
}

export async function runDepreciationAction(orgId: string, raw: unknown, key: string, actor: string) {
  return serializeDepreciationRun(await runDepreciation(orgId, depreciationRunSchema.parse(withKey(raw, key)), actor, { now: clock() }));
}

export async function reverseDepreciationAction(orgId: string, eventId: string, raw: unknown, key: string, actor: string) {
  const body = depreciationReverseSchema.parse(withKey(raw, key));
  return serializeDepreciationReverse(await reverseDepreciation(orgId, checkedId(eventId, EVENT_NOT_FOUND), body, actor, { now: clock() }));
}

// ── Wertabgabe ──

export async function bookWithdrawalAction(orgId: string, raw: unknown, key: string, actor: string) {
  return serializeWithdrawal(await bookWithdrawal(orgId, withdrawalSchema.parse(withKey(raw, key)), actor, { now: clock() }));
}
