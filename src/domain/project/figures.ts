/**
 * Kennzahlen je Projekt: Stunden, Umsatz, Kosten, Ergebnis und Budget. Rein lesend, netto, über die ganze Laufzeit.
 *
 * Umsatz = fertige Rechnungen des Projekts (Gutschriften und Stornos negativ, Entwürfe zählen nicht). Kosten = Eingangsbelege und
 * Fahrten des Projekts; eine als Eigenbeleg gebuchte Fahrt zählt nur einmal. Die eigene Arbeitszeit ist keine Ausgabe und steht
 * deshalb nicht in den Kosten. Das Euro-Budget wird vom Wert der abrechenbaren Stunden und von den Kosten verbraucht.
 */
import { dbInternal } from "@/lib/db";
import { chunkIds } from "@/lib/id-filter";
import { inEuro } from "@/domain/reporting/actuals";
import { countsAsExpense, readReceipt, RECEIPT_SELECT, receiptNetCents } from "@/domain/reporting/receipts";
import { signedRevenueShareCents } from "@/domain/reporting/revenue";
import { timeCents } from "@/domain/time/calc";
import { budgetUse, worstLevel, type BudgetLevel } from "./label";

export interface ProjectFigures {
  minutes: number;
  billableMinutes: number;
  /** Auf einer fertigen Rechnung. */
  billedMinutes: number;
  /** Auf einem Rechnungsentwurf. */
  draftMinutes: number;
  /** Abrechenbar und noch auf keiner Rechnung. */
  openMinutes: number;
  openCents: number;
  /** Wert aller abrechenbaren Stunden. */
  billableCents: number;
  revenueCents: number;
  invoiceCount: number;
  receiptCents: number;
  travelCents: number;
  costCents: number;
  resultCents: number;
  /** Belege ohne Datum oder Betrag und Beträge in fremder Währung ohne Kurs: fehlen in den Summen. */
  missing: number;
}
export interface ProjectBudget {
  hours: { used: number; budget: number; percent: number; level: BudgetLevel } | null;
  euro: { used: number; budget: number; percent: number; level: BudgetLevel } | null;
  level: BudgetLevel | null;
}

const zero = (): ProjectFigures => ({
  minutes: 0, billableMinutes: 0, billedMinutes: 0, draftMinutes: 0, openMinutes: 0, openCents: 0, billableCents: 0, revenueCents: 0, invoiceCount: 0, receiptCents: 0,
  travelCents: 0, costCents: 0, resultCents: 0, missing: 0,
});

/** Kennzahlen für die genannten Projekte; jedes bekommt einen Eintrag, auch ohne Daten. */
export async function projectFigures(orgId: string, projectIds: readonly string[]): Promise<Map<string, ProjectFigures>> {
  const out = new Map(projectIds.map((id) => [id, zero()]));
  const org = await dbInternal.organization.findUnique({ where: { id: orgId }, select: { smallBusiness: true } });
  for (const ids of chunkIds(projectIds)) {
    const where = { orgId, projectId: { in: ids } };
    const [times, invoices, receipts, trips] = await Promise.all([
      dbInternal.timeEntry.findMany({ where, select: { projectId: true, minutes: true, rateCents: true, billable: true, invoice: { select: { status: true } } } }),
      dbInternal.invoice.findMany({
        where: { ...where, status: { not: "DRAFT" } },
        select: { projectId: true, currency: true, type: true, netTotalCents: true, grossTotalCents: true, payableCents: true, roundingCents: true, fxRateMicros: true, fxOverrideMicros: true },
      }),
      dbInternal.incomingInvoice.findMany({ where, select: { ...RECEIPT_SELECT, projectId: true } }),
      dbInternal.travelEntry.findMany({ where, select: { projectId: true, amountCents: true, receipt: { select: { projectId: true } } } }),
    ]);
    for (const t of times) {
      const f = out.get(t.projectId!)!;
      f.minutes += t.minutes;
      if (!t.billable) continue;
      const cents = timeCents(t.minutes, t.rateCents);
      f.billableMinutes += t.minutes;
      f.billableCents += cents;
      if (t.invoice === null) {
        f.openMinutes += t.minutes;
        f.openCents += cents;
      } else if (t.invoice.status === "DRAFT") f.draftMinutes += t.minutes;
      else if (t.invoice.status !== "CANCELLED") f.billedMinutes += t.minutes;
    }
    for (const i of invoices) {
      const f = out.get(i.projectId!)!;
      const v = inEuro(signedRevenueShareCents(i), i);
      f.invoiceCount++;
      if (v.currency === "EUR") f.revenueCents += v.cents;
      else f.missing++;
    }
    for (const row of receipts) {
      const f = out.get(row.projectId!)!;
      const r = readReceipt(row);
      if (!countsAsExpense(r)) continue;
      if (r.grossCents === null || r.currency !== "EUR") f.missing++;
      else f.receiptCents += receiptNetCents(r, org?.smallBusiness ?? false);
    }
    for (const t of trips) if (t.receipt?.projectId !== t.projectId) out.get(t.projectId!)!.travelCents += t.amountCents;
  }
  for (const f of out.values()) {
    f.costCents = f.receiptCents + f.travelCents;
    f.resultCents = f.revenueCents - f.costCents;
  }
  return out;
}

export function projectBudget(p: { budgetMinutes: number | null; budgetCents: number | null }, f: ProjectFigures): ProjectBudget {
  const line = (used: number, budget: number | null) => (budget === null ? null : { used, budget, ...budgetUse(used, budget) });
  const hours = line(f.minutes, p.budgetMinutes);
  const euro = line(f.billableCents + f.costCents, p.budgetCents);
  return { hours, euro, level: worstLevel([hours?.level ?? null, euro?.level ?? null]) };
}
