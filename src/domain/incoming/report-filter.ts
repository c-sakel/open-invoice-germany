/**
 * Filter der Belegliste (Links aus den Auswertungen und Filterleiste): Belegdatum (`von`, `bis`, auch nur eines davon) und Kategorie der Kontierung (`kategorie`,
 * "ohne" = noch keine), Kostenstelle (`kostenstelle`, "none" = ohne). Trifft genau die Belege, die dort als Ausgabe zählen (ohne Abgelehnte und Dubletten).
 */
import type { Prisma } from "@/generated/prisma/client";
import { dbInternal } from "@/lib/db";
import { SYSTEM_CATEGORIES } from "@/domain/accounting/category/system-categories";
import { berlinMidnight } from "@/lib/berlin-time";
import { WITHOUT_CATEGORY } from "@/lib/incoming-category";
import { costCenterLabel } from "@/domain/cost-center/label";
import { projectLabel } from "@/domain/project/label";
import { costCenterWhere, WITHOUT_COST_CENTER } from "@/schemas/cost-center";
import { projectWhere, WITHOUT_PROJECT } from "@/schemas/project";
import { addIsoDays, addIsoMonths, formatIsoDayDe, isIsoDay } from "@/lib/iso-day";

export { WITHOUT_CATEGORY };
const MAX_PARTS = 400;
/** Grenzen für Handeingaben bei offenem Zeitraum (Suche nach Datumsanfängen). */
const OPEN_FROM = "2000-01-01";
const OPEN_TO = "2099-12-31";

/** Datumsanfänge, die zusammen genau `from` bis `to` treffen: ganze Jahre, ganze Monate, sonst Tage. */
export function isoPrefixes(from: string, to: string): string[] {
  const out: string[] = [];
  for (let day = from; day <= to && out.length < MAX_PARTS; ) {
    const [year, month] = [day.slice(0, 4), day.slice(0, 7)];
    const monthEnd = addIsoDays(addIsoMonths(`${month}-01`, 1), -1);
    if (day.endsWith("-01-01") && `${year}-12-31` <= to) {
      out.push(`${year}-`);
      day = addIsoDays(`${year}-12-31`, 1);
    } else if (day.endsWith("-01") && monthEnd <= to) {
      out.push(`${month}-`);
      day = addIsoDays(monthEnd, 1);
    } else {
      out.push(day);
      day = addIsoDays(day, 1);
    }
  }
  return out;
}

export interface IncomingReportFilter {
  where: Prisma.IncomingInvoiceWhereInput;
  params: Record<string, string>;
  label: string;
}

export async function incomingReportFilter(orgId: string, raw: { kategorie?: unknown; kostenstelle?: unknown; projekt?: unknown; von?: unknown; bis?: unknown }): Promise<IncomingReportFilter | null> {
  const text = (v: unknown): string => (typeof v === "string" ? v.trim() : "");
  const [key, von, bis] = [text(raw.kategorie).slice(0, 100), text(raw.von), text(raw.bis)];
  const category = key === "" || key === WITHOUT_CATEGORY ? null : ((await dbInternal.bookingCategory.findFirst({ where: { orgId, key }, select: { name: true } })) ?? SYSTEM_CATEGORIES.find((c) => c.key === key) ?? null);
  const and: Prisma.IncomingInvoiceWhereInput[] = [];
  const params: Record<string, string> = {};
  const labels: string[] = [];
  if (key === WITHOUT_CATEGORY || category !== null) {
    params.kategorie = key;
    labels.push(category === null ? "ohne Kategorie" : `Kategorie ${category.name}`);
    and.push(category === null ? { allocations: { none: {} }, bookedEntryId: null } : { allocations: { some: { categoryKey: key } } });
  }
  const center = text(raw.kostenstelle).slice(0, 64);
  const costCenter = center === "" || center === WITHOUT_COST_CENTER ? null : await dbInternal.costCenter.findFirst({ where: { orgId, id: center }, select: { number: true, name: true } });
  if (center === WITHOUT_COST_CENTER || costCenter !== null) {
    params.kostenstelle = center;
    labels.push(costCenter === null ? "ohne Kostenstelle" : `Kostenstelle ${costCenterLabel(costCenter)}`);
    and.push(costCenterWhere(center));
  }
  const projectId = text(raw.projekt).slice(0, 64);
  const project = projectId === "" || projectId === WITHOUT_PROJECT ? null : await dbInternal.project.findFirst({ where: { orgId, id: projectId }, select: { number: true, name: true } });
  if (projectId === WITHOUT_PROJECT || project !== null) {
    params.projekt = projectId;
    labels.push(project === null ? "ohne Projekt" : `Projekt ${projectLabel(project)}`);
    and.push(projectWhere(projectId));
  }
  const from = isIsoDay(von) ? von : null;
  const to = isIsoDay(bis) ? bis : null;
  if ((from !== null || to !== null) && (from ?? OPEN_FROM) <= (to ?? OPEN_TO)) {
    if (from !== null) params.von = from;
    if (to !== null) params.bis = to;
    labels.push(`Belegdatum ${[from && (to ? formatIsoDayDe(from) : `ab ${formatIsoDayDe(from)}`), to && `bis ${formatIsoDayDe(to)}`].filter(Boolean).join(" ")}`);
    const at = (day: string, offset: number): Date => berlinMidnight(Number(day.slice(0, 4)), Number(day.slice(5, 7)), Number(day.slice(8, 10)) + offset);
    // Handeingaben tragen das Datum nur im JSON.
    const byHand = isoPrefixes(from ?? OPEN_FROM, to ?? OPEN_TO).map((d) => ({ issueDate: null, manualJson: { contains: `"issueDate":"${d}` } }));
    and.push({ OR: [{ issueDate: { not: null, ...(from ? { gte: at(from, 0) } : {}), ...(to ? { lt: at(to, 1) } : {}) } }, ...byHand] });
  }
  if (and.length === 0) return null;
  return { where: { AND: [{ status: { not: "REJECTED" }, duplicateOfId: null, docType: { not: "OTHER" } }, ...and] }, params, label: `Nur ${labels.join(", ")}. Abgelehnte und doppelte Belege fehlen hier.` };
}
