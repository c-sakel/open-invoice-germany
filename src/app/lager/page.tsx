import Link from "next/link";
import { NeedOrgNotice } from "@/components/NeedOrgNotice";
import { PageHeader } from "@/components/PageHeader";
import { Pagination } from "@/components/list/Pagination";
import { StockTabs } from "@/components/stock/StockTabs";
import { DataTable, nameCellCls } from "@/components/ui/DataTable";
import { listProductsPage } from "@/domain/product/list";
import { isLow, stockLevels } from "@/domain/stock/levels";
import { listLocations } from "@/domain/stock/locations";
import { productStockPath } from "@/domain/stock/scan";
import { fromMilli } from "@/lib/editor/parse";
import { dropInvalidFilterKeys, listHref } from "@/lib/list-query";
import { getActiveOrg } from "@/lib/org";
import { unitLabel } from "@/lib/units";
import { searchParam } from "@/schemas/list-search";
import { productListPageSchema } from "@/schemas/product-list";

export const dynamic = "force-dynamic";

export default async function LagerPage({ searchParams }: { searchParams: Promise<{ q?: string; offset?: string; bestand?: string }> }) {
  const org = await getActiveOrg().catch(() => null);
  if (!org) return <NeedOrgNotice />;
  const sp = await searchParams;
  const raw = { q: searchParam(sp.q), offset: sp.offset || undefined, bestand: sp.bestand || undefined };
  const parsed = productListPageSchema.safeParse(raw);
  const input = parsed.success ? parsed.data : productListPageSchema.parse(dropInvalidFilterKeys(raw, parsed.error));
  const low = input.bestand === "niedrig";
  const page = await listProductsPage(org.id, { ...input, bestand: low ? "niedrig" : "gefuehrt" });
  const [levels, locations] = await Promise.all([stockLevels(org.id, page.rows.map((r) => r.id)), listLocations(org.id, { includeArchived: true })]);
  const placeName = new Map(locations.map((l) => [l.id, l.name]));
  type Row = (typeof page.rows)[number];
  const total = (r: Row) => levels.get(r.id)?.totalMilli ?? 0;
  const tab = (href: string, label: string, on: boolean) => (
    <Link href={href} aria-current={on ? "true" : undefined} className={`inline-flex min-h-9 items-center rounded-full px-3 text-sm font-medium ${on ? "bg-pen-wash text-pen" : "text-ink-soft hover:bg-well"}`}>
      {label}
    </Link>
  );

  return (
    <div className="space-y-5">
      <PageHeader title="Lager" />
      <StockTabs active="bestand" q={input.q ?? ""} />
      <div className="flex gap-1">
        {tab(listHref("/lager", { q: input.q }), "Alle", !low)}
        {tab(listHref("/lager", { q: input.q, bestand: "niedrig" }), "Bald leer", low)}
      </div>
      <div className="rounded-[var(--radius-card)] bg-sheet px-2 shadow-[var(--shadow-card)] sm:px-3">
        <DataTable
          caption="Artikel mit Lagerbestand"
          rows={page.rows}
          rowKey={(p) => p.id}
          empty={
            input.q
              ? { text: `Kein Artikel mit Lagerbestand passt zu „${input.q}“.`, action: { label: "Alle anzeigen", href: "/lager" } }
              : low
                ? { text: "Nichts ist knapp." }
                : { text: "Noch kein Artikel mit Lagerbestand. Öffne einen Artikel und schalte „Lagerbestand führen“ ein.", action: { label: "Zu den Produkten", href: "/produkte" } }
          }
          columns={[
            {
              key: "name",
              header: "Artikel",
              mobile: "title",
              cell: (p) => (
                <Link prefetch={false} href={productStockPath(p.id)} className={`${nameCellCls} font-medium text-pen hover:underline`}>
                  {p.name}
                </Link>
              ),
            },
            { key: "nr", header: "Nr.", mobile: "meta", cell: (p) => <span className="text-ink-muted">{p.articleNumber ?? "—"}</span> },
            ...(locations.length > 0
              ? [
                  {
                    key: "place",
                    header: "Ort",
                    mobile: "meta" as const,
                    cell: (p: Row) => <span className="text-ink-soft">{(levels.get(p.id)?.byLocation ?? []).map((l) => (l.locationId ? (placeName.get(l.locationId) ?? "—") : "Ohne Ort")).join(", ") || "—"}</span>,
                  },
                ]
              : []),
            { key: "min", header: "Mindestens", align: "right", mobile: "hidden", cell: (p) => <span className="text-ink-muted">{p.minStockMilli ? fromMilli(p.minStockMilli) : "—"}</span> },
            {
              key: "stock",
              header: "Bestand",
              mobile: "amount",
              cell: (p) => (
                <span className={isLow(p, total(p)) ? "font-semibold text-stamp" : undefined}>
                  {fromMilli(total(p))} {unitLabel(p.unit)}
                </span>
              ),
            },
          ]}
        />
        <Pagination basePath="/lager" searchParams={{ q: input.q, bestand: low ? "niedrig" : undefined }} total={page.total} limit={page.limit} offset={page.offset} />
      </div>
    </div>
  );
}
