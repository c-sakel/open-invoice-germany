import { AllowedLink } from "@/components/auth/AllowedLink";
import { IfAllowed } from "@/components/auth/RoleProvider";
import Link from "next/link";
import { PageHeader } from "@/components/PageHeader";
import { CsvLink } from "@/components/ui/CsvLink";
import { getActiveOrg } from "@/lib/org";
import { ensureArticleNumbers } from "@/domain/numbering/ranges";
import { formatCents } from "@/lib/money";
import { unitLabel } from "@/lib/units";
import { archiveProduct } from "@/app/actions/masterdata";
import { DataTable, nameCellCls } from "@/components/ui/DataTable";
import { StatusBadge } from "@/components/StatusBadge";
import { ListSearch } from "@/components/list/ListSearch";
import { Pagination } from "@/components/list/Pagination";
import { listProductsPage, PRODUCT_LIST_PAGE_SIZE } from "@/domain/product/list";
import { dropInvalidFilterKeys, listHref } from "@/lib/list-query";
import { searchParam } from "@/schemas/list-search";
import { productListPageSchema } from "@/schemas/product-list";
import { loadDocumentSettings } from "@/domain/document/settings";
import { effectiveTaxScheme, productEndPriceCents, productPriceForScheme } from "@/lib/small-business";
import { formatTaxPercent } from "@/lib/tax-rate";
import { isLow, productsTracked, trackedTotals } from "@/domain/stock/levels";
import { productStockPath } from "@/domain/stock/scan";
import { fromMilli } from "@/lib/editor/parse";
import { topProducts } from "@/domain/reporting/top-products";
import { pageRights } from "@/lib/auth/viewer-access";
import { buttonClass } from "@/components/ui/Button";

export const dynamic = "force-dynamic";

export default async function ProduktePage({ searchParams }: { searchParams: Promise<{ q?: string; offset?: string; archiviert?: string; bestand?: string }> }) {
  const sp = await searchParams;
  const raw = { q: searchParam(sp.q), offset: sp.offset || undefined, archiviert: sp.archiviert || undefined, bestand: sp.bestand || undefined };
  const parsed = productListPageSchema.safeParse(raw);
  const input = parsed.success ? parsed.data : productListPageSchema.parse(dropInvalidFilterKeys(raw, parsed.error));
  const query = input.q ?? "";
  const filters = { q: query, archiviert: input.archiviert, bestand: input.bestand };

  let page: Awaited<ReturnType<typeof listProductsPage>> = { rows: [], total: 0, limit: PRODUCT_LIST_PAGE_SIZE, offset: 0 };
  let currency = "EUR";
  let smallBusiness = false;
  // Umsatzzahlen gehoeren zu den Auswertungen.
  const showRevenue = (await pageRights()).read("AUSWERTUNGEN");
  const revenueByProduct = new Map<string, number>();
  // Ohne eingerichtete Organisation bleibt die Liste leer; Datenbankfehler gehen an die Fehlerseite (wie bei den Kunden).
  const org = await getActiveOrg().catch(() => null);
  if (org) {
    // Selbstheilung (Nit, Final-Review, analog Kundenliste): Bestandsprodukte ohne
    // Artikelnummer bekommen beim ersten Laden der Liste eine — idempotent.
    await ensureArticleNumbers(org.id);
    page = await listProductsPage(org.id, input);
    // G12: Umsatz je Produkt (12 Monate) in Standardwaehrung — Inline-Balken relativ zum Maximum.
    smallBusiness = effectiveTaxScheme(org) === "KLEINUNTERNEHMER";
    currency = (await loadDocumentSettings(org.id)).defaultCurrency;
    const top = showRevenue ? await topProducts(org.id, { limit: 10 }) : [];
    for (const t of top) if (t.currency === currency) revenueByProduct.set(t.productId, t.netCents);
  }
  const products = page.rows;
  const stock = org ? await trackedTotals(org.id, products) : new Map<string, number>();
  // Spalte und Filter erscheinen nur, wenn ueberhaupt ein Artikel Bestand fuehrt.
  const showStock = stock.size > 0 || (org !== null && (await productsTracked(org.id)));
  const maxRevenue = Math.max(0, ...revenueByProduct.values());

  return (
    <div className="space-y-6">
      <PageHeader
        title="Produkte & Leistungen"
        subtitle={`${page.total} ${page.total === 1 ? "Produkt" : "Produkte"}`}
        actions={
          <>
            <CsvLink href={listHref("/api/exports/produkte.csv", filters)} what="Produkte" />
            <IfAllowed href="/produkte/import">
              <Link href="/produkte/import" className="text-sm text-ink-soft underline-offset-2 hover:underline">
                Importieren
              </Link>
            </IfAllowed>
            <IfAllowed href="/produkte/neu">
              <Link href="/produkte/neu" className={buttonClass("primary")}>
                Neues Produkt
              </Link>
            </IfAllowed>
          </>
        }
      />

      <div className="flex flex-wrap items-center justify-between gap-2">
        <ListSearch basePath="/produkte" q={query} placeholder="Suche nach Name, Artikelnummer, Beschreibung…" keep={{ archiviert: input.archiviert, bestand: input.bestand }} />
        <div className="flex flex-wrap gap-x-5 gap-y-1 text-sm font-medium text-pen">
          {showStock && (
            <Link href={listHref("/produkte", { ...filters, bestand: input.bestand ? undefined : "niedrig" })} className="hover:underline">
              {input.bestand ? "Alle Artikel anzeigen" : "Bald leer"}
            </Link>
          )}
          <Link href={listHref("/produkte", { ...filters, archiviert: input.archiviert ? undefined : "1" })} className="hover:underline">
            {input.archiviert ? "Archivierte ausblenden" : "Archivierte anzeigen"}
          </Link>
        </div>
      </div>

      <div className="card p-2 sm:p-3">
        <DataTable
          caption="Produkte und Leistungen"
          rows={products}
          rowKey={(p) => p.id}
          empty={
            input.bestand && !query
              ? { text: "Nichts ist knapp.", action: { label: "Alle anzeigen", href: "/produkte" } }
              : query || page.total > 0
              ? { text: "Keine Produkte auf dieser Seite oder zu dieser Suche.", action: { label: "Alle anzeigen", href: "/produkte" } }
              : {
                  text: "Noch keine Produkte. Ein Katalog ist optional — du kannst Positionen auch direkt in der Rechnung eintippen.",
                  action: { label: "Neu anlegen", href: "/produkte/neu" },
                }
          }
          columns={[
            { key: "nr", header: "Nr.", mobile: "meta", cell: (p) => <span className="text-ink-muted">{p.articleNumber ?? "—"}</span> },
            {
              key: "name",
              header: "Bezeichnung",
              mobile: "title",
              cell: (p) => (
                <>
                  <AllowedLink prefetch={false} href={`/produkte/${p.id}`} className={`${nameCellCls} font-medium text-pen hover:underline`}>
                    {p.name}
                  </AllowedLink>
                  {p.differential && <span className="ml-2 rounded bg-well px-1.5 py-0.5 text-xs text-ink-soft">§ 25a</span>}
                  {p.isArchived && (
                    <span className="ml-2">
                      <StatusBadge status="ARCHIVED" />
                    </span>
                  )}
                </>
              ),
            },
            { key: "unit", header: "Einheit", mobile: "meta", cell: (p) => <span className="text-ink-soft">{unitLabel(p.unit)}</span> },
            // Kleinunternehmer sehen nur den Endpreis, ohne Steuersatz.
            ...(smallBusiness
              ? [{ key: "end", header: "Endpreis", mobile: "amount" as const, cell: (p: (typeof products)[number]) => formatCents(productEndPriceCents(p)) }]
              : [
                  {
                    key: "net",
                    header: "Netto",
                    mobile: "amount" as const,
                    cell: (p: (typeof products)[number]) => formatCents(productPriceForScheme(p, "REGULAR").unitNetPriceCents),
                  },
                  { key: "tax", header: "USt", align: "right" as const, mobile: "meta" as const, cell: (p: (typeof products)[number]) => formatTaxPercent(p.taxRate) },
                ]),
            ...(showStock
              ? [
                  {
                    key: "stock",
                    header: "Bestand",
                    align: "right" as const,
                    mobile: "meta" as const,
                    cell: (p: (typeof products)[number]) => {
                      const milli = stock.get(p.id);
                      if (milli === undefined) return <span className="hidden text-ink-muted md:inline">—</span>;
                      return (
                        <Link prefetch={false} href={productStockPath(p.id)} className={`whitespace-nowrap hover:underline ${isLow(p, milli) ? "font-semibold text-stamp" : "text-ink-soft"}`}>
                          <span className="md:hidden">Bestand </span>
                          {fromMilli(milli)}
                        </Link>
                      );
                    },
                  },
                ]
              : []),
            ...(showRevenue
              ? [
                  {
                    key: "revenue",
                    header: "Umsatz (12 Monate)",
                    align: "right" as const,
                    mobile: "meta" as const,
                    cell: (p: (typeof products)[number]) => {
                      const cents = revenueByProduct.get(p.id) ?? 0;
                      const pct = maxRevenue > 0 ? Math.max(0, Math.min(100, Math.round((cents / maxRevenue) * 100))) : 0;
                      if (cents <= 0) return <span className="hidden text-ink-muted md:inline">—</span>;
                      return (
                        <span className="inline-flex items-center justify-end gap-2">
                          <span aria-hidden="true" className="inline-block h-1.5 w-16 overflow-hidden rounded-full bg-well">
                            <span className="block h-full rounded-full bg-pen-fill" style={{ width: `${pct}%` }} />
                          </span>
                          <span className="tabular whitespace-nowrap text-ink-soft">{formatCents(cents, currency)}</span>
                        </span>
                      );
                    },
                  },
                ]
              : []),
            {
              key: "action",
              header: "Aktion",
              align: "right",
              mobile: "meta",
              cell: (p) => p.isArchived ? <span className="text-xs text-ink-muted">—</span> : (
                <IfAllowed>
                  <form action={archiveProduct} className="inline">
                    <input type="hidden" name="id" value={p.id} />
                    <button className="inline-flex min-h-8 items-center text-xs text-ink-muted hover:text-stamp">Archivieren</button>
                  </form>
                </IfAllowed>
              ),
            },
          ]}
        />
        <Pagination basePath="/produkte" searchParams={filters} total={page.total} limit={page.limit} offset={page.offset} />
      </div>
    </div>
  );
}
