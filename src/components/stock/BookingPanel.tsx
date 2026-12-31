"use client";

/**
 * Grosse Knoepfe Zugang, Abgang, Zaehlen und Umlagern, darunter genau die Felder des gewaehlten Schritts. Auf der Seite
 * eines Artikels steht der Artikel fest, auf der Seite eines Lagerorts der Ort (dann waehlt man den Artikel).
 */
import { deniedText } from "@/lib/auth/messages";
import { useRouter } from "next/navigation";
import { useState, useTransition, type FormEvent } from "react";
import { bookStockAction, type BookingForm } from "@/app/actions/stock";
import type { LocationOption } from "@/domain/stock/views";
import { Button } from "@/components/ui/Button";
import { SearchSelect, type SearchSelectOption } from "@/components/ui/SearchSelect";
import { inputCls } from "@/components/forms/fields";
import { fromMilli } from "@/lib/editor/parse";
import { unitLabel } from "@/lib/units";
import { newUuid } from "@/lib/uuid";
import { productLookupRowsSchema } from "@/schemas/lookup";

type Kind = BookingForm["type"];

const KINDS: { kind: Kind; label: string; quantity: string; submit: string }[] = [
  { kind: "RECEIPT", label: "Zugang", quantity: "Wie viel kommt dazu?", submit: "Zugang buchen" },
  { kind: "ISSUE", label: "Abgang", quantity: "Wie viel geht weg?", submit: "Abgang buchen" },
  { kind: "COUNT", label: "Zählen", quantity: "Wie viel liegt wirklich da?", submit: "Bestand übernehmen" },
  { kind: "TRANSFER", label: "Umlagern", quantity: "Wie viel zieht um?", submit: "Umlagern" },
];

/** Auswahlwert fuer "Ohne Ort". */
const NOWHERE = "";

async function searchTracked(q: string, signal: AbortSignal): Promise<SearchSelectOption[]> {
  const res = await fetch(`/api/lookup/products?bestand=1&q=${encodeURIComponent(q)}`, { signal, headers: { accept: "application/json" } });
  if (!res.ok) throw new Error(`Anfrage fehlgeschlagen (${res.status})`);
  return productLookupRowsSchema.parse(await res.json()).map((p) => ({ id: p.id, label: p.name, subtitle: [p.articleNumber, `Bestand ${fromMilli(p.stockMilli ?? 0)} ${unitLabel(p.unit)}`].filter(Boolean).join(" · ") }));
}

function LocationSelect({ label, value, onChange, locations }: { label: string; value: string; onChange: (id: string) => void; locations: readonly LocationOption[] }) {
  return (
    <label className="flex flex-col gap-1 text-sm">
      <span className="font-medium text-ink-soft">{label}</span>
      <select className={`${inputCls} bg-sheet`} value={value} onChange={(e) => onChange(e.target.value)}>
        <option value={NOWHERE}>Ohne Ort</option>
        {locations.map((l) => (
          <option key={l.id} value={l.id}>
            {l.code} · {l.name}
          </option>
        ))}
      </select>
    </label>
  );
}

export function BookingPanel({
  product,
  locations,
  locationId = null,
  places = [],
  initialKind = null,
}: {
  /** Fester Artikel; ohne ihn waehlt man ihn im Formular. */
  product?: { id: string; unit: string };
  /** Aktive Lagerorte; ohne Orte entfaellt alles rund um Orte. */
  locations: readonly LocationOption[];
  /** Vorgewaehlter Ort. */
  locationId?: string | null;
  /** Wo der Artikel gerade liegt (null = ohne Ort). */
  places?: readonly { locationId: string | null; milli: number }[];
  initialKind?: Kind | null;
}) {
  const router = useRouter();
  const [kind, setKind] = useState<Kind | null>(initialKind);
  const [productId, setProductId] = useState<string | null>(product?.id ?? null);
  const [quantity, setQuantity] = useState("");
  const [place, setPlace] = useState(locationId ?? NOWHERE);
  const [toPlace, setToPlace] = useState(NOWHERE);
  const [note, setNote] = useState("");
  // Schutz vor doppeltem Buchen: derselbe Schluessel bis zum Erfolg, danach ein neuer.
  const [requestKey, setRequestKey] = useState("");
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  const [pending, startTransition] = useTransition();

  const kinds = locations.length > 0 ? KINDS : KINDS.filter((k) => k.kind !== "TRANSFER");
  const current = KINDS.find((k) => k.kind === kind);

  function choose(next: Kind) {
    setKind(next);
    setResult(null);
    setQuantity("");
    // Umlagern an einen Ort, an dem noch nichts liegt: von dort holen, wo am meisten ist, und hierher bringen.
    if (next === "TRANSFER" && !places.some((p) => (p.locationId ?? NOWHERE) === place && p.milli > 0)) {
      const [most] = places.filter((p) => p.milli > 0).sort((a, b) => b.milli - a.milli);
      if (most) {
        setToPlace(place);
        setPlace(most.locationId ?? NOWHERE);
      }
    }
    if (!requestKey) setRequestKey(newUuid());
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    if (!kind || pending) return;
    if (!productId) return setResult({ ok: false, text: "Bitte zuerst den Artikel wählen." });
    const key = requestKey || newUuid();
    setRequestKey(key);
    startTransition(async () => {
      let res;
      try {
        res = await bookStockAction({ productId, type: kind, quantity, locationId: place || null, toLocationId: toPlace || null, note, requestKey: key });
      } catch (e) {
        // Unklar, ob es ankam: Schluessel behalten, ein zweites Absenden bucht dann nicht doppelt.
        return setResult({ ok: false, text: deniedText(e) ?? "Keine Verbindung. Bitte noch einmal auf den Knopf tippen, es wird nichts doppelt gebucht." });
      }
      if (!res.ok) {
        setRequestKey("");
        return setResult({ ok: false, text: res.error ?? "Buchen fehlgeschlagen." });
      }
      setResult({ ok: true, text: res.message ?? "Gebucht." });
      setKind(null);
      setQuantity("");
      setNote("");
      setRequestKey("");
      if (!product) setProductId(null);
      router.refresh();
    });
  }

  return (
    <div className="space-y-4">
      <div className={`grid grid-cols-2 gap-2 ${kinds.length === 4 ? "sm:grid-cols-4" : "sm:grid-cols-3"}`} role="group" aria-label="Was möchtest du buchen?">
        {kinds.map((k) => (
          <button
            key={k.kind}
            type="button"
            aria-pressed={kind === k.kind}
            onClick={() => choose(k.kind)}
            className={`min-h-14 rounded-[var(--radius-control)] text-base font-semibold ring-1 ring-inset ${kinds.length === 3 && k.kind === "COUNT" ? "col-span-2 sm:col-span-1" : ""} ${
              kind === k.kind ? "bg-pen-wash text-pen ring-pen" : "bg-sheet text-ink ring-rule-strong hover:bg-well"
            }`}
          >
            {k.label}
          </button>
        ))}
      </div>

      {result && (
        <p role={result.ok ? "status" : "alert"} className={`rounded-md p-3 text-sm ${result.ok ? "bg-pen-wash text-ink" : "border border-stamp/30 bg-stamp/10 text-stamp"}`}>
          {result.text}
        </p>
      )}

      {current && (
        <form key={current.kind} onSubmit={submit} className="space-y-3 rounded-[var(--radius-card)] bg-well p-4">
          {!product && <SearchSelect label="Artikel" placeholder="Name oder Nummer" value={productId} onChange={(id) => setProductId(id)} search={searchTracked} />}
          <label className="flex flex-col gap-1 text-sm">
            <span className="font-medium text-ink-soft">
              {current.quantity}
              {product && ` (${unitLabel(product.unit)})`}
            </span>
            <input
              className={`${inputCls} bg-sheet text-2xl font-semibold`}
              inputMode="decimal"
              autoComplete="off"
              autoFocus={product !== undefined}
              value={quantity}
              onChange={(e) => setQuantity(e.target.value)}
              placeholder="0"
            />
          </label>
          {locations.length > 0 && (
            <div className="grid gap-3 sm:grid-cols-2">
              <LocationSelect label={kind === "TRANSFER" ? "Von" : "Ort"} value={place} onChange={setPlace} locations={locations} />
              {kind === "TRANSFER" && <LocationSelect label="Nach" value={toPlace} onChange={setToPlace} locations={locations} />}
            </div>
          )}
          <label className="flex flex-col gap-1 text-sm">
            <span className="font-medium text-ink-soft">Notiz (freiwillig)</span>
            <input className={`${inputCls} bg-sheet`} maxLength={200} value={note} onChange={(e) => setNote(e.target.value)} />
          </label>
          <Button type="submit" variant="primary" disabled={pending} className="min-h-12 w-full text-base sm:w-auto sm:px-8">
            {pending ? "Bucht…" : current.submit}
          </Button>
        </form>
      )}
    </div>
  );
}
