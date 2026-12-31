"use client";

/**
 * Ein Feld fuer Handscanner und Tastatur: Scanner tippen den Code und druecken Enter. Genau ein Treffer oeffnet sofort
 * die Seite, mehrere stehen zur Wahl, ohne Treffer sucht die Bestandsliste nach dem Text.
 */
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition, type FormEvent } from "react";
import { scanAction } from "@/app/actions/stock";
import type { ScanHit } from "@/domain/stock/scan";
import { Button } from "@/components/ui/Button";
import { inputCls } from "@/components/forms/fields";

export function ScanField({ locationId, q = "" }: { locationId?: string; q?: string }) {
  const router = useRouter();
  const ref = useRef<HTMLInputElement>(null);
  const [hits, setHits] = useState<ScanHit[]>([]);
  const [error, setError] = useState<string>();
  const [pending, startTransition] = useTransition();

  // Am Rechner gleich bereit zum Scannen; am Handy bliebe sonst die Bildschirmtastatur im Weg.
  useEffect(() => {
    if (window.matchMedia?.("(pointer: fine)").matches) ref.current?.focus({ preventScroll: true });
  }, []);

  // Von der Seite eines Lagerorts aus ist dieser Ort beim Artikel gleich vorgewaehlt.
  const target = (hit: ScanHit) => (locationId && hit.kind === "PRODUCT" ? `${hit.href}?ort=${locationId}` : hit.href);

  function submit(e: FormEvent) {
    e.preventDefault();
    const input = ref.current?.value.trim() ?? "";
    if (!input) return router.push("/lager");
    startTransition(async () => {
      const res = await scanAction(input);
      setError(res.error);
      setHits(res.hits.length > 1 ? res.hits : []);
      if (res.error) return;
      if (res.hits.length === 1) router.push(target(res.hits[0]));
      else if (res.hits.length === 0) router.push(`/lager?q=${encodeURIComponent(input)}`);
      // Markiert lassen: der naechste Scan ersetzt den alten Text.
      ref.current?.select();
    });
  }

  return (
    <div>
      <form onSubmit={submit} role="search" className="flex gap-2">
        <input
          key={q}
          ref={ref}
          type="search"
          name="q"
          defaultValue={q}
          maxLength={300}
          autoComplete="off"
          autoCapitalize="off"
          aria-label="Scannen oder suchen"
          placeholder="Code scannen oder suchen"
          className={`${inputCls} min-w-0 flex-1 sm:max-w-md`}
        />
        <Button type="submit" variant="secondary" disabled={pending}>
          {pending ? "Sucht…" : "Suchen"}
        </Button>
      </form>
      {error && <p role="alert" className="mt-2 text-sm text-stamp">{error}</p>}
      {hits.length > 0 && (
        <div className="mt-3 rounded-[var(--radius-card)] bg-sheet p-3 shadow-[var(--shadow-card)]">
          <p className="mb-2 text-sm text-ink-soft">Der Code passt mehrfach. Was meinst du?</p>
          <ul className="space-y-1">
            {hits.map((h) => (
              <li key={h.href}>
                <Link href={target(h)} className="flex min-h-11 items-center gap-2 rounded-md px-2 hover:bg-well">
                  <span className="font-medium text-pen">{h.title}</span>
                  <span className="text-sm text-ink-muted">{h.subtitle}</span>
                </Link>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
