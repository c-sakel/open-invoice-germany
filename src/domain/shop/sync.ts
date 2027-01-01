/**
 * Bestellungen lesen und merken. Jede Bestellung steht genau einmal in der Tabelle (`connectionId` + `externalId`), auch wenn ein Lauf
 * abbricht oder derselbe Zeitraum noch einmal gelesen wird. Was daraus wird, entscheidet danach `process.ts`.
 */
import { createHash } from "node:crypto";
import type { Prisma } from "@/generated/prisma/client";
import { Prisma as PrismaNs } from "@/generated/prisma/client";
import { dbInternal } from "@/lib/db";
import { shopOrderSchema, type ShopOrderData, type ShopRefundData } from "@/lib/shop/types";
import type { AmazonFile } from "@/lib/shop/amazon-file";
import { shopAdapter } from "@/lib/shop/registry";
import { accessFor, type ShopDeps, type ShopRow } from "./store";

type Tx = Prisma.TransactionClient;

/** Ueberlappung zum letzten Lauf: Seiten verschieben sich, wenn waehrend des Lesens Bestellungen dazukommen. */
const OVERLAP_MS = 24 * 60 * 60 * 1000;
const MAX_PAGES = 400;

/** Nur was den Beleg bestimmt: Zeilen, Betraege, Kaeufer. Zahlung, Zustand und Erstattungen duerfen sich aendern. */
export function contentHashOf(o: ShopOrderData): string {
  const core = { l: o.lines.map((l) => [l.kind, l.sku, l.title, l.quantityMilli, l.netCents, l.taxCents, l.taxRate]), g: o.grossCents, t: o.taxCents, c: o.currency, v: o.buyer.vatId, a: o.buyer.billing, s: o.buyer.shipping?.country ?? null };
  return createHash("sha256").update(JSON.stringify(core), "utf8").digest("hex");
}

const buyerNameOf = (o: ShopOrderData): string | null => o.buyer.billing.company ?? o.buyer.billing.name;

function columnsOf(o: ShopOrderData) {
  return {
    number: o.number, orderedAt: new Date(o.orderedAt), paidAt: o.paidAt === null ? null : new Date(o.paidAt), externalStatus: o.status, currency: o.currency, netCents: o.netCents, taxCents: o.taxCents, grossCents: o.grossCents,
    buyerName: buyerNameOf(o), buyerCountry: o.buyer.shipping?.country ?? o.buyer.billing.country, paymentLabel: o.payment.label, paymentMethod: o.payment.method, transactionId: o.payment.transactionId, feeCents: o.payment.feeCents,
    dataJson: JSON.stringify(o), contentHash: contentHashOf(o),
  };
}

const firstState = (o: ShopOrderData): { state: string; reasonCode: string | null } =>
  o.phase === "WAITING" ? { state: "WAITING", reasonCode: null } : o.phase === "CANCELLED" ? { state: "IGNORED", reasonCode: "CANCELLED" } : { state: "OPEN", reasonCode: null };

async function saveRefunds(tx: Tx, orgId: string, orderId: string, refunds: readonly ShopRefundData[]): Promise<void> {
  for (const r of refunds) {
    const known = await tx.shopRefund.findUnique({ where: { orderId_externalId: { orderId, externalId: r.externalId } }, select: { id: true, state: true } });
    const data = { refundedAt: new Date(r.refundedAt), grossCents: r.grossCents, dataJson: JSON.stringify(r) };
    if (!known) await tx.shopRefund.create({ data: { ...data, orgId, orderId, externalId: r.externalId } });
    // Noch nicht verarbeitet: spaetere Angaben des Shops zaehlen.
    else if (known.state === "OPEN" || known.state === "FAILED") await tx.shopRefund.update({ where: { id: known.id }, data });
  }
}

/** Eine Bestellung aufnehmen oder fortschreiben. Liefert true, wenn sie neu ist. */
export async function upsertOrder(row: Pick<ShopRow, "id" | "orgId" | "importFrom">, o: ShopOrderData): Promise<boolean> {
  if (row.importFrom !== null && new Date(o.orderedAt) < row.importFrom) return false;
  const columns = columnsOf(o);
  const write = () =>
    dbInternal.$transaction(async (tx) => {
      const known = await tx.shopOrder.findUnique({ where: { connectionId_externalId: { connectionId: row.id, externalId: o.externalId } }, select: { id: true, state: true, reasonCode: true, contentHash: true, invoiceId: true, incomeId: true } });
      if (!known) {
        const created = await tx.shopOrder.create({ data: { ...columns, ...firstState(o), orgId: row.orgId, connectionId: row.id, externalId: o.externalId }, select: { id: true } });
        await saveRefunds(tx, row.orgId, created.id, o.refunds);
        return true;
      }
      const booked = known.invoiceId !== null || known.incomeId !== null;
      let next: { state?: string; reasonCode?: string | null; attempts?: number } = {};
      const changed = known.contentHash !== columns.contentHash;
      if (booked) {
        // Der Beleg steht schon: nie still aendern, sondern melden.
        if (o.phase === "CANCELLED" && o.refunds.length === 0 && known.reasonCode !== "CANCELLED_AFTER") next = { state: "REVIEW", reasonCode: "CANCELLED_AFTER" };
        else if (changed) next = { state: "REVIEW", reasonCode: "CHANGED_AFTER" };
      } else if (known.state === "WAITING" || known.state === "OPEN" || known.state === "FAILED") next = { ...firstState(o), attempts: 0 };
      else if (known.state === "REVIEW" && changed) next = { ...firstState(o), attempts: 0 };
      else if (known.state === "REVIEW" && o.phase === "CANCELLED") next = firstState(o);
      // Abgebrochen und doch wieder aufgenommen; eine eigene Entscheidung des Nutzers bleibt.
      else if (known.state === "IGNORED" && known.reasonCode === "CANCELLED" && o.phase !== "CANCELLED") next = firstState(o);
      await tx.shopOrder.update({ where: { id: known.id }, data: { ...columns, ...next } });
      await saveRefunds(tx, row.orgId, known.id, o.refunds);
      return false;
    });
  try {
    return await write();
  } catch (e) {
    // Zwei Laeufe zugleich: die Bestellung gibt es jetzt, noch einmal fortschreiben.
    if (e instanceof PrismaNs.PrismaClientKnownRequestError && e.code === "P2002") return write();
    throw e;
  }
}

export interface SyncResult {
  read: number;
  created: number;
}

/** Geaenderte Bestellungen seit dem letzten Lauf lesen. `syncedUntil` rueckt erst vor, wenn alle Seiten gelesen sind. */
export async function syncOrders(row: ShopRow, now: Date, deps: ShopDeps = {}, count: SyncResult = { read: 0, created: 0 }): Promise<SyncResult> {
  const access = accessFor(row, now, deps);
  const adapter = shopAdapter(row.provider);
  const from = row.importFrom ?? now;
  const since = row.syncedUntil === null ? from : new Date(Math.max(from.getTime(), row.syncedUntil.getTime() - OVERLAP_MS));
  let cursor: string | null = null;
  for (let page = 0; page < MAX_PAGES; page++) {
    const r: { items: ShopOrderData[]; next: string | null } = await adapter.changed(access, since, cursor);
    for (const raw of r.items) {
      const o = shopOrderSchema.parse(raw);
      count.read += 1;
      if (await upsertOrder(row, o)) count.created += 1;
    }
    if (r.next === null) {
      await dbInternal.shopConnection.update({ where: { id: row.id }, data: { syncedUntil: now } });
      break;
    }
    cursor = r.next;
  }
  return count;
}

const PLACEHOLDER = ":unbekannt";

/** Kommt der Verkauf nach seiner Erstattung, gehoert sie jetzt zu ihm. */
async function adoptEarlyRefunds(connectionId: string): Promise<void> {
  const waiting = await dbInternal.shopRefund.findMany({ where: { state: "REVIEW", reasonCode: "REFUND_ORDER_UNKNOWN", order: { connectionId } }, select: { id: true, order: { select: { number: true } } } });
  for (const r of waiting) {
    const real = await dbInternal.shopOrder.findFirst({ where: { connectionId, number: r.order.number, externalId: { not: `${r.order.number}${PLACEHOLDER}`.slice(0, 100) } }, select: { id: true }, orderBy: { orderedAt: "asc" } });
    if (real) await dbInternal.shopRefund.update({ where: { id: r.id }, data: { orderId: real.id, state: "OPEN", reasonCode: null } });
  }
}

/** Datei von Amazon uebernehmen: Verkaeufe wie Bestellungen, Erstattungen an den Verkauf derselben Bestellnummer. */
export async function importAmazon(row: ShopRow, file: AmazonFile, count: SyncResult = { read: 0, created: 0 }): Promise<SyncResult & { before: number }> {
  let before = 0;
  for (const raw of file.orders) {
    const o = shopOrderSchema.parse(raw);
    if (row.importFrom !== null && new Date(o.orderedAt) < row.importFrom) before += 1;
    count.read += 1;
    if (await upsertOrder(row, o)) count.created += 1;
  }
  await adoptEarlyRefunds(row.id);
  for (const { orderNumber, refund } of file.refunds) {
    if (row.importFrom !== null && new Date(refund.refundedAt) < row.importFrom) {
      before += 1;
      continue;
    }
    count.read += 1;
    const orders = await dbInternal.shopOrder.findMany({ where: { connectionId: row.id, number: orderNumber }, select: { id: true, grossCents: true, refunds: { select: { externalId: true, grossCents: true } } }, orderBy: { orderedAt: "asc" } });
    if (orders.some((o) => o.refunds.some((r) => r.externalId === refund.externalId))) continue;
    // Mehrere Sendungen: die erste, deren Rest fuer die Erstattung reicht.
    const target = orders.find((o) => o.grossCents - o.refunds.reduce((s, r) => s + r.grossCents, 0) >= refund.grossCents) ?? orders[0];
    if (target) {
      await dbInternal.$transaction((tx) => saveRefunds(tx, row.orgId, target.id, [refund]));
      continue;
    }
    // Der Verkauf liegt vor dem ersten eingelesenen Bericht: Platzhalter, damit die Erstattung nicht verloren geht.
    const at = refund.refundedAt;
    const empty = { company: null, name: null, line1: null, line2: null, postalCode: null, city: null, country: null };
    const placeholder: ShopOrderData = {
      externalId: `${orderNumber}${PLACEHOLDER}`.slice(0, 100), number: orderNumber, orderedAt: at, updatedAt: null, paidAt: null, phase: "READY", status: "UNKNOWN", currency: "EUR", buyer: { email: null, vatId: null, billing: empty, shipping: null },
      lines: [], netCents: 0, taxCents: 0, grossCents: 0, payment: { label: "Amazon", method: "ONLINE", transactionId: null, feeCents: null }, marketplace: null, refunds: [], flags: [],
    };
    const created = await dbInternal.shopOrder.create({ data: { ...columnsOf(placeholder), state: "IGNORED", reasonCode: "REFUND_ORDER_UNKNOWN", orgId: row.orgId, connectionId: row.id, externalId: placeholder.externalId }, select: { id: true } });
    await dbInternal.shopRefund.create({ data: { orgId: row.orgId, orderId: created.id, externalId: refund.externalId, refundedAt: new Date(at), grossCents: refund.grossCents, dataJson: JSON.stringify(refund), state: "REVIEW", reasonCode: "REFUND_ORDER_UNKNOWN" } });
  }
  return { ...count, before };
}
