import { NeedOrgNotice } from "@/components/NeedOrgNotice";
import { PageHeader } from "@/components/PageHeader";
import { LabelPrinter, type LabelItem } from "@/components/stock/LabelPrinter";
import { StockTabs } from "@/components/stock/StockTabs";
import { prisma } from "@/lib/db";
import { listLocations } from "@/domain/stock/locations";
import { getActiveOrg } from "@/lib/org";
import { searchParam } from "@/schemas/list-search";

export const dynamic = "force-dynamic";

/** `?artikel=<id>` bzw. `?ort=<id>` (oder `ort=alle`) fuellt die Auswahl vor. */
export default async function EtikettenPage({ searchParams }: { searchParams: Promise<{ artikel?: string; ort?: string }> }) {
  const org = await getActiveOrg().catch(() => null);
  if (!org) return <NeedOrgNotice />;
  const sp = await searchParams;
  const productId = searchParam(sp.artikel);
  const locationId = searchParam(sp.ort);
  const select = { id: true, name: true, articleNumber: true } as const;
  const toItem = (p: { id: string; name: string; articleNumber: string | null }): LabelItem => ({ kind: "PRODUCT", id: p.id, title: p.name, subtitle: p.articleNumber ?? "" });
  const [wanted, tracked, places] = await Promise.all([
    productId ? prisma.product.findFirst({ where: { id: productId, orgId: org.id }, select }) : null,
    // Hoechstens so viele, wie ein Druckauftrag fasst.
    prisma.product.findMany({ where: { orgId: org.id, trackStock: true, isArchived: false }, select, orderBy: { name: "asc" }, take: 500 }),
    listLocations(org.id),
  ]);
  const locations = places.slice(0, 500).map((l): LabelItem => ({ kind: "LOCATION", id: l.id, title: l.name, subtitle: l.code }));

  return (
    <div className="space-y-5">
      <PageHeader title="Lager" />
      <StockTabs active="etiketten" />
      <LabelPrinter initial={[...(wanted ? [toItem(wanted)] : []), ...locations.filter((l) => locationId === "alle" || l.id === locationId)]} locations={locations} tracked={tracked.map(toItem)} />
    </div>
  );
}
