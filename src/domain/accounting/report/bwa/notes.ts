/**
 * Hinweise zu BWA und GuV: was im Ergebnis noch fehlen kann. Nur Tatsachen aus den Daten (offene Buchungen, Abschreibung
 * noch nicht gebucht, laufender Zeitraum), dazu zwei feste Hinweise zu fehlenden Abgrenzungen und zur Vorerfassung.
 */
import { dbInternal } from "@/lib/db";
import { berlinMidnight } from "@/lib/berlin-time";
import { formatCents } from "@/lib/money";
import { AccountingError } from "../../errors";
import { previewDepreciation } from "../../asset/depreciation-run";
import { periodMonths, type ResultPeriod } from "./period";

export interface ReportNote {
  key: "provisional" | "accruals" | "running" | "open_tasks" | "no_depreciation" | "unassigned";
  text: string;
  /** Wo es sich erledigen lässt; null bei reinen Hinweisen. */
  href: string | null;
  action: string | null;
}

/** Noch nicht gebuchte Abschreibung des Jahres; 0 ohne Anlagen oder wenn sich die Vorschau nicht rechnen lässt. */
async function pendingDepreciation(orgId: string, year: number, now: Date): Promise<number> {
  if ((await dbInternal.fixedAsset.count({ where: { orgId } })) === 0) return 0;
  try {
    return (await previewDepreciation(orgId, year, { now })).totalCents;
  } catch (e) {
    if (e instanceof AccountingError) return 0;
    throw e;
  }
}

export async function resultNotes(orgId: string, c: { year: number; period: ResultPeriod; now: Date; unassigned: boolean }): Promise<ReportNote[]> {
  const notes: ReportNote[] = [];
  const end = berlinMidnight(c.year, periodMonths(c.period).to + 1, 1);
  if (c.now < end) notes.push({ key: "running", text: "Der Zeitraum läuft noch. Die Zahlen ändern sich bis zum Ende.", href: null, action: null });

  const open = await dbInternal.postingTask.count({ where: { orgId, status: { in: ["PENDING", "BLOCKED"] } } });
  if (open > 0) notes.push({ key: "open_tasks", text: open === 1 ? "Ein Beleg ist noch nicht gebucht und fehlt in den Zahlen." : `${open} Belege sind noch nicht gebucht und fehlen in den Zahlen.`, href: "/buchhaltung/klaeren", action: "Jetzt klären" });

  const depreciation = await pendingDepreciation(orgId, c.year, c.now);
  if (depreciation > 0) notes.push({ key: "no_depreciation", text: `Die Abschreibung für ${c.year} ist noch nicht gebucht (${formatCents(depreciation)}). Ohne sie sieht das Jahresergebnis zu gut aus.`, href: `/buchhaltung/anlagen/afa?year=${c.year}`, action: "Abschreibung ansehen" });

  if (c.unassigned) notes.push({ key: "unassigned", text: "Einige Konten haben keine feste Zeile. Sie stehen unter „Noch nicht zugeordnet“ und zählen im Ergebnis mit.", href: null, action: null });
  notes.push({ key: "accruals", text: "Jahresbeträge wie Versicherungen stehen in dem Monat, in dem sie gebucht sind. Sie sind nicht auf zwölf Monate verteilt. Lagerbestände und Rückstellungen fehlen, solange sie niemand gebucht hat.", href: null, action: null });
  notes.push({ key: "provisional", text: "Es zählt das Datum der Rechnung, nicht der Tag der Zahlung. Die Zahlen sind vorläufig, verbindlich ist die Buchführung der Kanzlei.", href: null, action: null });
  return notes;
}
