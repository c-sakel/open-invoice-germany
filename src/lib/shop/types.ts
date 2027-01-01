/**
 * Gemeinsame Form einer Shop-Bestellung. Jeder Anbieter (WooCommerce, Shopify, Shopware, Amazon-Datei) uebersetzt seine Antwort
 * hierher; alles danach (Steuer, Rechnung, Einnahme) kennt nur diese Form. Ohne Datenbank und ohne Netz.
 *
 * Geld sind ganze Cent in der Waehrung des Shops. Zeilen stehen NACH Rabatt, Netto und Steuer getrennt.
 */
import { z } from "zod";

export const SHOP_PROVIDERS = ["WOOCOMMERCE", "SHOPIFY", "SHOPWARE", "AMAZON"] as const;
export type ShopProviderId = (typeof SHOP_PROVIDERS)[number];

export function isShopProvider(v: string): v is ShopProviderId {
  return (SHOP_PROVIDERS as readonly string[]).includes(v);
}

/** Auffaelligkeiten, die der Anbieter beim Uebersetzen erkennt; jede fuehrt zu „bitte pruefen“. */
export const SHOP_FLAGS = ["TEST_ORDER", "GIFT_CARD", "TAX_UNCLEAR", "MARKETPLACE_TAX", "FOREIGN_STOCK", "BUYER_HIDDEN", "REFUND_UNCLEAR", "ROW_UNKNOWN"] as const;
export type ShopFlag = (typeof SHOP_FLAGS)[number];

const cents = z.number().int().min(-2_000_000_000).max(2_000_000_000);
const iso = z.iso.datetime();
const text = (max: number) => z.string().max(max);

export const shopAddressSchema = z.object({
  company: text(200).nullable(),
  name: text(200).nullable(),
  line1: text(200).nullable(),
  line2: text(200).nullable(),
  postalCode: text(30).nullable(),
  city: text(120).nullable(),
  /** ISO 3166-1 alpha-2, Grossbuchstaben. */
  country: z.string().regex(/^[A-Z]{2}$/).nullable(),
});
export type ShopAddress = z.infer<typeof shopAddressSchema>;

export const shopLineSchema = z.object({
  kind: z.enum(["ITEM", "SHIPPING", "FEE", "DISCOUNT"]),
  /** Kennung der Zeile beim Anbieter (Bezug fuer Erstattungen). */
  ref: text(100).nullable(),
  sku: text(100).nullable(),
  title: text(500),
  quantityMilli: z.number().int().min(1).max(2_000_000_000),
  /** Nur DISCOUNT ist negativ. */
  netCents: cents,
  taxCents: cents,
  /** Prozent; null = nicht eindeutig. */
  taxRate: z.number().min(0).max(100).nullable(),
});
export type ShopLine = z.infer<typeof shopLineSchema>;

export const shopRefundSchema = z.object({
  externalId: text(100).min(1),
  refundedAt: iso,
  /** Immer positiv. */
  grossCents: cents.min(0),
  /** Anteile je Steuersatz, positiv; leer = der Anbieter nennt keine Aufteilung. */
  parts: z.array(z.object({ taxRate: z.number().min(0).max(100), netCents: cents.min(0), taxCents: cents.min(0) })).max(20),
  /** Zurueckgegebene Artikel mit Menge (fuer Lager und Gutschrift). */
  items: z.array(z.object({ ref: text(100), quantityMilli: z.number().int().min(1) })).max(500),
  flags: z.array(z.enum(SHOP_FLAGS)).max(10),
});
export type ShopRefundData = z.infer<typeof shopRefundSchema>;

export const shopOrderSchema = z.object({
  externalId: text(100).min(1),
  number: text(100).min(1),
  orderedAt: iso,
  updatedAt: iso.nullable(),
  paidAt: iso.nullable(),
  /** WAITING = im Shop noch nicht bezahlt oder nicht bestaetigt, CANCELLED = im Shop abgebrochen. */
  phase: z.enum(["WAITING", "READY", "CANCELLED"]),
  status: text(60),
  currency: z.string().regex(/^[A-Z]{3}$/),
  buyer: z.object({
    email: text(254).nullable(),
    vatId: text(30).nullable(),
    billing: shopAddressSchema,
    shipping: shopAddressSchema.nullable(),
  }),
  lines: z.array(shopLineSchema).max(1_000),
  netCents: cents,
  taxCents: cents,
  grossCents: cents,
  payment: z.object({
    label: text(100).nullable(),
    /** Code der Zahlungsart in diesem Programm, siehe payment-method.ts. */
    method: text(40),
    transactionId: text(200).nullable(),
    feeCents: cents.nullable(),
  }),
  /** Verkauf ueber einen Marktplatz: Name und ob dieser die Steuer schuldet. */
  marketplace: z.object({ name: text(60), collectsTax: z.boolean() }).nullable(),
  refunds: z.array(shopRefundSchema).max(200),
  flags: z.array(z.enum(SHOP_FLAGS)).max(10),
});
export type ShopOrderData = z.infer<typeof shopOrderSchema>;

export interface ShopProduct {
  sku: string;
  title: string;
  /** Preis wie im Shop gepflegt. */
  priceCents: number;
  priceIncludesTax: boolean;
  /** null = Shop nennt keinen Satz. */
  taxRate: number | null;
  gtin: string | null;
}

/** Feste Fehlercodes; nie ein Antworttext des Shops. */
export const SHOP_ERROR_CODES = [
  "ADDRESS_INVALID", "NETWORK_BLOCKED", "NETWORK_FAILED", "TIMEOUT", "REDIRECT", "NOT_A_SHOP", "LOGIN_FAILED", "RIGHTS_MISSING", "CUSTOMER_DATA_LOCKED", "NOT_SAME_ORGANIZATION",
  "RATE_LIMIT", "SHOP_DOWN", "ANSWER_INVALID", "TOO_LARGE", "NOT_CONNECTED", "FILE_INVALID", "FILE_COLUMNS", "FILE_CURRENCY", "INTERNAL",
] as const;
export type ShopErrorCode = (typeof SHOP_ERROR_CODES)[number];

export class ShopError extends Error {
  constructor(readonly code: ShopErrorCode) {
    super(`Onlineshop: ${code}`);
    this.name = "ShopError";
  }
}

export interface ShopHttpRequest {
  url: string;
  method: "GET" | "POST";
  headers?: Record<string, string>;
  body?: string;
  maxBytes?: number;
}
export interface ShopHttpResponse {
  status: number;
  body: string;
  headers: Readonly<Record<string, string>>;
}
export type ShopTransport = (req: ShopHttpRequest) => Promise<ShopHttpResponse>;

/** Zugang zum Shop waehrend eines Laufs. */
export interface ShopAccess {
  host: string;
  /** "" oder "/shop", wenn der Shop in einem Unterordner liegt. */
  basePath: string;
  secrets: Readonly<Record<string, string>>;
  http: ShopTransport;
  now: Date;
  /** Gemerktes Zugangstoken; `save` legt ein neues verschluesselt ab. */
  token: { value: string; expiresAt: number } | null;
  saveToken(token: { value: string; expiresAt: number }): Promise<void>;
  /** Pause, wenn der Shop um Geduld bittet (in Tests ohne Wartezeit). */
  wait(ms: number): Promise<void>;
}

export interface ShopPage<T> {
  items: T[];
  /** null = letzte Seite. */
  next: string | null;
}

/** Ein Anbieter mit Schnittstelle; liest nur. */
export interface ShopAdapter {
  /** Prueft Anmeldung und Leserecht. Liefert den Namen des Shops, falls bekannt. */
  test(a: ShopAccess): Promise<{ name: string | null }>;
  /** Neueste Bestellungen zuerst (Vorschau). */
  latest(a: ShopAccess, count: number): Promise<ShopOrderData[]>;
  /** Seit `since` geaenderte Bestellungen, aelteste Aenderung zuerst. */
  changed(a: ShopAccess, since: Date, cursor: string | null): Promise<ShopPage<ShopOrderData>>;
  products(a: ShopAccess, cursor: string | null): Promise<ShopPage<ShopProduct>>;
}
