/**
 * Umsatzsteuer im Stapel, wenn die Kanzlei einen Teil des Vorgangs schon mit dem bisherigen DATEV-Export hat.
 *
 * Der bisherige Export bucht Rechnungen, Abschläge und Gutschriften brutto auf Automatikkonten: Die Steuer ist bei der Kanzlei
 * damit sofort fällig, auch bei Ist-Versteuerung und bei Abschlägen. Das Journal führt sie dort auf „nicht fällig“ und bucht erst
 * mit der Zahlung um. Käme diese Umbuchung in den Stapel, stünde die Steuer bei der Kanzlei doppelt. Deshalb gilt je Rechnung:
 * Hat die Kanzlei die Rechnung selbst, eine Gutschrift dazu oder ein Skonto aus dem bisherigen Export, stehen alle übrigen
 * Buchungen zu dieser Rechnung auf dem fälligen Steuerkonto, und Umbuchungen entfallen. Über beide Wege entsteht die Steuer
 * so genau einmal. Das Journal selbst bleibt unverändert.
 */
import type { Prisma } from "@/generated/prisma/client";
import { chunkIds } from "@/lib/id-filter";
import { baseKz } from "../posting/journal-common";
import { HANDED_OVER_STATUSES } from "../posting/legacy-export";
import { docItemKey, paymentItemKey } from "../posting/outgoing";
import { taxCodeByValue } from "../tax-code/codes";

type Tx = Prisma.TransactionClient;

interface TaxLine {
  accountNumber: number;
  taxCode: string | null;
  vatKz: string | null;
  settlesEntry: { origin: string; originId: string | null } | null;
}

interface TaxEntry<L extends TaxLine> {
  id: string;
  origin: string;
  originId: string | null;
  lines: L[];
}

/** Rechnungen, deren Steuer die Kanzlei als fällig führt (Rechnung, Gutschrift dazu oder Skonto im bisherigen Export). */
async function dueInvoices(tx: Tx, orgId: string, invoiceIds: readonly string[]): Promise<Set<string>> {
  const invoiceOfKey = new Map<string, string>();
  for (const ids of chunkIds(invoiceIds)) {
    for (const id of ids) invoiceOfKey.set(docItemKey(id), id);
    for (const c of await tx.invoice.findMany({ where: { orgId, correctsInvoiceId: { in: ids } }, select: { id: true, correctsInvoiceId: true } })) {
      if (c.correctsInvoiceId !== null) invoiceOfKey.set(docItemKey(c.id), c.correctsInvoiceId);
    }
    for (const p of await tx.payment.findMany({ where: { invoiceId: { in: ids }, invoice: { orgId }, isSkonto: true }, select: { id: true, invoiceId: true } })) {
      invoiceOfKey.set(paymentItemKey(p.id), p.invoiceId);
    }
  }
  const due = new Set<string>();
  for (const keys of chunkIds([...invoiceOfKey.keys()])) {
    const items = await tx.datevExportItem.findMany({ where: { orgId, itemKey: { in: keys }, status: { in: [...HANDED_OVER_STATUSES] } }, select: { itemKey: true } });
    for (const i of items) due.add(invoiceOfKey.get(i.itemKey) ?? "");
  }
  return due;
}

/** Rechnung je Buchung für Zeilen ohne Verweis: Rechnung, korrigierte Rechnung einer Gutschrift, Rechnung der Zahlung. */
async function fallbackInvoices(tx: Tx, orgId: string, entries: readonly TaxEntry<TaxLine>[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (const ids of chunkIds([...new Set(entries.flatMap((e) => (e.originId === null ? [] : [e.originId])))])) {
    for (const i of await tx.invoice.findMany({ where: { orgId, id: { in: ids } }, select: { id: true, correctsInvoiceId: true } })) out.set(i.id, i.correctsInvoiceId ?? i.id);
    for (const p of await tx.payment.findMany({ where: { id: { in: ids }, invoice: { orgId } }, select: { id: true, invoiceId: true } })) out.set(p.id, p.invoiceId);
  }
  return out;
}

/**
 * Buchungen, wie sie in den Stapel gehören; `adjusted` nennt die geänderten. Umbuchungen ohne verbleibende Zeile bleiben als leere
 * Buchung stehen, damit sie als übergeben gelten. `accounts`: Kontenplan der Firma.
 */
export async function withLegacyTax<L extends TaxLine, E extends TaxEntry<L>>(
  tx: Tx,
  orgId: string,
  entries: readonly E[],
  accounts: readonly { number: number; systemKey: string | null }[],
): Promise<{ entries: E[]; adjusted: Set<string> }> {
  const dueOf = new Map<number, number>();
  for (const suffix of ["19", "7"]) {
    const due = accounts.find((a) => a.systemKey === `VAT_OUT_${suffix}`)?.number;
    for (const a of accounts) if (due !== undefined && a.systemKey === `VAT_OUT_NOT_DUE_${suffix}`) dueOf.set(a.number, due);
  }
  const adjusted = new Set<string>();
  const affected = entries.filter((e) => e.lines.some((l) => dueOf.has(l.accountNumber)));
  if (affected.length === 0) return { entries: [...entries], adjusted };
  const fallback = await fallbackInvoices(tx, orgId, affected);
  const invoiceOf = (e: E, l: L): string | null =>
    (l.settlesEntry?.origin === "INVOICE" ? l.settlesEntry.originId : null) ?? (e.originId === null ? null : (fallback.get(e.originId) ?? null));
  const ids = new Set(affected.flatMap((e) => e.lines.map((l) => invoiceOf(e, l))).filter((id): id is string => id !== null));
  const due = await dueInvoices(tx, orgId, [...ids]);
  const change = new Set(affected.map((e) => e.id));
  return {
    adjusted,
    entries: entries.map((e) => {
      if (!change.has(e.id)) return e;
      const lines = e.lines.flatMap((l): L[] => {
        const invoiceId = invoiceOf(e, l);
        if (invoiceId === null || !due.has(invoiceId)) return [l];
        // Umbuchung „nicht fällig“ an „fällig“: beide Seiten lägen auf demselben Konto.
        if (e.origin === "TAX_TRANSFER") {
          adjusted.add(e.id);
          return [];
        }
        const account = dueOf.get(l.accountNumber);
        if (account === undefined) return [l];
        adjusted.add(e.id);
        const code = l.taxCode === null ? null : taxCodeByValue(l.taxCode);
        return [{ ...l, accountNumber: account, vatKz: code === null ? l.vatKz : baseKz(code) }];
      });
      return { ...e, lines };
    }),
  };
}
