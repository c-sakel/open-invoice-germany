/** Ein Lauf je Shop: lesen, Belege schreiben, protokollieren. Ein Fehler beim Lesen haelt schon gelesene Bestellungen nicht auf. */
import { dbInternal } from "@/lib/db";
import type { MailProvider } from "@/lib/mail/provider";
import { berlinDateKey } from "@/lib/berlin-time";
import { createNotification } from "@/domain/notifications/create";
import { loadNotificationSettings } from "@/domain/notifications/settings";
import { withJobLock } from "@/domain/scheduler/lock";
import { ValidationError } from "@/domain/errors";
import { decodeAmazonBytes, parseAmazonFile } from "@/lib/shop/amazon-file";
import { ShopError, type ShopErrorCode } from "@/lib/shop/types";
import { loadWork, SHOP_ACTOR } from "./context";
import { processShop } from "./process";
import { PRODUCTS_EVERY_MS, syncProducts } from "./products";
import { findShop, type ShopDeps, type ShopRow } from "./store";
import { importAmazon, syncOrders, type SyncResult } from "./sync";
import { shopErrorText } from "./texts";

const POLL_MS = 30 * 60 * 1000;
const RETRY_AFTER_ERROR_MS = 60 * 60 * 1000;
/** Aeltere Protokollzeilen fallen weg. */
const KEEP_RUNS_MS = 90 * 24 * 60 * 60 * 1000;

export interface ShopRunDeps extends ShopDeps {
  mail?: MailProvider;
}

export interface ShopRunResult {
  read: number;
  created: number;
  done: number;
  review: number;
  failed: number;
  /** Nur Amazon-Datei: Zeilen vor dem ersten Tag bzw. unbekannter Art. */
  before: number;
  unknown: number;
  error: ShopErrorCode | null;
}

/** Diese Fehler behebt nur der Nutzer; alle anderen melden sich erst, wenn sie zweimal hintereinander auftreten. */
const USER_MUST_ACT: ReadonlySet<ShopErrorCode> = new Set<ShopErrorCode>(["ADDRESS_INVALID", "REDIRECT", "NOT_A_SHOP", "LOGIN_FAILED", "RIGHTS_MISSING", "CUSTOMER_DATA_LOCKED", "NOT_SAME_ORGANIZATION", "NOT_CONNECTED"]);

async function notify(shop: ShopRow, type: "SHOP_REVIEW" | "SHOP_ERROR", title: string, body: string | null, key: string, now: Date): Promise<void> {
  try {
    if (!(await loadNotificationSettings(shop.orgId)).enabledTypes.includes(type)) return;
    await createNotification({ orgId: shop.orgId, type, title, body: body ?? undefined, link: `/shops/${shop.id}${type === "SHOP_REVIEW" ? "?status=review" : ""}`, entityType: "SHOP", entityId: shop.id, dedupeKey: `${type}:${shop.id}:${key}:${berlinDateKey(now)}`, at: now });
  } catch (e) {
    console.error("Onlineshop: Meldung nicht angelegt", e instanceof Error ? e.name : "unbekannt");
  }
}

const codeOf = (e: unknown): ShopErrorCode => {
  if (e instanceof ShopError) return e.code;
  console.error("Onlineshop: Lauf fehlgeschlagen", e instanceof Error ? e.name : "unbekannt");
  return "INTERNAL";
};

type Reader = (shop: ShopRow, count: SyncResult, result: ShopRunResult) => Promise<void>;

/** Gemeinsamer Rahmen: Protokollzeile, lesen, verarbeiten, melden. */
async function runShop(shop: ShopRow, trigger: "SCHEDULE" | "MANUAL" | "FILE", actor: string, now: Date, deps: ShopRunDeps, read: Reader): Promise<ShopRunResult> {
  const result: ShopRunResult = { read: 0, created: 0, done: 0, review: 0, failed: 0, before: 0, unknown: 0, error: null };
  const run = await dbInternal.shopRun.create({ data: { orgId: shop.orgId, connectionId: shop.id, trigger, startedAt: now }, select: { id: true } });
  const count: SyncResult = { read: 0, created: 0 };
  try {
    await read(shop, count, result);
  } catch (e) {
    result.error = codeOf(e);
  }
  try {
    // Der Stand nach dem Lesen zaehlt (`syncedUntil`), und der Shop kann inzwischen getrennt sein.
    const fresh = await findShop(shop.orgId, shop.id);
    if (fresh.mode !== null && fresh.status === "ACTIVE") Object.assign(result, await processShop(await loadWork(fresh, now, actor, deps.mail)));
  } catch (e) {
    result.error ??= codeOf(e);
  }
  result.read = count.read;
  result.created = count.created;
  await dbInternal.shopRun.update({ where: { id: run.id }, data: { finishedAt: new Date(), errorCode: result.error, ordersRead: result.read, ordersNew: result.created, done: result.done, review: result.review, failed: result.failed } });
  await dbInternal.shopConnection.update({ where: { id: shop.id }, data: { lastRunAt: now, lastRunOk: result.error === null, lastRunError: result.error } });
  await dbInternal.shopRun.deleteMany({ where: { connectionId: shop.id, startedAt: { lt: new Date(now.getTime() - KEEP_RUNS_MS) } } });
  if (trigger === "SCHEDULE") {
    if (result.error !== null && (USER_MUST_ACT.has(result.error) || shop.lastRunOk === false)) await notify(shop, "SHOP_ERROR", `${shop.name}: Der Abruf hat nicht geklappt`, shopErrorText(result.error), result.error, now);
    const open = result.review + result.failed;
    if (open > 0) await notify(shop, "SHOP_REVIEW", `${shop.name}: ${open === 1 ? "Eine Bestellung wartet" : `${open} Bestellungen warten`} auf dich`, null, "review", now);
  }
  return result;
}

const readShop = (now: Date, deps: ShopRunDeps): Reader => async (shop, count) => {
  if (shop.provider === "AMAZON") return;
  await syncOrders(shop, now, deps, count);
  if (shop.syncProducts && (shop.productsAt === null || now.getTime() - shop.productsAt.getTime() >= PRODUCTS_EVERY_MS)) await syncProducts(shop, now, deps);
};

export function isShopDue(s: Pick<ShopRow, "lastRunAt" | "lastRunOk">, now: Date): boolean {
  if (s.lastRunAt === null) return true;
  return now.getTime() - s.lastRunAt.getTime() >= (s.lastRunOk === false ? RETRY_AFTER_ERROR_MS : POLL_MS);
}

/** Zeitplaner: alle faelligen Shops. Der Schluessel „skipped“ gehoert dem Runner. */
export async function runShopsJob(now: Date, deps: ShopRunDeps = {}): Promise<{ shops: number; created: number; done: number; review: number; failed: number; errors: number }> {
  const summary = { shops: 0, created: 0, done: 0, review: 0, failed: 0, errors: 0 };
  const rows = await dbInternal.shopConnection.findMany({ where: { status: "ACTIVE", mode: { not: null } }, orderBy: { createdAt: "asc" } });
  for (const shop of rows) {
    if (!isShopDue(shop, now)) continue;
    summary.shops += 1;
    try {
      const r = await runShop(shop, "SCHEDULE", SHOP_ACTOR, now, deps, readShop(now, deps));
      for (const k of ["created", "done", "review", "failed"] as const) summary[k] += r[k];
      if (r.error !== null) summary.errors += 1;
    } catch (e) {
      summary.errors += 1;
      codeOf(e);
    }
  }
  return summary;
}

type Locked<T> = { locked: true } | { locked: false; result: T };

/** Unter derselben Sperre wie der Zeitplaner: nie zwei Laeufe zugleich. */
export async function withShopLock<T>(now: Date, fn: () => Promise<T>): Promise<Locked<T>> {
  let out: T;
  const r = await withJobLock("shops", "MANUAL", now, async () => {
    out = await fn();
    return {};
  });
  return r.locked ? { locked: true } : { locked: false, result: out! };
}

/** „Jetzt abrufen“. */
export async function runShopNow(orgId: string, id: string, actor: string, now: Date = new Date(), deps: ShopRunDeps = {}): Promise<Locked<ShopRunResult>> {
  const shop = await findShop(orgId, id);
  if (shop.status !== "ACTIVE") throw new ValidationError("Der Shop ist noch nicht eingeschaltet.");
  return withShopLock(now, () => runShop(shop, "MANUAL", actor, now, deps, readShop(now, deps)));
}

/** Umsatzsteuer-Transaktionsbericht von Amazon einlesen. Dieselbe Datei zweimal schadet nicht. */
export async function importAmazonFile(orgId: string, id: string, bytes: Uint8Array, actor: string, now: Date = new Date()): Promise<Locked<ShopRunResult>> {
  const shop = await findShop(orgId, id);
  if (shop.provider !== "AMAZON") throw new ValidationError("Dateien gibt es nur bei Amazon.");
  if (shop.status !== "ACTIVE") throw new ValidationError("Der Shop ist noch nicht eingeschaltet.");
  // Vor dem Protokoll: Eine falsche Datei ist kein Lauf.
  const file = parseAmazonFile(decodeAmazonBytes(bytes));
  return withShopLock(now, () =>
    runShop(shop, "FILE", actor, now, {}, async (row, count, result) => {
      result.before = (await importAmazon(row, file, count)).before;
      result.unknown = file.unknown;
    }),
  );
}
