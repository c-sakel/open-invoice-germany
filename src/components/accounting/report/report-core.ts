/**
 * Kern der Server-Actions der Auswertungen: dieselben Domaindienste und Zod-Schemas wie REST/MCP (Meldung markieren nur
 * hier, D15), mit festen Texten für die Oberfläche. Organisation und Akteur kommen vom Aufrufer (Sitzung); die Freigabe
 * der Buchhaltung wird hier serverseitig noch einmal geprüft. Eingabeinhalt und Servertexte erscheinen nie in Meldungen;
 * unbekannte Fehler gehen nur über describeError ins Protokoll.
 */
import { ZodError } from "zod";
import { describeError } from "@/lib/safe-error";
import { NotFoundError } from "@/domain/errors";
import { AccountingError, ACCOUNTING_ERROR_MESSAGES, type AccountingErrorCode } from "@/domain/accounting/errors";
import { getAccountingSettings } from "@/domain/accounting/settings";
import { EUER_FORM_YEARS, USTVA_FORM_YEARS } from "@/domain/accounting/report/forms";
import { SNAPSHOT_BLOCK_REASONS, SNAPSHOT_BLOCK_TEXT, markReportSubmitted, type SnapshotBlockReason } from "@/domain/accounting/report/snapshot";
import { decideTenDay } from "@/domain/accounting/report/euer/ten-day";
import { snapshotMarkSchema, tenDayDecisionSchema } from "@/schemas/accounting-report";
import { firstError } from "@/lib/forms/issue-text";

export type UiResult<T> = { ok: true; data: T } | { ok: false; error: string };

interface NowOption {
  now?: Date;
}

export const NOT_FOUND_REPORT_TEXT = "Der Eintrag wurde nicht gefunden.";
export const GENERIC_REPORT_ERROR = "Die Aktion ist fehlgeschlagen. Details stehen im Serverprotokoll.";

/** Fester Text zu einem Fehler der Auswertung; Eingabeinhalt und Servertexte erscheinen nie. */
export function reportErrorMessage(code: AccountingErrorCode, details: readonly string[] = []): string {
  if (code === "SNAPSHOT_STATE") {
    const reason = details.find((d): d is SnapshotBlockReason => (SNAPSHOT_BLOCK_REASONS as readonly string[]).includes(d));
    return reason !== undefined ? SNAPSHOT_BLOCK_TEXT[reason] : ACCOUNTING_ERROR_MESSAGES.SNAPSHOT_STATE;
  }
  if (code === "FORM_YEAR_MISSING") {
    return `Für das gewählte Formularjahr liegt keine Formulartabelle vor. Bitte ein Formularjahr mit Tabelle wählen (vorhanden: Anlage EÜR ${EUER_FORM_YEARS.join(", ")}; Umsatzsteuer-Voranmeldung ${USTVA_FORM_YEARS.join(", ")}); ohne Tabelle gibt es keine Werte im Vordruck und keine Meldung.`;
  }
  if (code === "PREVIEW_CHANGED") return "Die Werte haben sich seit der Anzeige geändert. Bitte die Seite neu laden und die Werte erneut prüfen.";
  if (code === "ZM_PERIOD_MISSING") return "Der Meldezeitraum der Zusammenfassenden Meldung ist nicht festgelegt. Bitte unter Einstellungen → Buchhaltung monatlich oder vierteljährlich wählen.";
  return ACCOUNTING_ERROR_MESSAGES[code];
}

export function reportFailure(e: unknown, what: string): { ok: false; error: string } {
  if (e instanceof ZodError) return { ok: false, error: firstError(e.issues) };
  if (e instanceof AccountingError) return { ok: false, error: reportErrorMessage(e.code, e.details) };
  if (e instanceof NotFoundError) return { ok: false, error: NOT_FOUND_REPORT_TEXT };
  console.error(`Buchhaltung ${what}:`, describeError(e));
  return { ok: false, error: GENERIC_REPORT_ERROR };
}

/** Serverseitige Sperre: nur bei eingerichteter UND eingeschalteter Buchhaltung. */
export async function assertReportsEnabled(orgId: string): Promise<void> {
  const s = await getAccountingSettings(orgId);
  if (!s.setupCompletedAt) throw new AccountingError("NOT_SET_UP");
  if (!s.enabled) throw new AccountingError("NOT_ENABLED");
}

export interface MarkResultDto {
  id: string;
  kind: string;
  year: number;
  periodKey: string;
  corrected: boolean;
  replayed: boolean;
  createdAt: string;
}

/** Meldung als übermittelt markieren. Der Dienst rechnet unter Sperre neu und prüft den Werte-Hash und den Zeitraum. */
export async function markSubmittedCore(orgId: string, actor: string, input: unknown, options: NowOption = {}): Promise<UiResult<MarkResultDto>> {
  try {
    const v = snapshotMarkSchema.parse(input);
    await assertReportsEnabled(orgId);
    const r = await markReportSubmitted(orgId, v, actor, options);
    return { ok: true, data: { id: r.id, kind: r.kind, year: r.year, periodKey: r.periodKey, corrected: r.corrected, replayed: r.replayed, createdAt: r.createdAt } };
  } catch (e) {
    return reportFailure(e, "Meldung markieren");
  }
}

export interface TenDayResultDto {
  id: string;
  decision: "CONFIRMED" | "REVOKED";
  targetYear: number;
  dueDate: string;
  replayed: boolean;
}

/** 10-Tage-Regel: Zuordnung bestätigen oder widerrufen (Fälligkeitstag Pflicht). */
export async function decideTenDayCore(orgId: string, actor: string, input: unknown, options: NowOption = {}): Promise<UiResult<TenDayResultDto>> {
  try {
    const v = tenDayDecisionSchema.parse(input);
    await assertReportsEnabled(orgId);
    const r = await decideTenDay(orgId, v, actor, options);
    return { ok: true, data: { id: r.id, decision: r.decision, targetYear: r.targetYear, dueDate: r.dueDate, replayed: r.replayed } };
  } catch (e) {
    return reportFailure(e, "10-Tage-Regel");
  }
}
