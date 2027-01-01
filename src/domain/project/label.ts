/** Anzeige, Ampel und Stundensatz eines Projekts (rein, auch im Formular). */
import type { ProjectStatus } from "@/schemas/project";

export interface ProjectName {
  number: string | null;
  name: string;
}
export const projectLabel = (p: ProjectName): string => (p.number === null ? p.name : `${p.number} ${p.name}`);

export const PROJECT_STATUS_LABEL: Record<ProjectStatus, string> = { ACTIVE: "Aktiv", PAUSED: "Pausiert", DONE: "Abgeschlossen" };

/** Auswahl für ein Feld. */
export interface ProjectOption {
  id: string;
  label: string;
  color: string;
  status: string;
  customerId: string | null;
  customerName: string | null;
  rateCents: number | null;
}

/** Auswählbar: aktive Projekte und das schon gewählte. */
export function selectableProjects<T extends Pick<ProjectOption, "id" | "status">>(options: readonly T[], currentId: string | null = null): T[] {
  return options.filter((o) => o.status === "ACTIVE" || o.id === currentId);
}

/** Passt zum gewählten Kunden: Projekt ohne Kunden oder mit genau diesem; das schon gewählte bleibt immer sichtbar. */
export function fittingProjects<T extends Pick<ProjectOption, "id" | "customerId">>(options: readonly T[], customerId: string | null, currentId: string | null = null): T[] {
  return options.filter((o) => o.id === currentId || customerId === null || o.customerId === null || o.customerId === customerId);
}

/** Ab diesem Anteil am Budget wird die Ampel gelb, über 100 % rot. */
export const BUDGET_WARN_PERCENT = 80;
export type BudgetLevel = "ok" | "warn" | "over";

/** Anteil in ganzen Prozent, abgerundet; 100,5 % ergibt 100 und ist trotzdem „über“. */
export function budgetUse(used: number, budget: number): { percent: number; level: BudgetLevel } {
  const percent = Math.floor((Math.max(0, used) * 100) / budget);
  return { percent, level: used > budget ? "over" : percent >= BUDGET_WARN_PERCENT ? "warn" : "ok" };
}

/** Schlechteste der beiden Ampeln; `null` ohne Budget. */
export function worstLevel(levels: readonly (BudgetLevel | null)[]): BudgetLevel | null {
  return levels.includes("over") ? "over" : levels.includes("warn") ? "warn" : levels.includes("ok") ? "ok" : null;
}

/**
 * Vorschlag für den Stundensatz: Projekt, sonst zuletzt beim Kunden, sonst zuletzt überhaupt. 0 am Projekt heißt „wird nicht
 * berechnet“. `undefined` = nichts bekannt.
 */
export function proposedRate(project: { rateCents: number | null } | null | undefined, customerId: string | null, rates: Readonly<Record<string, number>>): number | undefined {
  return project?.rateCents ?? (customerId === null ? undefined : rates[customerId]) ?? rates[""];
}
