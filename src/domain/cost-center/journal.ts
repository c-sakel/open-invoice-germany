/**
 * Kostenstelle je Journalbuchung für den DATEV-Stapel. Das Journal selbst trägt keine: sie kommt beim Übergeben vom Beleg
 * hinter der Buchung (Rechnung, Einnahme, Eingangsbeleg, auch über deren Zahlung und bei Stornobuchungen).
 */
import type { Prisma } from "@/generated/prisma/client";
import { chunkIds } from "@/lib/id-filter";
import { INCOMING_ENTITY } from "@/domain/accounting/incoming/read";
import { kost1Value } from "./label";

type Tx = Prisma.TransactionClient;

export interface CostEntry {
  id: string;
  origin: string;
  originId: string | null;
  reversesEntryId: string | null;
  incomingBooked: { id: string } | null;
}

type Assigned = readonly { key: string; costCenterId: string | null }[];

/** Loader je Herkunft: Ids der Herkunft → Kostenstelle. */
const BY_ORIGIN: Readonly<Record<string, (tx: Tx, orgId: string, ids: string[]) => Promise<Assigned>>> = {
  INVOICE: async (tx, orgId, ids) => (await tx.invoice.findMany({ where: { orgId, id: { in: ids } }, select: { id: true, costCenterId: true } })).map((r) => ({ key: r.id, costCenterId: r.costCenterId })),
  PAYMENT: async (tx, orgId, ids) => (await tx.payment.findMany({ where: { id: { in: ids }, invoice: { orgId } }, select: { id: true, invoice: { select: { costCenterId: true } } } })).map((r) => ({ key: r.id, costCenterId: r.invoice.costCenterId })),
  INCOME: async (tx, orgId, ids) => (await tx.externalIncome.findMany({ where: { orgId, id: { in: ids } }, select: { id: true, costCenterId: true } })).map((r) => ({ key: r.id, costCenterId: r.costCenterId })),
  INCOME_PAYMENT: async (tx, orgId, ids) => (await tx.externalIncomePayment.findMany({ where: { orgId, id: { in: ids } }, select: { id: true, income: { select: { costCenterId: true } } } })).map((r) => ({ key: r.id, costCenterId: r.income.costCenterId })),
  INCOMING: async (tx, orgId, ids) => (await tx.incomingInvoice.findMany({ where: { orgId, id: { in: ids } }, select: { id: true, costCenterId: true } })).map((r) => ({ key: r.id, costCenterId: r.costCenterId })),
  INCOMING_PAYMENT: async (tx, orgId, ids) => (await tx.incomingPayment.findMany({ where: { orgId, id: { in: ids } }, select: { id: true, incomingInvoice: { select: { costCenterId: true } } } })).map((r) => ({ key: r.id, costCenterId: r.incomingInvoice.costCenterId })),
};

/** Belege, die ein Storno von einer Kassen- oder Bankbuchung gelöst hat: Buchung → Beleg, aus dem Änderungsprotokoll. */
async function unlinkedReceipts(tx: Tx, orgId: string): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (const l of await tx.changeLog.findMany({ where: { orgId, entity: INCOMING_ENTITY, action: "UNLINK" }, select: { entityId: true, diffJson: true } })) {
    const diff: unknown = JSON.parse(l.diffJson);
    if (typeof diff === "object" && diff !== null && "journalEntryId" in diff && typeof diff.journalEntryId === "string") out.set(diff.journalEntryId, l.entityId);
  }
  return out;
}

/** Wert für KOST1 je Buchung; Buchungen ohne Kostenstelle fehlen in der Karte. */
export async function kost1ByEntry(tx: Tx, orgId: string, entries: readonly CostEntry[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const values = new Map((await tx.costCenter.findMany({ where: { orgId }, select: { id: true, number: true, name: true } })).map((c) => [c.id, kost1Value(c)]));
  if (values.size === 0) return out;

  // Herkunft → Id → Buchungen.
  const wanted = new Map<string, Map<string, string[]>>();
  const want = (origin: string, key: string, entryId: string): void => {
    const ids = wanted.get(origin) ?? new Map<string, string[]>();
    wanted.set(origin, ids.set(key, [...(ids.get(key) ?? []), entryId]));
  };
  // Kasse und Bank buchen einen Beleg direkt; ihre Herkunft nennt ihn nicht.
  const direct = entries.filter((e) => !(e.origin in BY_ORIGIN) && (e.origin === "CASH" || e.origin === "BANK"));
  const unlinked = direct.some((e) => e.incomingBooked === null) ? await unlinkedReceipts(tx, orgId) : new Map<string, string>();
  for (const e of direct) {
    const receipt = e.incomingBooked?.id ?? unlinked.get(e.reversesEntryId ?? e.id);
    if (receipt !== undefined) want("INCOMING", receipt, e.id);
  }
  for (const e of entries) if (e.origin in BY_ORIGIN && e.originId !== null) want(e.origin, e.originId, e.id);

  for (const [origin, ids] of wanted) {
    for (const part of chunkIds([...ids.keys()])) {
      for (const r of await BY_ORIGIN[origin](tx, orgId, part)) {
        const value = r.costCenterId === null ? null : (values.get(r.costCenterId) ?? null);
        if (value !== null) for (const entryId of ids.get(r.key) ?? []) out.set(entryId, value);
      }
    }
  }
  return out;
}
