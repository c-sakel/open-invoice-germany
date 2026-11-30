/**
 * Serverseitige Bausteine der Auswertungsseiten: Freigabe der Buchhaltung, Jahr-/Zeitraum-Parameter, festgehaltene
 * Meldungen mit Abweichung. Beim Rendern wird nichts geschrieben.
 */
import { prisma } from "@/lib/db";
import { berlinParts } from "@/lib/berlin-time";
import { AccountingError } from "@/domain/accounting/errors";
import { getAccountingSettings } from "@/domain/accounting/settings";
import { getReportDeviation, listSnapshots, SNAPSHOT_BLOCK_TEXT, type ReportDeviation, type SnapshotBlockReason } from "@/domain/accounting/report/snapshot";
import type { ReportKind } from "@/schemas/accounting-report";
import { reportErrorMessage } from "./report-core";
import type { SnapshotRowDto } from "./SnapshotPanel";

type SearchParams = Record<string, string | string[] | undefined>;

export interface ReportContext {
  setUp: boolean;
  enabled: boolean;
  year: number;
  /** Nur bei ausdrücklicher Angabe (sonst gilt das Berichtsjahr). */
  formYear: number | undefined;
  years: number[];
  zmPeriod: "MONTH" | "QUARTER" | null;
  now: Date;
  today: { year: number; month: number };
}

function first(v: string | string[] | undefined): string | undefined {
  const s = Array.isArray(v) ? v[0] : v;
  return s === undefined || s === "" ? undefined : s;
}

function yearParam(v: string | undefined): number | undefined {
  if (v === undefined || !/^\d{4}$/.test(v)) return undefined;
  const n = Number(v);
  return n >= 2000 && n <= 2999 ? n : undefined;
}

/** Einstellungen, Geschäftsjahre und Parameter (`year`, `formYear`); ungültige Parameter fallen auf die Vorgabe zurück. */
export async function loadReportContext(orgId: string, sp: SearchParams, now: Date = new Date()): Promise<ReportContext> {
  const settings = await getAccountingSettings(orgId);
  const setUp = settings.setupCompletedAt !== null;
  const enabled = setUp && settings.enabled;
  const rows = setUp ? await prisma.fiscalYear.findMany({ where: { orgId }, select: { year: true }, orderBy: { year: "asc" } }) : [];
  const today = berlinParts(now);
  const years = rows.map((r) => r.year);
  if (years.length === 0) years.push(today.year);
  const wanted = yearParam(first(sp.year));
  const year = wanted ?? (years.includes(today.year) ? today.year : (years[years.length - 1] ?? today.year));
  return { setUp, enabled, year, formYear: yearParam(first(sp.formYear)), years: years.includes(year) ? years : [...years, year].sort((a, b) => a - b), zmPeriod: settings.zmPeriod, now, today: { year: today.year, month: today.month } };
}

export function firstParam(sp: SearchParams, name: string): string | undefined {
  return first(sp[name]);
}

/** Fester Text, wenn die Auswertung nicht berechnet werden kann (Fehler der Domain); andere Fehler gehen weiter. */
export function reportErrorText(e: unknown): string {
  if (e instanceof AccountingError) return reportErrorMessage(e.code, e.details);
  throw e;
}

export function blockTextFor(reason: SnapshotBlockReason | null): string | null {
  return reason === null ? null : SNAPSHOT_BLOCK_TEXT[reason];
}

export interface SnapshotPanelData {
  snapshots: SnapshotRowDto[];
  deviation: ReportDeviation | null;
}

/** Festgehaltene Meldungen des Zeitraums und, wenn es welche gibt, die Abweichung zur Neuberechnung. */
export async function loadSnapshotPanelData(orgId: string, kind: ReportKind, year: number, periodKey: string, formYear: number | null, now: Date): Promise<SnapshotPanelData> {
  const views = await listSnapshots(orgId, { kind, year, periodKey });
  const snapshots: SnapshotRowDto[] = views.map((v) => ({ id: v.id, createdAt: v.createdAt, corrected: v.corrected, formVersion: v.formVersion, partial: v.partial, valuesSha256: v.valuesSha256 }));
  if (views.length === 0) return { snapshots, deviation: null };
  try {
    const deviation = await getReportDeviation(orgId, { kind, year, periodKey, ...((kind === "USTVA" || kind === "EUER") && formYear !== null ? { formYear } : {}) }, { now });
    return { snapshots, deviation };
  } catch (e) {
    // Die Meldungen bleiben sichtbar, auch wenn die Neuberechnung fehlschlägt (z. B. Formulartabelle fehlt).
    if (e instanceof AccountingError) return { snapshots, deviation: null };
    throw e;
  }
}
