/** Was der Nutzer an einer Bestellung oder Erstattung tun kann: noch einmal, als Entwurf, selbst kuemmern, Gutschrift schreiben. */
import { dbInternal } from "@/lib/db";
import { NotFoundError, ValidationError } from "@/domain/errors";
import { failureOf, loadWork, type ShopWork } from "./context";
import { incomeForOrder } from "./income";
import { invoiceForOrder } from "./invoice";
import { processShop, refundFailed } from "./process";
import { processRefund } from "./refund";
import { withShopLock } from "./run";
import { findShop } from "./store";
import { SHOP_DRAFT_POSSIBLE, shopReasonText, type ShopReason } from "./texts";
import { recordedChange, type Watch } from "@/domain/audit/record";

const LOCKED = "Gerade läuft ein Abruf. Versuch es gleich noch einmal.";
/** Der Beleg steht schon; hier gibt es nur „gesehen“. */
const AFTER = ["CHANGED_AFTER", "CANCELLED_AFTER"];

async function findOrder(orgId: string, id: string) {
  const row = await dbInternal.shopOrder.findFirst({ where: { id, orgId } });
  if (!row) throw new NotFoundError("Bestellung nicht gefunden.");
  return row;
}

async function findRefund(orgId: string, id: string) {
  const row = await dbInternal.shopRefund.findFirst({ where: { id, orgId }, include: { order: true } });
  if (!row) throw new NotFoundError("Erstattung nicht gefunden.");
  return row;
}

async function locked<T>(now: Date, fn: () => Promise<T>): Promise<T> {
  const r = await withShopLock(now, fn);
  if (r.locked) throw new ValidationError(LOCKED);
  return r.result;
}

async function workFor(orgId: string, connectionId: string, actor: string, now: Date): Promise<ShopWork> {
  const shop = await findShop(orgId, connectionId);
  if (shop.mode === null) throw new ValidationError("Stelle zuerst ein, was aus einer Bestellung werden soll.");
  return loadWork(shop, now, actor);
}

/** Bestellung samt Erstattungen: was der Nutzer entscheidet, steht im Aenderungsprotokoll. */
const orderWatch = (orgId: string, id: string): Watch[] => [
  { table: "SHOP_ORDER", where: { id, orgId } },
  { table: "SHOP_REFUND", where: { orderId: id, orgId } },
];

/** „Noch einmal versuchen“, fuer eine Bestellung samt ihren Erstattungen. */
export async function retryOrder(orgId: string, id: string, actor: string, now: Date = new Date()): Promise<void> {
  const row = await findOrder(orgId, id);
  await locked(now, async () => {
    const w = await workFor(orgId, row.connectionId, actor, now);
    await recordedChange({ orgId, actor, at: now, action: "RETRY" }, orderWatch(orgId, id), async (tx) => {
      await tx.shopOrder.updateMany({ where: { id, invoiceId: null, OR: [{ state: { in: ["REVIEW", "FAILED"] } }, { state: "IGNORED", reasonCode: { in: ["BY_USER"] } }], NOT: { reasonCode: { in: AFTER } } }, data: { state: "OPEN", reasonCode: null, reasonText: null, attempts: 0 } });
      await tx.shopRefund.updateMany({ where: { orderId: id, state: { in: ["REVIEW", "FAILED"] }, reasonCode: { not: "REFUND_ORDER_UNKNOWN" } }, data: { state: "OPEN", reasonCode: null, reasonText: null } });
    });
    await processShop(w, id);
  });
}

/** Alles noch einmal, was auf den Nutzer wartet, z. B. nachdem er eine Einstellung geaendert hat. */
export async function retryAll(orgId: string, shopId: string, actor: string, now: Date = new Date()): Promise<void> {
  await locked(now, async () => {
    const w = await workFor(orgId, shopId, actor, now);
    await dbInternal.shopOrder.updateMany({ where: { connectionId: w.shop.id, invoiceId: null, state: { in: ["REVIEW", "FAILED"] }, NOT: { reasonCode: { in: AFTER } } }, data: { state: "OPEN", reasonCode: null, reasonText: null, attempts: 0 } });
    await dbInternal.shopRefund.updateMany({ where: { order: { connectionId: w.shop.id }, state: { in: ["REVIEW", "FAILED"] }, reasonCode: { not: "REFUND_ORDER_UNKNOWN" } }, data: { state: "OPEN", reasonCode: null, reasonText: null } });
    await processShop(w);
  });
}

/** „Als Entwurf anlegen, ich prüfe selbst“. */
export async function draftOrder(orgId: string, id: string, actor: string, now: Date = new Date()): Promise<{ invoiceId?: string; incomeId?: string }> {
  return locked(now, async () => {
    const row = await findOrder(orgId, id);
    if (row.state !== "REVIEW" || row.invoiceId !== null || row.incomeId !== null || !SHOP_DRAFT_POSSIBLE.has(row.reasonCode as ShopReason)) throw new ValidationError("Für diese Bestellung lässt sich kein Entwurf anlegen.");
    const w = await workFor(orgId, row.connectionId, actor, now);
    try {
      return w.shop.mode === "INVOICE" ? await invoiceForOrder(w, row, true) : await incomeForOrder(w, row, true);
    } catch (e) {
      const f = failureOf(e);
      throw new ValidationError(f.reasonText ?? shopReasonText(f.reasonCode));
    }
  });
}

/** „Ich kümmere mich selbst darum“. Steht schon ein Beleg, ist die Bestellung danach erledigt. */
export async function dismissOrder(orgId: string, id: string, now: Date = new Date(), actor: string = "system"): Promise<void> {
  const row = await findOrder(orgId, id);
  if (!["REVIEW", "FAILED", "WAITING"].includes(row.state)) throw new ValidationError("Hier ist nichts mehr offen.");
  const booked = row.invoiceId !== null || row.incomeId !== null;
  await recordedChange({ orgId, actor, at: now, action: "DISMISS" }, { table: "SHOP_ORDER", where: { id, orgId } }, (tx) =>
    tx.shopOrder.updateMany({ where: { id, state: row.state }, data: booked ? { state: "DONE", reasonCode: null, reasonText: null } : { state: "IGNORED", reasonCode: "BY_USER", reasonText: null, processedAt: now } }),
  );
}

export async function dismissRefund(orgId: string, id: string, now: Date = new Date(), actor: string = "system"): Promise<void> {
  const row = await findRefund(orgId, id);
  if (row.state !== "REVIEW" && row.state !== "FAILED") throw new ValidationError("Hier ist nichts mehr offen.");
  await recordedChange({ orgId, actor, at: now, action: "DISMISS" }, { table: "SHOP_REFUND", where: { id, orgId } }, (tx) =>
    tx.shopRefund.updateMany({ where: { id, state: row.state }, data: { state: "IGNORED", reasonCode: "BY_USER", reasonText: null, processedAt: now } }),
  );
}

/** „Gutschrift schreiben“: auf Klick auch dann, wenn Rechnungen sonst Entwurf bleiben. */
export async function creditRefund(orgId: string, id: string, actor: string, now: Date = new Date()): Promise<void> {
  await locked(now, async () => {
    const row = await findRefund(orgId, id);
    if (row.state !== "REVIEW" && row.state !== "FAILED") throw new ValidationError("Diese Erstattung ist schon erledigt.");
    const w = await workFor(orgId, row.order.connectionId, actor, now);
    try {
      await processRefund(w, row, true);
    } catch (e) {
      await refundFailed(id, e);
      const f = failureOf(e);
      throw new ValidationError(f.reasonText ?? shopReasonText(f.reasonCode));
    }
  });
}
