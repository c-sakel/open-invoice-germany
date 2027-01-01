/**
 * Versand an die Steuerberatung, Einstellungen je Firma: Adresse, Auswahl der Auswertungen und die Automatik. Ohne
 * gespeicherte Zeile gibt es keine Adresse und keinen Versand; die Automatik ist ohne ausdrückliches Einschalten aus.
 */
import { dbInternal } from "@/lib/db";
import { lockOrganization } from "@/lib/db-lock";
import { withChangeLogRetry } from "@/lib/chain-retry";
import { berlinParts } from "@/lib/berlin-time";
import { appendChangeLog } from "@/domain/audit";
import { advisorSettingsSchema, type AdvisorSettingsInput } from "@/schemas/advisor-report";
import { SENDABLE_KINDS, type SendableKind } from "../files/kinds";

export const ADVISOR_SETTINGS_ENTITY = "ADVISOR_REPORT_SETTINGS";
export const DEFAULT_ADVISOR_KINDS: readonly SendableKind[] = ["bwa", "umsatzsteuer", "salden", "offene-posten"];

export interface AdvisorSettings {
  /** null: noch nichts hinterlegt. */
  email: string | null;
  kinds: SendableKind[];
  includeCsv: boolean;
  autoEnabled: boolean;
  autoDay: number;
  lastAutoPeriod: string | null;
}

export function parseKinds(json: string): SendableKind[] {
  try {
    const v: unknown = JSON.parse(json);
    return Array.isArray(v) ? SENDABLE_KINDS.filter((k) => v.includes(k)) : [];
  } catch {
    return [];
  }
}

export async function getAdvisorSettings(orgId: string): Promise<AdvisorSettings> {
  const row = await dbInternal.advisorReportSettings.findUnique({ where: { orgId } });
  if (!row) return { email: null, kinds: [...DEFAULT_ADVISOR_KINDS], includeCsv: true, autoEnabled: false, autoDay: 10, lastAutoPeriod: null };
  const kinds = parseKinds(row.kindsJson);
  return { email: row.email, kinds: kinds.length === 0 ? [...DEFAULT_ADVISOR_KINDS] : kinds, includeCsv: row.includeCsv, autoEnabled: row.autoEnabled, autoDay: row.autoDay, lastAutoPeriod: row.lastAutoPeriod };
}

/** Vormonat als `JJJJ-MM`. */
export function previousMonthKey(now: Date): string {
  const { year, month } = berlinParts(now);
  return month === 1 ? `${year - 1}-12` : `${year}-${String(month - 1).padStart(2, "0")}`;
}

/** Nächster automatischer Versand: Tag (ISO) und Monat, der verschickt wird; null bei ausgeschalteter Automatik. */
export function nextAutoSend(s: Pick<AdvisorSettings, "autoEnabled" | "autoDay" | "lastAutoPeriod">, now: Date): { day: string; period: string } | null {
  if (!s.autoEnabled) return null;
  const { year, month, day } = berlinParts(now);
  const two = (n: number): string => String(n).padStart(2, "0");
  const target = previousMonthKey(now);
  if (s.lastAutoPeriod !== target) return { day: `${year}-${two(month)}-${two(Math.max(day, s.autoDay))}`, period: target };
  const next = month === 12 ? { year: year + 1, month: 1 } : { year, month: month + 1 };
  return { day: `${next.year}-${two(next.month)}-${two(s.autoDay)}`, period: `${year}-${two(month)}` };
}

export async function saveAdvisorSettings(orgId: string, raw: AdvisorSettingsInput, actor: string, opts: { now?: Date } = {}): Promise<AdvisorSettings> {
  const v = advisorSettingsSchema.parse(raw);
  const now = opts.now ?? new Date();
  await withChangeLogRetry(() =>
    dbInternal.$transaction(async (tx) => {
      await lockOrganization(tx, orgId);
      const before = await tx.advisorReportSettings.findUnique({ where: { orgId } });
      // Beim Einschalten nach dem Stichtag gilt der Vormonat als erledigt: Speichern verschickt nie sofort eine E-Mail.
      const justEnabled = v.autoEnabled && !(before?.autoEnabled ?? false);
      const passed = berlinParts(now).day >= v.autoDay;
      const data = {
        email: v.email,
        kindsJson: JSON.stringify(v.kinds),
        includeCsv: v.includeCsv,
        autoEnabled: v.autoEnabled,
        autoDay: v.autoDay,
        updatedBy: actor,
        ...(passed && (justEnabled || (v.autoEnabled && before !== null && before.autoDay !== v.autoDay)) ? { lastAutoPeriod: previousMonthKey(now) } : {}),
      };
      await tx.advisorReportSettings.upsert({ where: { orgId }, create: { orgId, ...data }, update: data });
      await appendChangeLog(tx, {
        orgId,
        entity: ADVISOR_SETTINGS_ENTITY,
        entityId: orgId,
        action: before === null ? "CREATE" : "UPDATE",
        actor,
        at: now,
        diff: {
          before: before === null ? null : { email: before.email, kinds: parseKinds(before.kindsJson), includeCsv: before.includeCsv, autoEnabled: before.autoEnabled, autoDay: before.autoDay },
          after: { email: v.email, kinds: v.kinds, includeCsv: v.includeCsv, autoEnabled: v.autoEnabled, autoDay: v.autoDay },
        },
      });
    }),
  );
  return getAdvisorSettings(orgId);
}
