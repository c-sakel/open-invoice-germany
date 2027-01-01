import { AllowedLink } from "@/components/auth/AllowedLink";
import { locationPath } from "@/domain/stock/scan";
import type { ProductStockView } from "@/domain/stock/views";
import { formatDateDe } from "@/lib/template/format";
import { fromMilli } from "@/lib/editor/parse";
import { unitLabel } from "@/lib/units";
import { STOCK_REASON_LABELS, type StockReason } from "@/schemas/stock";
import { BookingPanel } from "./BookingPanel";

/** Bestand eines Artikels: Zahl, Orte, grosse Knoepfe zum Buchen und die letzten Bewegungen. */
export function ProductStock({ view, locationId }: { view: ProductStockView; locationId?: string | null }) {
  const { product, places, locations, movements } = view;
  const unit = unitLabel(product.unit);
  const showPlaces = locations.length > 0 || places.some((p) => p.location !== null);
  // Gescannter Ort vor Standardort; ohne beides der einzige Ort, an dem etwas liegt.
  const start = locationId ?? product.defaultLocationId ?? (places.length === 1 ? (places[0].location?.id ?? null) : null);
  return (
    <div className="space-y-5">
      <div>
        <p className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <span className={`tabular text-4xl font-semibold ${view.totalMilli < 0 ? "text-stamp" : "text-ink"}`}>
            {fromMilli(view.totalMilli)} <span className="text-xl font-normal text-ink-muted">{unit}</span>
          </span>
          {movements.length > 0 && view.low && <span className="rounded bg-stamp-tint/12 px-2 py-0.5 text-sm font-medium text-stamp">{view.totalMilli > 0 ? "Bald leer" : "Leer"}</span>}
        </p>
        {movements.length === 0 && <p className="mt-1 text-sm text-ink-soft">Noch nichts erfasst. Zähl einmal nach und trag die Menge ein.</p>}
        {view.totalMilli < 0 && <p className="mt-1 text-sm text-ink-soft">Es wurde mehr verkauft als eingebucht. Einmal zählen bringt den Bestand in Ordnung.</p>}
        {showPlaces && places.length > 0 && (
          <ul className="mt-3 flex flex-wrap gap-2 text-sm" aria-label="Bestand je Ort">
            {places.map((p) => (
              <li key={p.location?.id ?? "ohne"} className="rounded-md bg-well px-2.5 py-1">
                {p.location ? (
                  <AllowedLink href={locationPath(p.location.id)} className="font-medium text-pen hover:underline">
                    {p.location.name}
                  </AllowedLink>
                ) : (
                  <span className="text-ink-soft">Ohne Ort</span>
                )}
                <span className="tabular ml-2">{fromMilli(p.milli)}</span>
              </li>
            ))}
          </ul>
        )}
      </div>

      <BookingPanel key={start ?? "ohne"} product={product} locations={locations} locationId={start} places={places.map((p) => ({ locationId: p.location?.id ?? null, milli: p.milli }))} initialKind={movements.length === 0 ? "COUNT" : null} />

      {movements.length > 0 && (
        <div>
          <h3 className="mb-1 text-sm font-semibold text-ink">Letzte Bewegungen</h3>
          <ul className="divide-y divide-rule text-sm">
            {movements.map((m) => (
              <li key={m.id} className="flex items-baseline justify-between gap-3 py-2">
                <div className="min-w-0">
                  <span className="font-medium text-ink">{STOCK_REASON_LABELS[m.reason as StockReason] ?? m.reason}</span>
                  <span className="ml-2 text-ink-muted">{formatDateDe(m.occurredAt)}</span>
                  <span className="block text-[0.8125rem] text-ink-muted [overflow-wrap:anywhere]">
                    {m.invoice && (
                      <AllowedLink href={`/rechnungen/${m.invoice.id}`} className="text-pen hover:underline">
                        {m.invoice.number ?? "Rechnung"}
                      </AllowedLink>
                    )}
                    {[m.locationName ?? (m.reason === "TRANSFER" ? "Ohne Ort" : null), m.note].filter(Boolean).map((t, i) => `${i > 0 || m.invoice ? " · " : ""}${t}`)}
                  </span>
                </div>
                <span className="tabular shrink-0 font-medium">
                  {m.quantityMilli > 0 ? "+" : "−"}
                  {fromMilli(Math.abs(m.quantityMilli))}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
