import { notFound } from "next/navigation";
import { accountingScope } from "@/components/incoming/incoming-nav";
import { PageHeader } from "@/components/PageHeader";
import { ShopPower } from "@/components/shop/ShopButtons";
import { ShopConnectForm } from "@/components/shop/ShopConnectForm";
import { ShopSettingsForm } from "@/components/shop/ShopSettingsForm";
import { ShopSteps } from "@/components/shop/ShopSteps";
import { Card } from "@/components/ui/Card";
import { NotFoundError } from "@/domain/errors";
import { previewShop, shopView } from "@/domain/shop/read";
import { findShop } from "@/domain/shop/store";
import { berlinDateKey } from "@/lib/berlin-time";
import { getActiveOrg } from "@/lib/org";

export const dynamic = "force-dynamic";

/** Schritt 3 beim Verbinden und spaeter die Einstellungen eines Shops. */
export default async function ShopEinstellungenPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const org = await getActiveOrg();
  const row = await findShop(org.id, id).catch((e: unknown) => {
    if (e instanceof NotFoundError) notFound();
    throw e;
  });
  const shop = shopView(row);
  const fresh = shop.status === "SETUP";
  const accounting = (await accountingScope(org.id)) !== null;
  // Nicht abwarten: Das Formular ist sofort da, die Bestellungen kommen nach.
  const preview = shop.provider === "AMAZON" ? null : previewShop(org.id, shop.id);
  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <PageHeader title={fresh ? `${shop.name} einrichten` : `${shop.name}: Einstellungen`} backHref={fresh ? "/shops" : `/shops/${shop.id}`} backLabel={fresh ? "Onlineshops" : shop.name} />
      {fresh && shop.provider !== "AMAZON" ? <ShopSteps from={3} to={3} /> : null}
      <ShopSettingsForm shop={shop} today={berlinDateKey(new Date())} accounting={accounting} preview={preview} />
      {fresh || shop.provider === "AMAZON" ? null : (
        <details className="card p-4 sm:p-5.5">
          <summary className="min-h-8 cursor-pointer font-semibold text-ink">Neue Schlüssel eintragen</summary>
          <p className="mt-2 mb-4 text-sm text-ink-soft">Nur nötig, wenn der Shop die alten nicht mehr annimmt. Der Shop bleibt derselbe: {shop.host}</p>
          <ShopConnectForm provider={shop.provider} existing={{ id: shop.id, name: shop.name, host: shop.host }} />
        </details>
      )}
      {fresh ? (
        <ShopPower id={shop.id} name={shop.name} paused={false} fresh />
      ) : (
        <Card title="Pause oder Ende">
          <ShopPower id={shop.id} name={shop.name} paused={shop.status === "PAUSED"} />
        </Card>
      )}
    </div>
  );
}
