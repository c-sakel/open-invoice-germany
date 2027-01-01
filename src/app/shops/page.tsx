import Link from "next/link";
import { IfAllowed, IfReadOnly } from "@/components/auth/RoleProvider";
import { PageHeader } from "@/components/PageHeader";
import { StatusBadge, TonePill } from "@/components/StatusBadge";
import { ShopProviders } from "@/components/shop/ShopProviders";
import { SHOP_SETUP, shopModeText, shopTime } from "@/components/shop/shop-ui";
import { buttonClass } from "@/components/ui/Button";
import { listShops, type ShopCard } from "@/domain/shop/read";
import { getActiveOrg } from "@/lib/org";

export const dynamic = "force-dynamic";

function Shop({ shop }: { shop: ShopCard }) {
  const setup = shop.status === "SETUP";
  const href = setup ? `/shops/${shop.id}/einstellungen` : `/shops/${shop.id}`;
  return (
    <li className="card flex flex-col gap-3 p-5 text-sm">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-base font-semibold text-ink [overflow-wrap:anywhere]">{shop.name}</h2>
          <p className="text-ink-muted [overflow-wrap:anywhere]">{[SHOP_SETUP[shop.provider].name === shop.name ? null : SHOP_SETUP[shop.provider].name, shop.host].filter(Boolean).join(" · ")}</p>
        </div>
        {setup ? <TonePill tone="neutral">Noch nicht fertig</TonePill> : <StatusBadge status={shop.status} />}
      </div>
      <p className="flex-1 text-ink-soft">{shopModeText(shop)}</p>
      {shop.lastRunOk === false && shop.lastRunError ? <p className="rounded-md bg-stamp-tint/12 p-3 text-stamp">{shop.lastRunError}</p> : null}
      {setup ? null : (
        <p className="text-ink-muted">
          {shop.orders === 1 ? "1 Bestellung" : `${shop.orders} Bestellungen`}
          {shop.lastRunAt ? `, zuletzt geholt ${shopTime(shop.lastRunAt)}` : ""}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        {shop.review > 0 ? (
          <Link href={`${href}?status=review`} className={buttonClass("tonal", "sm")}>
            {shop.review === 1 ? "1 Bestellung prüfen" : `${shop.review} Bestellungen prüfen`}
          </Link>
        ) : null}
        <IfAllowed href={href}>
          <Link href={href} className={buttonClass(setup ? "primary" : "secondary", "sm")}>
            {setup ? "Einrichtung fertig machen" : "Bestellungen ansehen"}
          </Link>
        </IfAllowed>
      </div>
    </li>
  );
}

export default async function ShopsPage() {
  const org = await getActiveOrg();
  const shops = await listShops(org.id);
  return (
    <div className="space-y-6">
      <PageHeader
        title="Onlineshops"
        subtitle="Bestellungen aus deinem Shop werden hier von selbst zu Rechnungen oder Einnahmen."
        actions={
          shops.length > 0 ? (
            <IfAllowed href="/shops/neu">
              <Link href="/shops/neu" className={buttonClass("primary")}>
                Shop verbinden
              </Link>
            </IfAllowed>
          ) : null
        }
      />
      {shops.length > 0 ? (
        <ul className="grid gap-4 md:grid-cols-2">
          {shops.map((s) => (
            <Shop key={s.id} shop={s} />
          ))}
        </ul>
      ) : (
        <>
          <IfAllowed href="/shops/neu">
            <section className="space-y-3">
              <h2 className="text-[1.0625rem] font-semibold tracking-tight text-ink">Welchen Shop hast du?</h2>
              <ShopProviders />
              <p className="text-sm text-ink-muted">Verbinden dauert etwa fünf Minuten. Bevor etwas übernommen wird, siehst du deine letzten Bestellungen und entscheidest selbst.</p>
            </section>
          </IfAllowed>
          <IfReadOnly>
            <p className="card p-5 text-sm text-ink-soft">Es ist noch kein Shop verbunden.</p>
          </IfReadOnly>
        </>
      )}
      <p className="text-sm text-ink-muted">
        Du verkaufst auf eBay oder in einem anderen Shop? Erfasse die Verkäufe unter <Link href="/einnahmen" className="font-medium text-pen hover:underline">Andere Einnahmen</Link>, gern als eine Summe je Monat.
      </p>
    </div>
  );
}
