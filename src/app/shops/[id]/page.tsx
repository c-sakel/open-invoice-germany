import Link from "next/link";
import { notFound } from "next/navigation";
import { IfAllowed } from "@/components/auth/RoleProvider";
import { ListSearch } from "@/components/list/ListSearch";
import { Pagination } from "@/components/list/Pagination";
import { StatusTabs } from "@/components/list/StatusTabs";
import { PageHeader } from "@/components/PageHeader";
import { AmazonUpload } from "@/components/shop/AmazonUpload";
import { ShopFetch } from "@/components/shop/ShopButtons";
import { ShopReview } from "@/components/shop/ShopReview";
import { ShopStateBadge } from "@/components/shop/ShopStateBadge";
import { SHOP_TAB_LABEL, shopDay, shopModeText, shopMonth, shopRunText, shopTime } from "@/components/shop/shop-ui";
import { buttonClass } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { DataTable, nameCellCls, type DataColumn } from "@/components/ui/DataTable";
import { NotFoundError } from "@/domain/errors";
import { listShopOrders, shopCounts, shopFees, shopOrderQuerySchema, shopRuns, shopView, type ShopOrderItem } from "@/domain/shop/read";
import { findShop } from "@/domain/shop/store";
import { shopErrorText } from "@/domain/shop/texts";
import { formatCents } from "@/lib/money";
import { getActiveOrg } from "@/lib/org";
import { SHOP_ORDER_FILTERS } from "@/schemas/shop";

export const dynamic = "force-dynamic";

type SP = Record<string, string | string[] | undefined>;
const first = (v: string | string[] | undefined): string | undefined => (Array.isArray(v) ? v[0] : v);

/** Was aus der Bestellung geworden ist, mit Link zum Beleg. */
function Result({ order }: { order: ShopOrderItem }) {
  const link = "inline-flex min-h-8 items-center font-medium text-pen hover:underline";
  const credits = order.refunds.filter((r) => r.creditInvoice !== null);
  if (order.invoice) {
    return (
      <span className="inline-flex flex-col [overflow-wrap:anywhere]">
        <Link prefetch={false} href={`/rechnungen/${order.invoice.id}`} className={link}>
          {order.invoice.number ?? "Entwurf"}
        </Link>
        {credits.map((r) => (
          <Link key={r.id} prefetch={false} href={`/rechnungen/${r.creditInvoice!.id}`} className={link}>
            Gutschrift {r.creditInvoice!.number}
          </Link>
        ))}
      </span>
    );
  }
  if (order.income) {
    return (
      <Link prefetch={false} href={`/einnahmen/${order.income.id}`} className={link}>
        {order.income.orders > 1 ? "Tagessumme" : order.income.status === "DRAFT" ? "Einnahme (Entwurf)" : "Einnahme"}
      </Link>
    );
  }
  return <span className="text-ink-muted">{order.state === "IGNORED" ? order.problem?.text : "–"}</span>;
}

export default async function ShopPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<SP> }) {
  const [{ id }, sp, org] = await Promise.all([params, searchParams, getActiveOrg()]);
  const row = await findShop(org.id, id).catch((e: unknown) => {
    if (e instanceof NotFoundError) notFound();
    throw e;
  });
  const shop = shopView(row);
  const parsed = shopOrderQuerySchema.safeParse({ status: first(sp.status) || undefined, q: first(sp.q)?.slice(0, 100), offset: first(sp.offset) || undefined });
  const query = parsed.success ? parsed.data : shopOrderQuerySchema.parse({});
  const [list, counts, runs, fees] = await Promise.all([listShopOrders(org.id, { ...query, shopId: shop.id }), shopCounts(shop.id), shopRuns(shop.id), shopFees(shop.id)]);
  const base = `/shops/${shop.id}`;
  const keep = { q: query.q || undefined, status: query.status === "all" ? undefined : query.status };
  const amazon = shop.provider === "AMAZON";

  const columns: DataColumn<ShopOrderItem>[] = [
    {
      key: "number", header: "Bestellung", mobile: "title",
      cell: (r) => (
        <span className={nameCellCls}>
          <span className="font-medium text-ink">{r.number}</span>
          {r.buyerName ? <span className="block text-xs text-ink-muted">{r.buyerName}</span> : null}
        </span>
      ),
    },
    { key: "date", header: "Datum", mobile: "meta", cell: (r) => <span className="text-ink-soft">{shopDay(r.orderedAt)}</span> },
    { key: "payment", header: "Bezahlt mit", mobile: "hidden", wideOnly: true, cell: (r) => <span className="text-ink-soft">{r.payment ?? "–"}</span> },
    {
      key: "state", header: "Stand", mobile: "meta",
      cell: (r) =>
        r.needsUser ? (
          <Link href={`${base}?status=review&q=${encodeURIComponent(r.number)}`} className="inline-flex min-h-8 items-center hover:underline">
            <ShopStateBadge state="REVIEW" />
          </Link>
        ) : (
          <ShopStateBadge state={r.state} />
        ),
    },
    { key: "result", header: "Beleg", mobile: "meta", cell: (r) => <Result order={r} /> },
    { key: "gross", header: "Betrag", mobile: "amount", cell: (r) => <span className="font-medium">{formatCents(r.grossCents, r.currency)}</span> },
  ];

  return (
    <div className="space-y-6">
      <PageHeader
        title={shop.name}
        subtitle={`${shopModeText(shop)}${amazon || shop.lastRunAt === null ? "" : ` Zuletzt geholt ${shopTime(shop.lastRunAt)}.`}`}
        backHref="/shops"
        backLabel="Onlineshops"
        actions={
          <>
            <ShopFetch id={shop.id} fetchable={!amazon && shop.status === "ACTIVE"} review={counts.review} />
            <IfAllowed href={`${base}/einstellungen`}>
              <Link href={`${base}/einstellungen`} className={buttonClass("secondary")}>
                Einstellungen
              </Link>
            </IfAllowed>
          </>
        }
      />
      {shop.status === "PAUSED" ? <p className="rounded-md bg-seal-tint/12 p-3 text-sm text-ink">Pausiert. Es kommen gerade keine neuen Bestellungen dazu.</p> : null}
      {shop.lastRunOk === false && shop.lastRunError ? <p role="alert" className="rounded-md bg-stamp-tint/12 p-3 text-sm text-stamp">Der letzte Abruf hat nicht geklappt. {shop.lastRunError}</p> : null}
      {amazon && shop.status === "ACTIVE" ? <AmazonUpload id={shop.id} /> : null}
      <StatusTabs basePath={base} searchParams={keep} tabs={SHOP_ORDER_FILTERS.map((value) => ({ value, label: SHOP_TAB_LABEL[value], count: value === "review" ? counts.review : value === "open" ? counts.open : null }))} active={query.status} />
      <ListSearch basePath={base} q={query.q} placeholder="Bestellnummer, Käufer oder Betrag" keep={{ ...keep, q: undefined }} />
      {query.status === "review" && list.rows.length > 0 ? (
        <>
          <ul className="space-y-3">
            {list.rows.map((o) => (
              <ShopReview key={o.id} order={o} />
            ))}
          </ul>
          <Pagination basePath={base} searchParams={keep} total={list.total} limit={list.limit} offset={list.offset} />
        </>
      ) : (
        <div className="card p-2 sm:p-3">
          <DataTable
            caption="Bestellungen"
            rows={list.rows}
            rowKey={(r) => r.id}
            columns={columns}
            empty={
              query.status === "review" && query.q === ""
                ? { text: "Alles klar, hier wartet nichts auf dich." }
                : query.status !== "all" || query.q !== ""
                  ? { text: "Dazu gibt es keine Bestellungen.", action: { label: "Alle anzeigen", href: base } }
                  : { text: amazon ? "Noch keine Verkäufe. Lade oben den Bericht von Amazon hoch." : "Noch keine Bestellungen seit deinem ersten Tag. Neue kommen alle 30 Minuten von selbst." }
            }
          />
          <Pagination basePath={base} searchParams={keep} total={list.total} limit={list.limit} offset={list.offset} />
        </div>
      )}
      {fees.length > 0 ? (
        <Card title="Gebühren der Zahlungsdienste">
          <p className="text-sm text-ink-soft">So viel haben die Zahlungsdienste laut Shop einbehalten. Lade dazu ihre Monatsabrechnung hoch, dann zählt die Gebühr als Ausgabe.</p>
          <ul className="my-3 divide-y divide-rule text-sm">
            {fees.map((f) => (
              <li key={`${f.month}-${f.label}`} className="flex items-baseline justify-between gap-3 py-2">
                <span className="min-w-0 [overflow-wrap:anywhere]">
                  {shopMonth(f.month)}, {f.label} <span className="text-ink-muted">({f.orders === 1 ? "1 Bestellung" : `${f.orders} Bestellungen`})</span>
                </span>
                <span className="tabular font-medium">{formatCents(f.feeCents)}</span>
              </li>
            ))}
          </ul>
          <IfAllowed href="/eingang">
            <Link href="/eingang" className={buttonClass("secondary", "sm")}>
              Abrechnung hochladen
            </Link>
          </IfAllowed>
        </Card>
      ) : null}
      {runs.length > 0 ? (
        <details className="card p-4 sm:p-5.5">
          <summary className="min-h-8 cursor-pointer font-semibold text-ink">Protokoll der letzten Abrufe</summary>
          <ul className="mt-2 divide-y divide-rule text-sm">
            {runs.map((r) => (
              <li key={r.id} className="flex flex-col gap-x-4 gap-y-0.5 py-2 sm:flex-row">
                <span className="shrink-0 text-ink-muted sm:w-40">{shopTime(r.startedAt)}</span>
                <span className={r.errorCode ? "text-stamp" : "text-ink-soft"}>
                  {r.errorCode ? `${shopErrorText(r.errorCode)} ` : ""}
                  {r.finishedAt === null ? "Abgebrochen. Der nächste Abruf macht weiter." : r.errorCode && r.ordersNew === 0 ? "" : shopRunText({ created: r.ordersNew, done: r.done, review: r.review, failed: r.failed })}
                </span>
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </div>
  );
}
