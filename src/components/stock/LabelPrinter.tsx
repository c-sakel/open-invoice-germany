"use client";

/**
 * Etiketten drucken: was, was darauf steht, welches Papier, Vorschau, PDF. Papier, Inhalt und Feinjustierung merkt sich
 * der Browser (jeder Drucker zieht anders ein), der Server speichert nichts.
 */
import { useEffect, useMemo, useState } from "react";
import { z } from "zod";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { SearchSelect, type SearchSelectOption } from "@/components/ui/SearchSelect";
import { ErrorBanner, inputCls } from "@/components/forms/fields";
import { issuesText } from "@/lib/forms/issue-text";
import { parseDecimalInput } from "@/lib/money";
import type { LabelPage } from "@/lib/label/label-pdf";
import { CUSTOM_TEMPLATE_KEY, LABEL_TEMPLATES } from "@/lib/label/templates";
import { labelRequestSchema, requestTemplate, type LabelRequestInput } from "@/schemas/labels";
import { productLookupRowsSchema } from "@/schemas/lookup";
import { LabelSheetPreview } from "./LabelSheetPreview";

export interface LabelItem {
  kind: "PRODUCT" | "LOCATION";
  id: string;
  title: string;
  subtitle: string;
}

const STORE_KEY = "oig.labels";
const SHOW: { key: keyof LabelRequestInput["show"]; label: string; products?: true }[] = [
  { key: "name", label: "Name" },
  { key: "number", label: "Nummer" },
  { key: "price", label: "Preis", products: true },
  { key: "place", label: "Lagerort", products: true },
  { key: "qr", label: "QR-Code" },
  { key: "barcode", label: "Strichcode" },
];
const CUSTOM: { key: string; label: string; start: string }[] = [
  { key: "pageW", label: "Blatt breit", start: "210" },
  { key: "pageH", label: "Blatt hoch", start: "297" },
  { key: "w", label: "Etikett breit", start: "70" },
  { key: "h", label: "Etikett hoch", start: "37" },
  { key: "cols", label: "Nebeneinander", start: "3" },
  { key: "rows", label: "Untereinander", start: "8" },
  { key: "left", label: "Rand links", start: "0" },
  { key: "top", label: "Rand oben", start: "0" },
  { key: "gapX", label: "Lücke seitlich", start: "0" },
  { key: "gapY", label: "Lücke darunter", start: "0" },
];

const settingsSchema = z.object({
  template: z.string(),
  show: z.object({ name: z.boolean(), number: z.boolean(), price: z.boolean(), qr: z.boolean(), barcode: z.boolean(), place: z.boolean() }),
  custom: z.record(z.string(), z.string()),
  offsetX: z.string(),
  offsetY: z.string(),
  frames: z.boolean(),
});
type Settings = z.infer<typeof settingsSchema>;
const DEFAULTS: Settings = {
  template: "L7160",
  show: { name: true, number: true, price: false, qr: true, barcode: true, place: false },
  custom: Object.fromEntries(CUSTOM.map((c) => [c.key, c.start])),
  offsetX: "0",
  offsetY: "0",
  frames: false,
};

function readSettings(): Settings | null {
  try {
    const parsed = settingsSchema.safeParse(JSON.parse(localStorage.getItem(STORE_KEY) ?? "null"));
    return parsed.success ? parsed.data : null;
  } catch {
    // Kein Speicher (privates Fenster): Standard nehmen.
    return null;
  }
}

/** "2,5" oder "-1" in mm; Unlesbares wird NaN und faellt im Schema mit Meldung auf. */
const mmValue = (v: string): number => {
  const tenth = parseDecimalInput(v.trim() === "" ? "0" : v, 2);
  return tenth === null ? NaN : tenth / 100;
};

async function searchProducts(q: string, signal: AbortSignal): Promise<SearchSelectOption[]> {
  const res = await fetch(`/api/lookup/products?q=${encodeURIComponent(q)}`, { signal, headers: { accept: "application/json" } });
  if (!res.ok) throw new Error(`Anfrage fehlgeschlagen (${res.status})`);
  return productLookupRowsSchema.parse(await res.json()).map((p) => ({ id: p.id, label: p.name, subtitle: p.articleNumber ?? "" }));
}

interface Preview {
  page: LabelPage;
  pages: number;
  notices: string[];
}

export function LabelPrinter({ initial, locations, tracked }: { initial: LabelItem[]; locations: LabelItem[]; tracked: LabelItem[] }) {
  const [items, setItems] = useState<(LabelItem & { count: string })[]>(() => initial.map((i) => ({ ...i, count: "1" })));
  const [settings, setSettings] = useState(DEFAULTS);
  const [start, setStart] = useState(0);
  const [pageNo, setPageNo] = useState(1);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [error, setError] = useState<string>();

  useEffect(() => {
    const t = setTimeout(() => {
      const saved = readSettings();
      if (saved) setSettings(saved);
    }, 0);
    return () => clearTimeout(t);
  }, []);

  function change(patch: Partial<Settings>) {
    const next = { ...settings, ...patch };
    if (patch.template || patch.custom) setStart(0);
    setSettings(next);
    setPageNo(1);
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify(next));
    } catch {
      // Ohne Speicher gelten die Einstellungen nur fuer diesen Besuch.
    }
  }
  function add(more: readonly LabelItem[]) {
    setItems((now) => [...now, ...more.filter((m) => !now.some((n) => n.id === m.id)).map((m) => ({ ...m, count: "1" }))]);
  }

  const raw = useMemo((): LabelRequestInput => {
    const custom = Object.fromEntries(CUSTOM.map((c) => [c.key, mmValue(settings.custom[c.key] ?? c.start)]));
    return {
      items: items.map((i) => ({ kind: i.kind, id: i.id, count: /^\d{1,4}$/.test(i.count.trim()) ? Number(i.count) : NaN })),
      show: settings.show,
      template: settings.template as LabelRequestInput["template"],
      ...(settings.template === CUSTOM_TEMPLATE_KEY ? { custom: custom as LabelRequestInput["custom"] } : {}),
      start,
      offsetX: mmValue(settings.offsetX),
      offsetY: mmValue(settings.offsetY),
      frames: settings.frames,
    };
  }, [items, settings, start]);
  const parsed = useMemo(() => labelRequestSchema.safeParse(raw), [raw]);
  const order = parsed.success ? JSON.stringify(parsed.data) : null;
  const template = parsed.success ? requestTemplate(parsed.data) : null;
  // Leere Auswahl ist kein Fehler, sondern der Anfang.
  const problem = parsed.success || items.length === 0 ? undefined : issuesText(parsed.error.issues);

  useEffect(() => {
    if (!order) return;
    const abort = new AbortController();
    const t = setTimeout(async () => {
      try {
        const res = await fetch(`/api/lager/etiketten?seite=${pageNo}`, { method: "POST", headers: { "content-type": "application/json" }, body: order, signal: abort.signal });
        const body = await res.json();
        if (!res.ok) throw new Error(body.error ?? "Die Vorschau konnte nicht geladen werden.");
        setPreview(body);
        setError(undefined);
      } catch (e) {
        if (!abort.signal.aborted) setError(e instanceof TypeError ? "Keine Verbindung. Die Vorschau ist nicht aktuell." : (e as Error).message);
      }
    }, 250);
    return () => {
      clearTimeout(t);
      abort.abort();
    };
  }, [order, pageNo]);

  const testOrder = useMemo(() => {
    const r = labelRequestSchema.safeParse({ ...raw, items: [], test: true });
    return r.success ? JSON.stringify(r.data) : null;
  }, [raw]);

  const total = parsed.success ? parsed.data.items.reduce((s, i) => s + i.count, 0) : 0;
  const hasProducts = items.some((i) => i.kind === "PRODUCT");
  const pages = preview?.pages ?? 1;
  const input = `${inputCls} w-full`;

  return (
    <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,24rem)] xl:grid-cols-[minmax(0,1fr)_minmax(0,30rem)]">
      <div className="space-y-4">
        <Card title="1. Was drucken?">
          <div className="space-y-3">
            <SearchSelect label="Artikel hinzufügen" placeholder="Name oder Nummer" value={null} search={searchProducts} onChange={(id, o) => {
                if (id && o) add([{ kind: "PRODUCT", id, title: o.label, subtitle: o.subtitle ?? "" }]);
              }} />
            {(tracked.length > 0 || locations.length > 0) && (
              <div className="flex flex-wrap gap-2">
                {tracked.length > 0 && <Button variant="secondary" size="sm" className="min-h-10" onClick={() => add(tracked)}>Alle Artikel im Lager ({tracked.length})</Button>}
                {locations.length > 0 && <Button variant="secondary" size="sm" className="min-h-10" onClick={() => add(locations)}>Alle Lagerorte ({locations.length})</Button>}
              </div>
            )}
            {items.length > 0 && (
              <>
                <ul className="max-h-80 divide-y divide-rule overflow-y-auto">
                  {items.map((item) => (
                    <li key={item.id} className="flex items-center gap-2 py-2">
                      <span className="min-w-0 flex-1 text-sm [overflow-wrap:anywhere]">
                        <span className="font-medium text-ink">{item.title}</span>
                        <span className="block text-[0.8125rem] text-ink-muted">{item.subtitle}</span>
                      </span>
                      <input
                        className={`${inputCls} w-16 text-center`}
                        inputMode="numeric"
                        aria-label={`Anzahl Etiketten für ${item.title}`}
                        value={item.count}
                        onChange={(e) => setItems(items.map((i) => (i.id === item.id ? { ...i, count: e.target.value } : i)))}
                      />
                      <Button variant="quiet" size="sm" className="min-h-10" aria-label={`${item.title} entfernen`} onClick={() => setItems(items.filter((i) => i.id !== item.id))}>
                        ✕
                      </Button>
                    </li>
                  ))}
                </ul>
                {items.length > 1 && <Button variant="quiet" size="sm" onClick={() => setItems([])}>Liste leeren</Button>}
              </>
            )}
          </div>
        </Card>

        <Card title="2. Was steht drauf?">
          <div className="flex flex-wrap gap-2">
            {SHOW.filter((s) => !s.products || hasProducts || items.length === 0).map((s) => (
              <label key={s.key} className={`inline-flex min-h-10 cursor-pointer items-center gap-2 rounded-full px-3 text-sm ring-1 ring-inset ${settings.show[s.key] ? "bg-pen-wash text-pen ring-pen" : "text-ink-soft ring-rule-strong"}`}>
                <input type="checkbox" className="h-4 w-4" checked={settings.show[s.key]} onChange={(e) => change({ show: { ...settings.show, [s.key]: e.target.checked } })} />
                {s.label}
              </label>
            ))}
          </div>
          {settings.show.price && hasProducts && <p className="mt-2 text-[0.8125rem] text-ink-muted">Gedruckt wird der Endpreis, den deine Kunden zahlen.</p>}
        </Card>

        <Card title="3. Welches Papier?">
          <div className="space-y-4">
            <label className="flex flex-col gap-1 text-sm">
              <span className="font-medium text-ink-soft">Etikettenbogen oder Rolle</span>
              <select className={input} value={settings.template} onChange={(e) => change({ template: e.target.value })}>
                <optgroup label="Bogen A4">
                  {LABEL_TEMPLATES.filter((t) => !t.roll).map((t) => <option key={t.key} value={t.key}>{`${t.key} · ${t.name.split(" · ").slice(1).join(" · ")}`}</option>)}
                </optgroup>
                <optgroup label="Rolle (Etikettendrucker)">
                  {LABEL_TEMPLATES.filter((t) => t.roll).map((t) => <option key={t.key} value={t.key}>{t.name}</option>)}
                </optgroup>
                <option value={CUSTOM_TEMPLATE_KEY}>Eigene Maße…</option>
              </select>
              {template && !template.roll && settings.template !== CUSTOM_TEMPLATE_KEY && <span className="text-xs text-ink-muted">Passend für Avery Zweckform {template.key} und Bogen mit gleichen Maßen.</span>}
            </label>

            {settings.template === CUSTOM_TEMPLATE_KEY && (
              <div>
                <p className="mb-2 text-[0.8125rem] text-ink-muted">Alle Maße in Millimetern. Für eine Rolle: Blatt so groß wie das Etikett, je 1 Etikett.</p>
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                  {CUSTOM.map((c) => (
                    <label key={c.key} className="flex flex-col gap-1 text-[0.8125rem]">
                      <span className="text-ink-soft">{c.label}</span>
                      <input className={input} inputMode="decimal" value={settings.custom[c.key] ?? c.start} onChange={(e) => change({ custom: { ...settings.custom, [c.key]: e.target.value } })} />
                    </label>
                  ))}
                </div>
              </div>
            )}

            <details>
              <summary className="cursor-pointer text-sm font-medium text-ink-soft">Druck sitzt schief? Verschieben und testen</summary>
              <div className="mt-3 space-y-3">
                <div className="grid grid-cols-2 gap-3">
                  <label className="flex flex-col gap-1 text-sm">
                    <span className="text-ink-soft">Nach rechts (mm)</span>
                    <input className={input} inputMode="text" value={settings.offsetX} onChange={(e) => change({ offsetX: e.target.value })} />
                  </label>
                  <label className="flex flex-col gap-1 text-sm">
                    <span className="text-ink-soft">Nach unten (mm)</span>
                    <input className={input} inputMode="text" value={settings.offsetY} onChange={(e) => change({ offsetY: e.target.value })} />
                  </label>
                </div>
                <p className="text-[0.8125rem] text-ink-muted">Mit Minus geht es nach links oder oben, zum Beispiel -1,5. Dieser Browser merkt sich die Werte.</p>
                <label className="flex items-center gap-2 text-sm text-ink-soft">
                  <input type="checkbox" className="h-4 w-4" checked={settings.frames} onChange={(e) => change({ frames: e.target.checked })} />
                  Rahmen um jedes Etikett mitdrucken
                </label>
                <form method="post" action="/api/lager/etiketten" target="_blank">
                  <input type="hidden" name="auftrag" value={testOrder ?? ""} />
                  <Button type="submit" variant="secondary" size="sm" className="min-h-10" disabled={!testOrder}>Testblatt öffnen</Button>
                </form>
                <p className="text-[0.8125rem] text-ink-muted">Testblatt auf normales Papier drucken, hinter den Etikettenbogen halten und gegen das Licht prüfen.</p>
              </div>
            </details>
          </div>
        </Card>
      </div>

      <div className="space-y-3 lg:sticky lg:top-4">
        <Card title="Vorschau">
          {items.length === 0 ? (
            <p className="text-sm text-ink-soft">Wähle oben Artikel oder Lagerorte aus.</p>
          ) : (
            <div className="space-y-3">
              <ErrorBanner message={problem ?? error} />
              {!problem && preview?.notices.map((n) => <p key={n} className="rounded-md bg-well p-3 text-sm text-ink-soft">{n}</p>)}
              {preview && template && !problem && (
                <>
                  <LabelSheetPreview page={preview.page} template={template} start={start} onStart={pageNo === 1 ? setStart : undefined} />
                  {!template.roll && pageNo === 1 && template.cols * template.rows > 1 && (
                    <div className="flex flex-wrap items-center gap-2 text-[0.8125rem] text-ink-muted">
                      <span className="min-w-0 flex-1">Bogen schon angefangen? Tippe auf das erste freie Etikett.</span>
                      <label className="flex items-center gap-2">
                        ab Nr.
                        <input
                          className={`${inputCls} w-16 text-center`}
                          type="number"
                          min={1}
                          max={template.cols * template.rows}
                          value={start + 1}
                          onChange={(e) => setStart(Math.min(template.cols * template.rows, Math.max(1, Math.trunc(Number(e.target.value)) || 1)) - 1)}
                        />
                      </label>
                    </div>
                  )}
                  {pages > 1 && (
                    <div className="flex items-center justify-between text-sm">
                      <Button variant="quiet" size="sm" className="min-h-10" disabled={pageNo <= 1} onClick={() => setPageNo(pageNo - 1)}>← Zurück</Button>
                      <span className="text-ink-muted">Seite {Math.min(pageNo, pages)} von {pages}</span>
                      <Button variant="quiet" size="sm" className="min-h-10" disabled={pageNo >= pages} onClick={() => setPageNo(pageNo + 1)}>Weiter →</Button>
                    </div>
                  )}
                </>
              )}
              <form method="post" action="/api/lager/etiketten" target="_blank">
                <input type="hidden" name="auftrag" value={order ?? ""} />
                <Button type="submit" variant="primary" disabled={!order || error !== undefined} className="min-h-12 w-full text-base">
                  {total > 0 ? `${total} ${total === 1 ? "Etikett" : "Etiketten"} als PDF öffnen` : "PDF öffnen"}
                </Button>
              </form>
              <p className="text-[0.8125rem] text-ink-muted">Im Druckdialog „100 %“ oder „Tatsächliche Größe“ wählen, nicht „An Seite anpassen“.</p>
            </div>
          )}
        </Card>
      </div>
    </div>
  );
}
