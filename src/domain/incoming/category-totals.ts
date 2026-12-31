/**
 * Summen je Kategorie der gebuchten Belege (ohne Umsatzsteuer, in Euro). Quelle sind die Buchungszeilen: Gutschriften mindern,
 * Fremdwaehrung ist umgerechnet. Nur die Belegbuchung selbst traegt die Kategorie, Steuer- und Gegenzeilen nicht.
 */
import type { Prisma } from "@/generated/prisma/client";
import { dbInternal } from "@/lib/db";
import { SYSTEM_CATEGORIES } from "@/domain/accounting/category/system-categories";

export interface CategoryTotal {
  key: string;
  name: string;
  cents: number;
}

/** `where`: Bedingung an die Belege (Suche, Zeitraum, Lieferant). Groesste Summe zuerst. */
export async function bookedCategoryTotals(orgId: string, where: Prisma.IncomingInvoiceWhereInput = {}): Promise<CategoryTotal[]> {
  const groups = await dbInternal.journalLine.groupBy({
    by: ["categoryKey", "side"],
    where: { orgId, categoryKey: { not: null }, entry: { incomingBooked: { is: { AND: [{ orgId }, where] } } } },
    _sum: { amountCents: true },
  });
  if (groups.length === 0) return [];
  const sums = new Map<string, number>();
  for (const g of groups) {
    const cents = g._sum.amountCents ?? 0;
    if (g.categoryKey !== null) sums.set(g.categoryKey, (sums.get(g.categoryKey) ?? 0) + (g.side === "D" ? cents : -cents));
  }
  const names = new Map((await dbInternal.bookingCategory.findMany({ where: { orgId, key: { in: [...sums.keys()] } }, select: { key: true, name: true } })).map((c) => [c.key, c.name]));
  return [...sums]
    .map(([key, cents]) => ({ key, cents, name: names.get(key) ?? SYSTEM_CATEGORIES.find((c) => c.key === key)?.name ?? key }))
    .sort((a, b) => b.cents - a.cents || a.name.localeCompare(b.name, "de"));
}
