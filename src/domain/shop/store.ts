/** Verbindung eines Shops: anlegen, pruefen, einstellen, trennen. Zugangsdaten nur verschluesselt, sie verlassen diese Datei nur zum Abruf. */
import { z } from "zod";
import type { ShopConnection } from "@/generated/prisma/client";
import { dbInternal } from "@/lib/db";
import { decryptSecret, encryptSecret, SHOP_SECRET_PURPOSE } from "@/lib/crypto/secrets";
import { berlinDateKey } from "@/lib/berlin-time";
import { berlinDayOfIso } from "@/domain/accounting/incoming/read";
import { NotFoundError, ValidationError } from "@/domain/errors";
import { shopAdapter } from "@/lib/shop/registry";
import { createShopTransport, parseShopAddress, parseShopifyAddress } from "@/lib/shop/transport";
import { isShopProvider, ShopError, type ShopAccess, type ShopOrderData, type ShopProviderId, type ShopTransport } from "@/lib/shop/types";
import { shopConnectSchema, shopSettingsSchema, type ShopConnectInput } from "@/schemas/shop";
import { recordCreated, recordedChange, recordedTx } from "@/domain/audit/record";

export type ShopRow = ShopConnection;

/** Nur fuer Tests: Attrappe statt Netz, keine Wartezeit. */
export interface ShopDeps {
  http?: (host: string) => ShopTransport;
  wait?: (ms: number) => Promise<void>;
}

const configSchema = z.object({ basePath: z.string().max(120).default("") });
const secretsSchema = z.record(z.string().max(30), z.string().max(500));
const tokenSchema = z.object({ value: z.string().min(1), expiresAt: z.number() });

/** Groesster Zeitraum rueckwaerts beim Einschalten. */
export const MAX_IMPORT_DAYS = 400;

export async function findShop(orgId: string, id: string): Promise<ShopRow> {
  const row = await dbInternal.shopConnection.findFirst({ where: { id, orgId, status: { not: "REMOVED" } } });
  if (!row) throw new NotFoundError("Shop nicht gefunden.");
  return row;
}

export function accessFor(row: ShopRow, now: Date, deps: ShopDeps = {}): ShopAccess {
  if (row.host === null || row.secretsEnc === null) throw new ShopError("NOT_CONNECTED");
  const secrets = secretsSchema.parse(JSON.parse(decryptSecret(row.secretsEnc, SHOP_SECRET_PURPOSE)));
  const config = configSchema.parse(JSON.parse(row.configJson));
  let token: ShopAccess["token"] = null;
  if (row.tokenEnc !== null) {
    const t = tokenSchema.safeParse(JSON.parse(decryptSecret(row.tokenEnc, SHOP_SECRET_PURPOSE)));
    token = t.success ? t.data : null;
  }
  return {
    host: row.host,
    basePath: config.basePath,
    secrets,
    http: deps.http ? deps.http(row.host) : createShopTransport(row.host),
    now,
    token,
    // Nur solange dieselben Zugangsdaten gelten: ein Token alter Schluessel wird nie abgelegt.
    saveToken: async (t) => {
      await dbInternal.shopConnection.updateMany({ where: { id: row.id, secretsEnc: row.secretsEnc }, data: { tokenEnc: encryptSecret(JSON.stringify(t), SHOP_SECRET_PURPOSE) } });
    },
    wait: deps.wait ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms))),
  };
}

function partsOf(v: ShopConnectInput): { host: string | null; basePath: string; secrets: Record<string, string> | null } {
  if (v.provider === "AMAZON") return { host: null, basePath: "", secrets: null };
  if (v.provider === "SHOPIFY") {
    // Ein Token aus einer frueher im Shop angelegten App beginnt mit shpat_ und gilt ohne Anmeldung.
    const legacy = v.clientSecret.startsWith("shpat_") ? { token: v.clientSecret } : null;
    return { ...parseShopifyAddress(v.address), secrets: legacy ?? { clientId: v.clientId, clientSecret: v.clientSecret } };
  }
  const at = parseShopAddress(v.address);
  return { ...at, secrets: v.provider === "WOOCOMMERCE" ? { key: v.key, secret: v.secret } : { clientId: v.clientId, clientSecret: v.clientSecret } };
}

/**
 * Shop verbinden: erst testen, dann speichern. Ohne gelungenen Test entsteht nichts. `id` = Zugangsdaten eines vorhandenen Shops
 * erneuern; Anbieter und Adresse bleiben dabei gleich, damit keine Bestellungen eines anderen Shops dazukommen.
 */
export async function connectShop(orgId: string, raw: unknown, actor: string, opts: { id?: string; now?: Date; deps?: ShopDeps } = {}): Promise<{ id: string }> {
  const v = shopConnectSchema.parse(raw);
  const now = opts.now ?? new Date();
  const parts = partsOf(v);
  const existing = opts.id === undefined ? null : await findShop(orgId, opts.id);
  if (existing && (existing.provider !== v.provider || existing.host !== parts.host)) throw new ValidationError("Das ist ein anderer Shop. Verbinde ihn als neuen Shop.");
  if (!existing && parts.host !== null && (await dbInternal.shopConnection.findFirst({ where: { orgId, host: parts.host, configJson: JSON.stringify({ basePath: parts.basePath }), status: { not: "REMOVED" } }, select: { id: true } }))) {
    throw new ValidationError("Dieser Shop ist schon verbunden.");
  }
  const data = {
    name: v.name,
    host: parts.host,
    configJson: JSON.stringify({ basePath: parts.basePath }),
    secretsEnc: parts.secrets === null ? null : encryptSecret(JSON.stringify(parts.secrets), SHOP_SECRET_PURPOSE),
    tokenEnc: null,
    testedAt: now,
  };
  let token: { value: string; expiresAt: number } | null = null;
  if (v.provider !== "AMAZON") {
    const probe = { ...data, id: "", provider: v.provider } as unknown as ShopRow;
    const access = { ...accessFor(probe, now, opts.deps), saveToken: async (t: { value: string; expiresAt: number }) => void (token = t) };
    await shopAdapter(v.provider).test(access);
  }
  const stored = { ...data, tokenEnc: token === null ? null : encryptSecret(JSON.stringify(token), SHOP_SECRET_PURPOSE) };
  if (existing) {
    await recordedChange({ orgId, actor, at: now }, { table: "SHOP", where: { id: existing.id, orgId } }, (tx) => tx.shopConnection.update({ where: { id: existing.id }, data: { ...stored, lastRunOk: null, lastRunError: null } }));
    return { id: existing.id };
  }
  return recordedTx(orgId, async (tx) => {
    const created = await tx.shopConnection.create({ data: { ...stored, orgId, provider: v.provider, createdBy: actor }, select: { id: true } });
    await recordCreated(tx, { orgId, actor, at: now }, "SHOP", created.id);
    return created;
  });
}

/** Die letzten Bestellungen ansehen, ohne etwas zu speichern. */
export async function previewOrders(orgId: string, id: string, count = 5, opts: { now?: Date; deps?: ShopDeps } = {}): Promise<ShopOrderData[]> {
  const row = await findShop(orgId, id);
  if (row.provider === "AMAZON") return [];
  return shopAdapter(row.provider).latest(accessFor(row, opts.now ?? new Date(), opts.deps), count);
}

/** Einstellungen speichern; `activate` schaltet den Abruf ein. */
export async function saveShopSettings(orgId: string, id: string, raw: unknown, opts: { activate?: boolean; now?: Date; actor?: string } = {}): Promise<void> {
  const v = shopSettingsSchema.parse(raw);
  const now = opts.now ?? new Date();
  const row = await findShop(orgId, id);
  const today = berlinDateKey(now);
  if (v.importFrom > today) throw new ValidationError("Der erste Tag darf nicht in der Zukunft liegen.");
  const from = berlinDayOfIso(v.importFrom);
  if (now.getTime() - from.getTime() > MAX_IMPORT_DAYS * 86_400_000) throw new ValidationError("Der erste Tag darf höchstens ein Jahr zurückliegen.");
  if (v.mode === "INVOICE" && row.provider === "AMAZON") throw new ValidationError("Bei Amazon gibt es nur die Übernahme als Einnahme. Die Rechnung schreibt Amazon oder du dort.");
  // Frueherer Beginn: noch einmal von dort lesen. Schon uebernommene Bestellungen bleiben, wie sie sind.
  const earlier = row.importFrom !== null && from.getTime() < row.importFrom.getTime();
  await recordedChange({ orgId, actor: opts.actor ?? "system", at: now }, { table: "SHOP", where: { id: row.id, orgId } }, (tx) =>
    tx.shopConnection.update({
      where: { id: row.id },
      data: { ...v, importFrom: from, ...(earlier ? { syncedUntil: null } : {}), ...(opts.activate ? { status: "ACTIVE" } : {}) },
    }),
  );
}

export async function setShopPaused(orgId: string, id: string, paused: boolean, actor: string = "system"): Promise<void> {
  const row = await findShop(orgId, id);
  if (row.mode === null) throw new ValidationError("Stelle zuerst ein, was aus einer Bestellung werden soll.");
  await recordedChange({ orgId, actor }, { table: "SHOP", where: { id: row.id, orgId } }, (tx) => tx.shopConnection.update({ where: { id: row.id }, data: { status: paused ? "PAUSED" : "ACTIVE" } }));
}

/** Trennen: Zugangsdaten werden geloescht, uebernommene Bestellungen und Belege bleiben. */
export async function removeShop(orgId: string, id: string, actor: string = "system"): Promise<void> {
  const row = await findShop(orgId, id);
  await recordedChange({ orgId, actor, action: "DISCONNECT" }, { table: "SHOP", where: { id: row.id, orgId } }, (tx) => tx.shopConnection.update({ where: { id: row.id }, data: { status: "REMOVED", secretsEnc: null, tokenEnc: null } }));
}

export const providerOf = (row: Pick<ShopRow, "provider">): ShopProviderId => (isShopProvider(row.provider) ? row.provider : "WOOCOMMERCE");
