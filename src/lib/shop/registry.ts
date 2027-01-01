import { ShopError, type ShopAdapter, type ShopProviderId } from "./types";
import { shopify } from "./shopify";
import { shopware } from "./shopware";
import { woocommerce } from "./woocommerce";

const ADAPTERS: Readonly<Record<Exclude<ShopProviderId, "AMAZON">, ShopAdapter>> = { WOOCOMMERCE: woocommerce, SHOPIFY: shopify, SHOPWARE: shopware };

/** Anbieter mit Schnittstelle; Amazon kommt als Datei. */
export function shopAdapter(provider: string): ShopAdapter {
  const a = ADAPTERS[provider as keyof typeof ADAPTERS];
  if (!a) throw new ShopError("NOT_CONNECTED");
  return a;
}
