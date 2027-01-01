import { PageHeader } from "@/components/PageHeader";
import { ShopConnectForm } from "@/components/shop/ShopConnectForm";
import { ShopProviders } from "@/components/shop/ShopProviders";
import { ShopSteps } from "@/components/shop/ShopSteps";
import { SHOP_SETUP } from "@/components/shop/shop-ui";
import { Card } from "@/components/ui/Card";
import { isShopProvider } from "@/lib/shop/types";

export const dynamic = "force-dynamic";

/** Shop verbinden: erst waehlen, dann Schluessel holen und eintragen. Danach geht es auf der Einstellungsseite weiter. */
export default async function NeuerShopPage({ searchParams }: { searchParams: Promise<{ anbieter?: string | string[] }> }) {
  const { anbieter } = await searchParams;
  if (typeof anbieter !== "string" || !isShopProvider(anbieter)) {
    return (
      <div className="space-y-6">
        <PageHeader title="Welchen Shop hast du?" backHref="/shops" backLabel="Onlineshops" />
        <ShopProviders />
      </div>
    );
  }
  const setup = SHOP_SETUP[anbieter];
  const file = setup.address === null;
  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <PageHeader title={file ? `${setup.name} einrichten` : `${setup.name} verbinden`} backHref="/shops/neu" backLabel="Anderer Shop" />
      {file ? null : <ShopSteps from={1} to={2} />}
      <Card title={file ? "So kommen deine Verkäufe hierher" : "1. Schlüssel im Shop holen"}>
        <ol className="list-decimal space-y-2 pl-5 text-sm text-ink-soft [overflow-wrap:anywhere] marker:font-semibold marker:text-ink">
          {setup.steps.map((s) => (
            <li key={s}>{s}</li>
          ))}
        </ol>
        <a href={setup.docsUrl} target="_blank" rel="noopener noreferrer" className="mt-3 inline-flex min-h-8 items-center text-sm font-medium text-pen hover:underline">
          Anleitung von {setup.name} öffnen
        </a>
      </Card>
      <Card title={file ? "Name" : "2. Hier eintragen"}>
        <ShopConnectForm provider={anbieter} />
      </Card>
    </div>
  );
}
