/**
 * Vergangene Monate von selbst abschliessen (Standard aus): zum Ende des Folgemonats, frueher mit mindestens
 * `AUTO_CLOSE_WARN_DAYS` Tagen Vorwarnung. Abgeschlossen wird ueber den Perioden-Dienst mit denselben Regeln wie von Hand, und nur,
 * wenn im Monat nichts mehr offen ist (Buchungsaufgaben, Belege, Bankumsaetze); sonst gibt es eine Meldung, und der Monat bleibt
 * offen. Ein wieder geoeffneter Monat wird erneut angekuendigt, bevor er schliesst.
 */
import { dbInternal } from "@/lib/db";
import { lockOrganization } from "@/lib/db-lock";
import { withChangeLogRetry } from "@/lib/chain-retry";
import { berlinMidnight, berlinParts } from "@/lib/berlin-time";
import { appendChangeLog } from "@/domain/audit";
import { createNotification } from "@/domain/notifications/create";
import { loadNotificationSettings } from "@/domain/notifications/settings";
import { autoCloseSchema } from "@/schemas/accounting";
import { AccountingError } from "./errors";
import { closePeriod, listPeriods } from "./period";
import { ACCOUNTING_SETTINGS_ENTITY } from "./setup";

export const AUTO_CLOSE_WARN_DAYS = 7;
const DAY_MS = 86_400_000;
const LINK = "/buchhaltung/perioden";
const MONTHS = ["Januar", "Februar", "März", "April", "Mai", "Juni", "Juli", "August", "September", "Oktober", "November", "Dezember"];

const indexOf = (d: Date): number => {
  const { year, month } = berlinParts(d);
  return year * 12 + month - 1;
};
const keyOf = (i: number): string => `${Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, "0")}`;
const indexOfKey = (k: string | null): number => (k === null ? Number.NEGATIVE_INFINITY : Number(k.slice(0, 4)) * 12 + Number(k.slice(5, 7)) - 1);
const labelOf = (i: number): string => `${MONTHS[i % 12]} ${Math.floor(i / 12)}`;
const rangeLabel = (a: number, b: number): string => (a === b ? labelOf(a) : `${labelOf(a)} bis ${labelOf(b)}`);

export async function getAutoClose(orgId: string): Promise<boolean> {
  return (await dbInternal.accountingSettings.findUnique({ where: { orgId }, select: { autoCloseMonths: true } }))?.autoCloseMonths ?? false;
}

export async function setAutoClose(orgId: string, raw: unknown, actor: string, options: { now?: Date } = {}): Promise<boolean> {
  const parsed = autoCloseSchema.safeParse(raw);
  const who = actor.trim();
  if (!parsed.success || who.length === 0 || who.length > 200) throw new AccountingError("VALIDATION");
  const enabled = parsed.data.enabled;
  await withChangeLogRetry(() =>
    dbInternal.$transaction(async (tx) => {
      await lockOrganization(tx, orgId);
      const row = await tx.accountingSettings.findUnique({ where: { orgId }, select: { id: true, autoCloseMonths: true, setupCompletedAt: true } });
      if (!row || !row.setupCompletedAt) throw new AccountingError("NOT_SET_UP");
      if (row.autoCloseMonths === enabled) return;
      // Neu eingeschaltet: nichts ist angekuendigt, auch alte Monate bekommen erst ihre Vorwarnung.
      await tx.accountingSettings.update({ where: { orgId }, data: { autoCloseMonths: enabled, autoCloseWarnedMonth: null, autoCloseWarnedAt: null }, select: { id: true } });
      await appendChangeLog(tx, { orgId, entity: ACCOUNTING_SETTINGS_ENTITY, entityId: row.id, action: "AUTO_CLOSE", actor: who, at: options.now ?? new Date(), diff: { from: row.autoCloseMonths, to: enabled } });
    }),
  );
  return enabled;
}

/** Juengster Monat, der jetzt angekuendigt werden darf: in den letzten sieben Tagen des Monats schon der Vormonat. */
export function warnTarget(now: Date): number {
  const { year, month, day } = berlinParts(now);
  const current = year * 12 + month - 1;
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return day > lastDay - AUTO_CLOSE_WARN_DAYS ? current - 1 : current - 2;
}

/** Tag, an dem der angekuendigte Abschluss fruehestens laeuft. */
function closeDay(target: number, now: Date): Date {
  const monthEnd = berlinMidnight(Math.floor(target / 12), (target % 12) + 3, 1);
  return new Date(Math.max(monthEnd.getTime(), now.getTime() + AUTO_CLOSE_WARN_DAYS * DAY_MS));
}

const german = (d: Date): string => new Intl.DateTimeFormat("de-DE", { day: "numeric", month: "long", year: "numeric", timeZone: "Europe/Berlin" }).format(d);

async function autoCloseOrg(orgId: string, now: Date, out: AutoCloseResult): Promise<void> {
  const s = await dbInternal.accountingSettings.findUniqueOrThrow({ where: { orgId }, select: { bookkeepingStart: true, autoCloseWarnedMonth: true, autoCloseWarnedAt: true } });
  if (s.bookkeepingStart === null) return;
  const target = warnTarget(now);
  const first = indexOf(s.bookkeepingStart);
  const rows = await dbInternal.accountingPeriod.findMany({ where: { orgId }, select: { year: true, month: true, status: true, reopenedAt: true } });
  const byIndex = new Map(rows.map((r) => [r.year * 12 + r.month - 1, r]));
  const open: number[] = [];
  for (let i = first; i <= target; i++) if (byIndex.get(i)?.status !== "CLOSED") open.push(i);
  if (open.length === 0) return;
  const notify = (await loadNotificationSettings(orgId)).enabledTypes.includes("PERIOD_AUTO_CLOSE");
  const warnedTo = indexOfKey(s.autoCloseWarnedMonth);
  const warnedAt = s.autoCloseWarnedAt;
  const unannounced = (i: number): boolean => {
    const reopened = byIndex.get(i)?.reopenedAt;
    return warnedAt === null || i > warnedTo || (reopened != null && reopened > warnedAt);
  };

  // Abschliessen: der Reihe nach, was lange genug angekuendigt ist.
  const due = warnedAt !== null && now.getTime() - warnedAt.getTime() >= AUTO_CLOSE_WARN_DAYS * DAY_MS ? open.filter((i) => i <= indexOf(now) - 2) : [];
  for (const i of due) {
    if (unannounced(i)) break;
    const [year, month] = [Math.floor(i / 12), (i % 12) + 1];
    const view = (await listPeriods(orgId, { year }))[month - 1];
    const left = view.openTasks + view.blockedTasks + view.unbookedDocuments + view.openBankTransactions;
    let blocked = left > 0;
    if (!blocked) {
      try {
        await closePeriod(orgId, year, month, "scheduler", { now });
        out.closed++;
        continue;
      } catch (e) {
        if (!(e instanceof AccountingError)) throw e;
        blocked = true;
      }
    }
    out.blocked++;
    if (notify) {
      await createNotification({
        orgId,
        type: "PERIOD_AUTO_CLOSE",
        title: `${labelOf(i)} ist noch nicht abgeschlossen`,
        body: left > 0 ? `${left} ${left === 1 ? "Vorgang ist" : "Vorgänge sind"} noch offen. Danach schließt das Programm den Monat von selbst ab.` : "Der Monat ließ sich nicht abschließen. Sieh ihn dir bitte an.",
        link: LINK,
        dedupeKey: `PERIOD_AUTO_CLOSE:blocked:${keyOf(i)}`,
        at: now,
      });
    }
    return;
  }

  const fresh = open.filter(unannounced);
  if (fresh.length === 0) return;
  const last = fresh[fresh.length - 1];
  const day = closeDay(last, now);
  await dbInternal.accountingSettings.update({ where: { orgId }, data: { autoCloseWarnedMonth: keyOf(Math.max(last, Number.isFinite(warnedTo) ? warnedTo : last)), autoCloseWarnedAt: now }, select: { id: true } });
  out.warned++;
  if (notify) {
    await createNotification({
      orgId,
      type: "PERIOD_AUTO_CLOSE",
      title: `${rangeLabel(fresh[0], last)} wird am ${german(day)} abgeschlossen`,
      body: "Trag bis dahin nach, was noch fehlt. Danach kommt in diesen Zeitraum nichts mehr hinein.",
      link: LINK,
      dedupeKey: `PERIOD_AUTO_CLOSE:warn:${keyOf(last)}:${now.toISOString().slice(0, 10)}`,
      at: now,
    });
  }
}

export interface AutoCloseResult {
  orgs: number;
  closed: number;
  warned: number;
  blocked: number;
}

export async function runAutoCloseJob(now: Date): Promise<AutoCloseResult> {
  const out: AutoCloseResult = { orgs: 0, closed: 0, warned: 0, blocked: 0 };
  const orgs = await dbInternal.accountingSettings.findMany({ where: { enabled: true, autoCloseMonths: true, setupCompletedAt: { not: null } }, select: { orgId: true }, orderBy: { orgId: "asc" } });
  const errors: string[] = [];
  for (const { orgId } of orgs) {
    out.orgs++;
    try {
      await autoCloseOrg(orgId, now, out);
    } catch (e) {
      errors.push(`${orgId}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  if (errors.length > 0) throw new Error(errors.join("; "));
  return out;
}
