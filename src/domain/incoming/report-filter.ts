/**
 * Filter der Belegliste für Links aus den Auswertungen: Belegdatum (`von`, `bis`) und Kategorie der Kontierung (`kategorie`,
 * "ohne" = noch keine). Trifft genau die Belege, die dort als Ausgabe zählen (ohne Abgelehnte und Dubletten).
 */
import type { Prisma } from "@/generated/prisma/client";
import { dbInternal } from "@/lib/db";
import { SYSTEM_CATEGORIES } from "@/domain/accounting/category/system-categories";
import { berlinMidnight } from "@/lib/berlin-time";
import { addIsoDays, addIsoMonths, formatIsoDayDe, isIsoDay } from "@/lib/iso-day";

export const WITHOUT_CATEGORY = "ohne";
const MAX_PARTS = 400;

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

export async function incomingReportFilter(orgId: string, raw: { kategorie?: unknown; von?: unknown; bis?: unknown }): Promise<IncomingReportFilter | null> {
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
  if (isIsoDay(von) && isIsoDay(bis) && von <= bis) {
    params.von = von;
    params.bis = bis;
    labels.push(`Belegdatum ${formatIsoDayDe(von)} bis ${formatIsoDayDe(bis)}`);
    const at = (day: string, offset: number): Date => berlinMidnight(Number(day.slice(0, 4)), Number(day.slice(5, 7)), Number(day.slice(8, 10)) + offset);
    // Handeingaben tragen das Datum nur im JSON.
    const byHand = isoPrefixes(von, bis).map((d) => ({ issueDate: null, manualJson: { contains: `"issueDate":"${d}` } }));
    and.push({ OR: [{ issueDate: { gte: at(von, 0), lt: at(bis, 1) } }, ...byHand] });
  }
  if (and.length === 0) return null;
  return { where: { AND: [{ status: { not: "REJECTED" }, duplicateOfId: null, docType: { not: "OTHER" } }, ...and] }, params, label: `Aus der Auswertung: ${labels.join(", ")}.` };
}
