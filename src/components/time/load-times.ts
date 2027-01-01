/** Ladehilfen für Seiten mit Zeiten (Server): Einstellungen für `TimesProvider` und die laufende Uhr. */
import { projectFilterOptions } from "@/domain/project/manage";
import { lastRates, recentActivities, runningTimer } from "@/domain/time/entries";
import { timePeople } from "@/domain/time/people";
import { BERLIN_TZ, berlinDateKey } from "@/lib/berlin-time";
import type { TimerView } from "./TimerCard";
import type { TimesConfig } from "./TimesProvider";

export async function loadTimesConfig(orgId: string, me: string, now: Date, projectId?: string): Promise<TimesConfig> {
  const [projects, rates, activities, people] = await Promise.all([projectFilterOptions(orgId), lastRates(orgId), recentActivities(orgId, projectId), timePeople(orgId, now)]);
  return { projects, rates, activities, people, me, today: berlinDateKey(now), ...(projectId === undefined ? {} : { projectId }) };
}

export async function loadTimerView(orgId: string, me: string, now: Date): Promise<TimerView | null> {
  const timer = await runningTimer(orgId, me);
  if (!timer) return null;
  const started = new Intl.DateTimeFormat("de-DE", { weekday: "short", hour: "2-digit", minute: "2-digit", timeZone: BERLIN_TZ }).format(timer.startedAt);
  return {
    customerName: timer.customerName, projectId: timer.projectId, projectName: timer.projectName, projectColor: timer.projectColor, activity: timer.activity,
    elapsedMs: now.getTime() - timer.startedAt.getTime(), startedLabel: `${started} Uhr`,
  };
}
