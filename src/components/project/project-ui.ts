/** Farben, Ampel, Auswahltexte und Filterfeld rund um Projekte (rein). */
import type { FilterField } from "@/components/list/FilterBar";
import type { BudgetLevel, ProjectOption } from "@/domain/project/label";
import { WITHOUT_PROJECT, type ProjectColor } from "@/schemas/project";

const DOT: Record<ProjectColor, string> = { blue: "bg-pen", teal: "bg-teal", green: "bg-ledger", orange: "bg-seal", red: "bg-stamp", violet: "bg-vio", gray: "bg-ink-muted" };
export const COLOR_LABEL: Record<ProjectColor, string> = { blue: "Blau", teal: "Türkis", green: "Grün", orange: "Orange", red: "Rot", violet: "Violett", gray: "Grau" };
export const dotClass = (color: string): string => DOT[color as ProjectColor] ?? DOT.gray;

export const LEVEL_TEXT: Record<BudgetLevel, string> = { ok: "Im Budget", warn: "Budget fast aufgebraucht", over: "Über dem Budget" };
export const LEVEL_BAR: Record<BudgetLevel, string> = { ok: "bg-ledger", warn: "bg-seal", over: "bg-stamp" };
export const LEVEL_TONE: Record<BudgetLevel, string> = { ok: "text-ledger", warn: "text-seal", over: "text-stamp" };

const SUFFIX: Record<string, string> = { PAUSED: " (pausiert)", DONE: " (abgeschlossen)" };
/** Name in der Auswahl, mit Kunde, damit zwei gleichnamige Projekte zu unterscheiden sind. */
export const projectOptionText = (o: ProjectOption, withCustomer = true): string => `${o.label}${withCustomer && o.customerName ? `, ${o.customerName}` : ""}${SUFFIX[o.status] ?? ""}`;

/** Filter einer Liste; ohne Projekte kein Feld. */
export function projectField(name: string, options: readonly ProjectOption[]): FilterField[] {
  if (options.length === 0) return [];
  return [{ type: "select", name, label: "Projekt", options: [...options.map((o) => ({ value: o.id, label: projectOptionText(o) })), { value: WITHOUT_PROJECT, label: "ohne Projekt" }] }];
}
