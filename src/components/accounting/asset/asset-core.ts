/**
 * Kern der Server-Actions fuer Anlagen, AfA-Lauf, Wertabgabe und Meldeeinstellungen: dieselben Domainfunktionen und
 * Zod-Schemas wie REST/MCP, mit festen Texten fuer die Oberflaeche. Organisation und Akteur kommen vom Aufrufer (Sitzung);
 * die Freigabe der Buchhaltung wird hier serverseitig noch einmal geprueft. Unbekannte Fehler gehen nur ueber describeError
 * ins Protokoll (bankCashFailure).
 */
import { z } from "zod";
import { dbInternal } from "@/lib/db";
import { berlinDateKey } from "@/lib/berlin-time";
import { AccountingError } from "@/domain/accounting/errors";
import { getAccountingSettings, setZmPeriod } from "@/domain/accounting/settings";
import { createFixedAsset } from "@/domain/accounting/asset/create";
import { disposeFixedAsset } from "@/domain/accounting/asset/dispose";
import { cancelFixedAsset } from "@/domain/accounting/asset/cancel";
import { activeEvents } from "@/domain/accounting/asset/read";
import { reverseDepreciation, runDepreciation } from "@/domain/accounting/asset/depreciation-run";
import { bookWithdrawal } from "@/domain/accounting/withdrawal";
import { extendChart } from "@/domain/accounting/chart-extend";
import { getFiscalYearVat, setFiscalYearVat, listFiscalYears } from "@/domain/accounting/fiscal-year";
import { getSpecialPrepayment } from "@/domain/accounting/report/vat/prepayment";
import { taxCodeByValue } from "@/domain/accounting/tax-code/codes";
import {
  assetCancelSchema,
  assetDisposeSchema,
  depreciationReverseSchema,
  depreciationRunSchema,
  fixedAssetCreateSchema,
  fiscalYearVatSchema,
  withdrawalSchema,
  zmPeriodSchema,
  type AssetMethod,
  type ZmPeriod,
} from "@/schemas/accounting-report";
import { assertBankCashEnabled, bankCashFailure, type UiResult } from "../bank-cash-core";

export type { UiResult };

interface NowOption {
  now?: Date;
}

const assetIdSchema = z.object({ assetId: z.string("Anlagegut fehlt").trim().min(1, "Anlagegut fehlt").max(64, "Anlagegut fehlt") });
const eventIdSchema = z.object({ eventId: z.string("AfA fehlt").trim().min(1, "AfA fehlt").max(64, "AfA fehlt") });
const YEAR_MESSAGE = "Jahr: ganze Zahl von 2000 bis 2999";
const yearField = z.object({ year: z.number(YEAR_MESSAGE).int(YEAR_MESSAGE).min(2000, YEAR_MESSAGE).max(2999, YEAR_MESSAGE) });
const keySchema = z.object({ idempotencyKey: z.string("Idempotenz-Schlüssel fehlt").regex(/^[A-Za-z0-9_.:-]{8,100}$/, "Idempotenz-Schlüssel ungültig") });

/* ---------- Anlagegueter ---------- */

export interface AssetCreatedDto {
  id: string;
  number: number;
  name: string;
  replayed: boolean;
}

export async function createAssetCore(orgId: string, actor: string, input: unknown, options: NowOption = {}): Promise<UiResult<AssetCreatedDto>> {
  try {
    const v = fixedAssetCreateSchema.parse(input);
    await assertBankCashEnabled(orgId);
    const r = await createFixedAsset(orgId, v, actor, options);
    return { ok: true, data: { id: r.asset.id, number: r.asset.number, name: r.asset.name, replayed: r.replayed } };
  } catch (e) {
    return bankCashFailure(e, "Anlagegut anlegen");
  }
}

export interface AssetDisposedDto {
  depreciationCents: number;
  bookValueCents: number;
  replayed: boolean;
}

/** Rumpf ohne die Kennung des Zielobjekts (die Schemas der Rümpfe sind strikt). */
function withoutKey(input: unknown, name: string): unknown {
  if (typeof input !== "object" || input === null || Array.isArray(input)) return input;
  const rest = { ...(input as Record<string, unknown>) };
  delete rest[name];
  return rest;
}

export async function disposeAssetCore(orgId: string, actor: string, input: unknown, options: NowOption = {}): Promise<UiResult<AssetDisposedDto>> {
  try {
    const { assetId } = assetIdSchema.parse(input);
    const v = assetDisposeSchema.parse(withoutKey(input, "assetId"));
    await assertBankCashEnabled(orgId);
    const r = await disposeFixedAsset(orgId, assetId, v, actor, options);
    return { ok: true, data: { depreciationCents: r.depreciationCents, bookValueCents: r.bookValueCents, replayed: r.replayed } };
  } catch (e) {
    return bankCashFailure(e, "Anlagegut-Abgang");
  }
}

export async function cancelAssetCore(orgId: string, actor: string, input: unknown, options: NowOption = {}): Promise<UiResult<{ date: string; replayed: boolean }>> {
  try {
    const { assetId } = assetIdSchema.parse(input);
    const v = assetCancelSchema.parse(withoutKey(input, "assetId"));
    await assertBankCashEnabled(orgId);
    const r = await cancelFixedAsset(orgId, assetId, v, actor, options);
    return { ok: true, data: { date: r.date, replayed: r.replayed } };
  } catch (e) {
    return bankCashFailure(e, "Anlagegut-Storno");
  }
}

/* ---------- AfA-Lauf ---------- */

export interface DepreciationRunDto {
  year: number;
  count: number;
  totalCents: number;
  replayed: boolean;
}

export async function runDepreciationCore(orgId: string, actor: string, input: unknown, options: NowOption = {}): Promise<UiResult<DepreciationRunDto>> {
  try {
    const v = depreciationRunSchema.parse(input);
    await assertBankCashEnabled(orgId);
    const r = await runDepreciation(orgId, v, actor, options);
    return { ok: true, data: { year: r.year, count: r.count, totalCents: r.totalCents, replayed: r.replayed } };
  } catch (e) {
    return bankCashFailure(e, "AfA-Lauf");
  }
}

export async function reverseDepreciationCore(orgId: string, actor: string, input: unknown, options: NowOption = {}): Promise<UiResult<{ date: string; shifted: boolean; replayed: boolean }>> {
  try {
    const { eventId } = eventIdSchema.parse(input);
    const v = depreciationReverseSchema.parse(withoutKey(input, "eventId"));
    await assertBankCashEnabled(orgId);
    const r = await reverseDepreciation(orgId, eventId, v, actor, options);
    return { ok: true, data: { date: r.date, shifted: r.shifted, replayed: r.replayed } };
  } catch (e) {
    return bankCashFailure(e, "AfA-Storno");
  }
}

export interface BookedDepreciationDto {
  eventId: string;
  assetId: string;
  number: number;
  name: string;
  amountCents: number;
  /** false: Anlagegut abgegangen oder storniert (AfA nicht stornierbar). */
  reversible: boolean;
}

/** Gebuchte, nicht gegengebuchte AfA eines Jahres (Lesen, ohne Sperre). */
export async function loadBookedDepreciation(orgId: string, year: number): Promise<BookedDepreciationDto[]> {
  const events = await dbInternal.assetEvent.findMany({
    where: { orgId, kind: "DEPRECIATION", year },
    orderBy: [{ asset: { number: "asc" } }, { createdAt: "asc" }],
    select: { id: true, assetId: true, amountCents: true, asset: { select: { number: true, name: true, assetEvents: { select: { id: true, kind: true, reversesEventId: true } } } } },
  });
  const out: BookedDepreciationDto[] = [];
  for (const e of events) {
    const all = e.asset.assetEvents;
    if (all.some((x) => x.kind === "REVERSAL" && x.reversesEventId === e.id)) continue;
    const ended = activeEvents(all).some((x) => x.kind === "DISPOSAL" || x.kind === "CANCEL");
    out.push({ eventId: e.id, assetId: e.assetId, number: e.asset.number, name: e.asset.name, amountCents: e.amountCents, reversible: !ended });
  }
  return out;
}

/* ---------- Auswahllisten ---------- */

export interface AssetAccountOption {
  id: string;
  number: number;
  name: string;
}

/** Nur Anlagekonten (Art ASSET mit EÜR-Schlüssel NEUTRAL_ANLAGE), keine Forderungen oder Geldkonten. */
export async function loadAssetAccounts(orgId: string): Promise<AssetAccountOption[]> {
  return dbInternal.ledgerAccount.findMany({ where: { orgId, kind: "ASSET", euerKey: "NEUTRAL_ANLAGE", archived: false }, orderBy: { number: "asc" }, select: { id: true, number: true, name: true } });
}

export interface WithdrawalCategoryDto {
  key: string;
  name: string;
  /** Steuersatz in Basispunkten aus dem Standardschluessel der Kategorie; null = ohne Steuer. */
  rateBasisPoints: number | null;
}

export async function loadWithdrawalCategories(orgId: string): Promise<WithdrawalCategoryDto[]> {
  const rows = await dbInternal.bookingCategory.findMany({
    where: { orgId, direction: "WITHDRAWAL", archived: false },
    orderBy: { key: "asc" },
    select: { key: true, name: true, defaultTaxCode: true },
  });
  return rows.map((r) => {
    const code = r.defaultTaxCode === null ? null : taxCodeByValue(r.defaultTaxCode);
    return { key: r.key, name: r.name, rateBasisPoints: code !== null && code.side === "OUT" && code.rateBasisPoints > 0 ? code.rateBasisPoints : null };
  });
}

/* ---------- Wertabgabe ---------- */

export interface WithdrawalBookedDto {
  number: string;
  totalCents: number;
  date: string;
  replayed: boolean;
}

export async function bookWithdrawalCore(orgId: string, actor: string, input: unknown, options: NowOption = {}): Promise<UiResult<WithdrawalBookedDto>> {
  try {
    const v = withdrawalSchema.parse(input);
    await assertBankCashEnabled(orgId);
    const r = await bookWithdrawal(orgId, v, actor, options);
    return { ok: true, data: { number: `${r.seq}/${r.fiscalYear}`, totalCents: r.totalCents, date: berlinDateKey(r.bookingDate), replayed: r.replayed } };
  } catch (e) {
    return bankCashFailure(e, "Wertabgabe");
  }
}

/* ---------- Meldeeinstellungen ---------- */

export interface VatYearDto {
  year: number;
  vatPeriod: "MONTH" | "QUARTER" | "NONE";
  permanentExtension: boolean;
  specialPrepaymentCents: number | null;
  /** Nach der ersten als uebermittelt markierten Meldung: Zeitraum und Dauerfrist gesperrt, SVZ nur mit Begruendung. */
  locked: boolean;
  fromSettings: { vatPeriod: boolean; permanentExtension: boolean };
  /** Sondervorauszahlung faellig (monatlich mit Dauerfrist). */
  required: boolean;
  suggestion: { cents: number; line8Cents: number } | null;
  /** Fester Text, warum kein Vorschlag moeglich ist. */
  suggestionMissing: string | null;
  /** Hinweis zur Rundung des Vorschlags (nur wenn amtlich nicht belegt). */
  roundingNote: string | null;
}

export interface ReportSettingsDto {
  zmPeriod: ZmPeriod | null;
  years: VatYearDto[];
}

async function vatYearDto(orgId: string, year: number, options: NowOption): Promise<VatYearDto> {
  const vat = await getFiscalYearVat(orgId, year);
  let suggestion: VatYearDto["suggestion"] = null;
  let suggestionMissing: string | null = null;
  let roundingNote: string | null = null;
  let required = vat.vatPeriod === "MONTH" && vat.permanentExtension;
  if (required) {
    try {
      const s = await getSpecialPrepayment(orgId, year, options);
      required = s.required;
      suggestion = s.suggestion === null ? null : { cents: s.suggestion.cents, line8Cents: s.suggestion.line8Cents };
      suggestionMissing = s.suggestionMissing?.text ?? null;
      roundingNote = s.rounding.verified ? null : s.rounding.note;
    } catch (e) {
      if (!(e instanceof AccountingError)) throw e;
      suggestionMissing = null;
    }
  }
  return {
    year,
    vatPeriod: vat.vatPeriod,
    permanentExtension: vat.permanentExtension,
    specialPrepaymentCents: vat.specialPrepaymentCents,
    locked: vat.locked,
    fromSettings: vat.fromSettings,
    required,
    suggestion,
    suggestionMissing,
    roundingNote,
  };
}

export async function loadReportSettingsCore(orgId: string, options: NowOption = {}): Promise<ReportSettingsDto> {
  const [settings, years] = await Promise.all([getAccountingSettings(orgId), listFiscalYears(orgId)]);
  return { zmPeriod: settings.zmPeriod, years: await Promise.all(years.map((y) => vatYearDto(orgId, y.year, options))) };
}

export async function setFiscalYearVatCore(orgId: string, actor: string, input: unknown, options: NowOption = {}): Promise<UiResult<VatYearDto>> {
  try {
    const { year } = yearField.parse(input);
    const v = fiscalYearVatSchema.parse(input);
    await assertBankCashEnabled(orgId);
    await setFiscalYearVat(orgId, year, v, actor, options);
    return { ok: true, data: await vatYearDto(orgId, year, options) };
  } catch (e) {
    return bankCashFailure(e, "Umsatzsteuer-Einstellungen");
  }
}

export async function setZmPeriodCore(orgId: string, actor: string, input: unknown, options: NowOption = {}): Promise<UiResult<{ zmPeriod: ZmPeriod | null }>> {
  try {
    const v = zmPeriodSchema.parse(input);
    await assertBankCashEnabled(orgId);
    const r = await setZmPeriod(orgId, v, actor, options);
    return { ok: true, data: { zmPeriod: r.zmPeriod } };
  } catch (e) {
    return bankCashFailure(e, "ZM-Zeitraum");
  }
}

export interface ChartExtendDto {
  accountsCreated: number;
  categoriesCreated: number;
}

export async function extendChartCore(orgId: string, actor: string, input: unknown, options: NowOption = {}): Promise<UiResult<ChartExtendDto>> {
  try {
    const { idempotencyKey } = keySchema.parse(input);
    await assertBankCashEnabled(orgId);
    const r = await extendChart(orgId, actor, { idempotencyKey, ...options });
    return { ok: true, data: { accountsCreated: r.accountsCreated, categoriesCreated: r.categoriesCreated } };
  } catch (e) {
    return bankCashFailure(e, "Kontenplan ergänzen");
  }
}

/** Methoden, die der Methodenvorschlag kennt (Typ-Export fuer Komponenten). */
export type { AssetMethod };

/* ---------- Seitenzugang ---------- */

export type AccountingGate = { state: "NOT_SET_UP" } | { state: "OFF" } | { state: "ON"; bookkeepingStart: string };

/** Zustand der Buchhaltung fuer die Seiten: die Anlagen- und Wertabgabeseiten lesen nur bei eingeschalteter Buchhaltung. */
export async function loadAccountingGate(orgId: string): Promise<AccountingGate> {
  const s = await getAccountingSettings(orgId);
  if (s.setupCompletedAt === null || s.bookkeepingStart === null) return { state: "NOT_SET_UP" };
  if (!s.enabled) return { state: "OFF" };
  return { state: "ON", bookkeepingStart: berlinDateKey(s.bookkeepingStart) };
}
