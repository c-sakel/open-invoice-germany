/**
 * Serialisierer fuer `/api/v1/Project` und die MCP-Werkzeuge (`src/domain/project`). Beträge in Cent und netto, Dauern in Minuten.
 * `rights`: Bereiche des API-Schlüssels, `null` = alle. Umsatz, Kosten und Euro-Budget zeigt die Antwort wie die Oberfläche nur mit
 * Zugriff auf Rechnungen und Belege, sonst `null`.
 */
import "../openapi-zod-init"; // muss vor jedem z.object()-Aufruf hier stehen
import { z } from "zod";
import { projectBudget, type ProjectFigures } from "@/domain/project/figures";
import type { ProjectRow } from "@/domain/project/manage";
import { hasScope, type AreaRights } from "@/lib/auth/areas";
import { PROJECT_MONEY_SCOPE } from "@/lib/auth/entity-areas";
import { PROJECT_COLORS, PROJECT_STATUSES } from "@/schemas/project";
import { iso } from "./common";

export function serializeProject(p: ProjectRow, figures: ProjectFigures, rights: AreaRights | null) {
  const money = rights === null || hasScope(rights, PROJECT_MONEY_SCOPE, "READ");
  const budget = projectBudget(money ? p : { ...p, budgetCents: null }, figures);
  const only = (v: number): number | null => (money ? v : null);
  return {
    objectName: "Project" as const,
    id: p.id,
    number: p.number,
    name: p.name,
    customerId: p.customerId,
    customerName: p.customerName,
    color: p.color,
    status: p.status,
    startOn: p.startOn,
    endOn: p.endOn,
    budgetMinutes: p.budgetMinutes,
    budgetCents: p.budgetCents,
    rateCents: p.rateCents,
    note: p.note,
    figures: {
      minutes: figures.minutes,
      billableMinutes: figures.billableMinutes,
      openMinutes: figures.openMinutes,
      draftMinutes: figures.draftMinutes,
      billedMinutes: figures.billedMinutes,
      openCents: figures.openCents,
      billableCents: figures.billableCents,
      revenueCents: only(figures.revenueCents),
      receiptCents: only(figures.receiptCents),
      travelCents: only(figures.travelCents),
      costCents: only(figures.costCents),
      resultCents: only(figures.resultCents),
      missing: only(figures.missing),
      budgetMinutesPercent: budget.hours?.percent ?? null,
      budgetCentsPercent: budget.euro?.percent ?? null,
      budgetLevel: budget.level,
    },
    createdAt: iso(p.createdAt),
    updatedAt: iso(p.updatedAt),
  };
}

const money = (what: string) => z.number().int().nullable().describe(`${what}; null, wenn der Schlüssel Rechnungen oder Belege nicht ansehen darf`);
const percent = z.number().int().nullable().describe("Verbrauch in Prozent, null = kein Budget");
export const projectSchema = z.object({
  objectName: z.literal("Project"),
  id: z.string(),
  number: z.string().nullable(),
  name: z.string(),
  customerId: z.string().nullable(),
  customerName: z.string().nullable(),
  color: z.enum(PROJECT_COLORS),
  status: z.enum(PROJECT_STATUSES),
  startOn: z.string().nullable(),
  endOn: z.string().nullable(),
  budgetMinutes: z.number().int().nullable(),
  budgetCents: z.number().int().nullable(),
  rateCents: z.number().int().nullable(),
  note: z.string().nullable(),
  figures: z
    .object({
      minutes: z.number().int().describe("alle erfassten Minuten"),
      billableMinutes: z.number().int(),
      openMinutes: z.number().int().describe("abrechenbar und noch auf keiner Rechnung"),
      draftMinutes: z.number().int().describe("auf einem Rechnungsentwurf"),
      billedMinutes: z.number().int().describe("auf einer fertigen Rechnung"),
      openCents: z.number().int(),
      billableCents: z.number().int().describe("Wert aller abrechenbaren Stunden"),
      revenueCents: money("fertige Rechnungen, Gutschriften und Stornos negativ"),
      receiptCents: money("Eingangsbelege"),
      travelCents: money("Fahrten ohne eigenen Beleg"),
      costCents: money("Belege und Fahrten, ohne eigene Arbeitszeit"),
      resultCents: money("Umsatz minus Kosten"),
      missing: money("Belege ohne Datum oder Betrag und Fremdwährung ohne Kurs; fehlen in den Summen"),
      budgetMinutesPercent: percent,
      budgetCentsPercent: percent.describe("Verbrauch in Prozent, null = kein Budget oder kein Zugriff auf Rechnungen und Belege"),
      budgetLevel: z.enum(["ok", "warn", "over"]).nullable(),
    })
    .describe("Kennzahlen netto über die ganze Laufzeit"),
  createdAt: z.string().nullable(),
  updatedAt: z.string().nullable(),
});
