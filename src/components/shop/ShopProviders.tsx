import Link from "next/link";
import { SHOP_PROVIDERS } from "@/lib/shop/types";
import { SHOP_SETUP } from "./shop-ui";

/** Auswahl des Shops: eine grosse Flaeche je Anbieter. */
export function ShopProviders() {
  return (
    <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
      {SHOP_PROVIDERS.map((p) => (
        <li key={p}>
          <Link href={`/shops/neu?anbieter=${p}`} className="card flex h-full min-h-20 flex-col justify-center gap-0.5 px-5 py-4 hover:bg-pen-wash">
            <span className="font-semibold text-ink">{SHOP_SETUP[p].name}</span>
            <span className="text-sm text-ink-muted">{SHOP_SETUP[p].summary}</span>
          </Link>
        </li>
      ))}
    </ul>
  );
}
