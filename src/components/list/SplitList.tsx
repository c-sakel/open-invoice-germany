"use client";

/**
 * Liste mit Vorschau rechts (ab 1280 px). Die gewaehlte Zeile steht als `?sel=<id>` in der Adresse, ohne Angabe gilt die erste.
 * Zeilenklick waehlt, Pfeil hoch/runter wechselt, "Schliessen" merkt sich "ohne Vorschau" (Cookie). Schmaler oder ohne Vorschau
 * oeffnet der Zeilenklick die Detailseite. Die Tabelle kommt fertig vom Server (`DataTable split`); jede Liste liefert ueber eine
 * eigene Client-Komponente nur `preview`.
 */
import { createContext, useContext, useEffect, useRef, useState, useSyncExternalStore, type MouseEvent, type ReactNode } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { Button } from "@/components/ui/Button";
import { PREVIEW_COOKIE } from "@/lib/view-prefs";

export const SELECT_PARAM = "sel";
const WIDE = "(min-width: 1280px)";
/** Klicks hierauf gehoeren dem Element selbst, nicht der Zeile. */
const INTERACTIVE = "a, button, input, select, textarea, label, summary, details, dialog, [role=dialog], [role=menu], [role=listbox]";
const TYPING = "input:not([type=checkbox]), select, textarea, [contenteditable=true], dialog, details[open], [role=dialog], [role=menu], [role=listbox], [data-split-preview]";

interface Ctx {
  selectedId: string | null;
  /** Breit genug fuer die Vorschau; `null`, bis der Browser das weiss. */
  wide: boolean | null;
  rowClick: (id: string, e: MouseEvent<HTMLElement>) => void;
  close: () => void;
}

const SplitContext = createContext<Ctx | null>(null);

/** `null` ausserhalb von `SplitList`. */
export function useSplitList(): Ctx | null {
  return useContext(SplitContext);
}

function subscribeWide(onChange: () => void): () => void {
  const query = window.matchMedia?.(WIDE);
  query?.addEventListener("change", onChange);
  return () => query?.removeEventListener("change", onChange);
}

function useWide(): boolean | null {
  return useSyncExternalStore<boolean | null>(
    subscribeWide,
    () => window.matchMedia?.(WIDE).matches ?? false,
    () => null,
  );
}

/** Id nach einem Schritt hoch oder runter; am Rand bleibt die Auswahl stehen. */
export function stepId(ids: readonly string[], current: string | null, by: 1 | -1): string | null {
  if (ids.length === 0) return null;
  const at = current === null ? -1 : ids.indexOf(current);
  if (at < 0) return ids[0]!;
  return ids[Math.min(ids.length - 1, Math.max(0, at + by))]!;
}

export interface SplitItem {
  id: string;
  /** Detailseite der Zeile. */
  href: string;
}

export function SplitList({
  items,
  label,
  initialOpen = true,
  preview,
  children,
}: {
  items: readonly SplitItem[];
  /** Name der Vorschau fuer Screenreader. */
  label: string;
  /** Aus dem Cookie `PREVIEW_COOKIE` (`previewOpen`). */
  initialOpen?: boolean;
  preview: (id: string) => ReactNode;
  children: ReactNode;
}) {
  const router = useRouter();
  const params = useSearchParams();
  const wide = useWide();
  const [open, setOpen] = useState(initialOpen);
  const root = useRef<HTMLDivElement>(null);
  const ids = items.map((i) => i.id);
  const wanted = params?.get(SELECT_PARAM) ?? null;
  const selectedId = !open || ids.length === 0 ? null : wanted !== null && ids.includes(wanted) ? wanted : ids[0]!;

  // Ersetzt den Eintrag im Verlauf: "Zurueck" fuehrt aus der Liste heraus und nicht durch jede angesehene Zeile.
  function select(id: string | null) {
    const url = new URL(window.location.href);
    if (id === null) url.searchParams.delete(SELECT_PARAM);
    else url.searchParams.set(SELECT_PARAM, id);
    window.history.replaceState(null, "", url);
  }

  function toggle(next: boolean) {
    document.cookie = `${PREVIEW_COOKIE}=${next ? "1" : "0"}; path=/; max-age=31536000; samesite=lax`;
    setOpen(next);
    if (!next) select(null);
  }

  function rowClick(id: string, e: MouseEvent<HTMLElement>) {
    const target = e.target as Element;
    if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    // Dialoge und Menues einer Zeile koennen ausserhalb der Zeile haengen (Portal).
    if (!e.currentTarget.contains(target) || target.closest(INTERACTIVE)) return;
    if (window.getSelection()?.toString()) return;
    if (wide && open) return select(id);
    const item = items.find((i) => i.id === id);
    if (item) router.push(item.href);
  }

  const active = wide === true && selectedId !== null;
  useEffect(() => {
    if (!active) return;
    function onKey(e: KeyboardEvent) {
      if ((e.key !== "ArrowDown" && e.key !== "ArrowUp") || e.defaultPrevented || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      if ((e.target instanceof Element && e.target.closest(TYPING)) || document.querySelector("dialog[open]")) return;
      const next = stepId(ids, selectedId, e.key === "ArrowDown" ? 1 : -1);
      if (next === null) return;
      e.preventDefault();
      if (next === selectedId) return;
      select(next);
      const row = root.current?.querySelector<HTMLElement>(`tr[data-row-id="${CSS.escape(next)}"]`);
      row?.scrollIntoView({ block: "nearest" });
      // Steht der Fokus auf einem Link der Liste, wandert er mit; sonst oeffnet Enter die falsche Zeile.
      if (document.activeElement?.closest("tr[data-row-id]")) row?.querySelector<HTMLElement>("a")?.focus({ preventScroll: true });
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const split = selectedId !== null;
  return (
    <SplitContext.Provider value={{ selectedId, wide, rowClick, close: () => toggle(false) }}>
      <div ref={root} className={split ? "xl:grid xl:grid-cols-[minmax(0,1fr)_380px] xl:items-start xl:gap-4" : undefined}>
        {!open && ids.length > 0 ? (
          <div className="mb-2 hidden justify-end xl:flex">
            <Button variant="quiet" size="sm" onClick={() => toggle(true)}>
              Vorschau anzeigen
            </Button>
          </div>
        ) : null}
        <div className="@container min-w-0">{children}</div>
        {split && wide !== false ? (
          <aside
            aria-label={label}
            data-split-preview=""
            className="sticky top-4 hidden max-h-[calc(100dvh-2rem)] overflow-y-auto rounded-[var(--radius-card)] border border-rule bg-sheet p-4 xl:block"
          >
            {/* Je Zeile neu: offene Eingaben gehoeren nie zur naechsten Zeile. */}
            <div key={selectedId}>{preview(selectedId)}</div>
          </aside>
        ) : null}
      </div>
    </SplitContext.Provider>
  );
}

/** Tabellenzeile oder Karte einer Liste; in einer `SplitList` waehlbar, sonst unveraendert. */
export function SplitRow({ id, as: Tag, className, children }: { id: string; as: "tr" | "li"; className: string; children: ReactNode }) {
  const ctx = useSplitList();
  const selected = ctx?.selectedId === id;
  return (
    <Tag
      data-row-id={id}
      aria-current={selected && ctx?.wide ? "true" : undefined}
      onClick={ctx ? (e: MouseEvent<HTMLElement>) => ctx.rowClick(id, e) : undefined}
      className={`${className}${ctx ? " cursor-pointer" : ""}${selected ? " xl:bg-pen-wash xl:hover:bg-pen-wash" : ""}`}
    >
      {children}
    </Tag>
  );
}

/** Kopf der Vorschau: Titel, darunter eine Zeile, rechts der Knopf zum Schliessen. */
export function PreviewHead({ title, children }: { title: ReactNode; children?: ReactNode }) {
  const ctx = useSplitList();
  return (
    <div className="flex items-start justify-between gap-3">
      <div className="min-w-0">
        <h2 className="text-base font-semibold text-ink [overflow-wrap:anywhere]">{title}</h2>
        {children ? <div className="text-sm text-ink-soft [overflow-wrap:anywhere]">{children}</div> : null}
      </div>
      {ctx ? (
        <Button variant="quiet" size="sm" className="-mr-1 -mt-1 shrink-0" aria-label="Vorschau schließen" title="Vorschau schließen" onClick={ctx.close}>
          ✕
        </Button>
      ) : null}
    </div>
  );
}

/** Angaben der Vorschau: Bezeichnung links, Wert rechts. */
export function PreviewFacts({ rows }: { rows: { label: string; value: ReactNode }[] }) {
  return (
    <dl className="mt-3 divide-y divide-rule border-y border-rule text-sm">
      {rows.map((r) => (
        <div key={r.label} className="flex items-baseline justify-between gap-3 py-1.5">
          <dt className="shrink-0 text-ink-muted">{r.label}</dt>
          <dd className="min-w-0 text-right text-ink [overflow-wrap:anywhere]">{r.value}</dd>
        </div>
      ))}
    </dl>
  );
}
