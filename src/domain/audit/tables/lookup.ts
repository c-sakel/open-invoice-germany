/** Nachschlagen von Belegnummern fuer Tabellen, deren Zeilen nur die Id einer Rechnung tragen (je Firma begrenzt). */
import { dbInternal } from "@/lib/db";

export async function invoiceNumbers(orgId: string, ids: readonly (string | null | undefined)[]): Promise<Map<string, string | null>> {
  const wanted = [...new Set(ids.filter((id): id is string => typeof id === "string"))];
  if (wanted.length === 0) return new Map();
  return new Map((await dbInternal.invoice.findMany({ where: { orgId, id: { in: wanted } }, select: { id: true, number: true } })).map((i) => [i.id, i.number]));
}

/** Haengt jeder Zeile die Nummer der Rechnung an. */
export async function withInvoiceNumber<R extends { invoiceId: string | null }>(orgId: string, page: R[]): Promise<(R & { invoiceNumber: string | null })[]> {
  const numbers = await invoiceNumbers(orgId, page.map((r) => r.invoiceId));
  return page.map((r) => ({ ...r, invoiceNumber: r.invoiceId === null ? null : (numbers.get(r.invoiceId) ?? null) }));
}
