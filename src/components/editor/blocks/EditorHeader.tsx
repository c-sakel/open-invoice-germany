"use client";

/**
 * Sticky Kopfleiste des Beleg-Editors (Phase 11c, Task 4): Zurueck-Link + Titel +
 * Status-Badges links, „Vorschau" + Primaerknopf rechts.
 *
 * Zurueck-Link: bei ungespeicherten Aenderungen (`dirty`) KEIN direkter `<Link>` (der
 * wuerde sofort navigieren) und bewusst KEIN `window.confirm` (Facts/Brief: fuer den
 * Zurueck-Link ein eigener kleiner Bestaetigungs-`<dialog>`, nur das Browser-native
 * Verlassen ueber `beforeunload` — siehe `DocumentEditor` — nutzt den Browser-Standard-
 * Dialog). Ohne offene Aenderungen navigiert der Link direkt.
 *
 * Rechts genau EIN Speichern-Knopf (Primaerknopf, Beschriftung je Modus/Anlage-vs-
 * Bearbeiten-Fall von `DocumentEditor` berechnet) statt zweier Knoepfe mit identischer
 * `save()`-Wirkung — der Brief listet „Vorschau", „Speichern" (sekundaer) und einen
 * Primaerknopf nebeneinander auf; zwei Knoepfe mit exakt derselben Wirkung waeren
 * redundant und verwirrend, siehe Bericht (Task-4-Report, offener Punkt).
 *
 * `-mx-4 px-4` (ab `sm` 6) laesst die Leiste ueber die volle Breite des umschliessenden Containers
 * "ausbluten" — abgestimmt auf `AppShell`s `<main className="... px-4 sm:px-6">` (Task 6
 * bindet den Editor dort ein); bei einem abweichenden Seiten-Container muesste Task 6
 * diesen Wert anpassen.
 *
 * I5 (Abschluss-Review): der bisherige Guard schuetzte nur den eigenen Zurueck-Link —
 * ein Klick auf einen Sidebar-/Topbar-Link (die App-Shell liegt dauerhaft NEBEN dem
 * Editor) verwarf einen ungespeicherten Entwurf kommentarlos. Solange `dirty`, faengt
 * ein `document`-Listener in der CAPTURING-Phase jeden Klick auf ein `<a href>` ab, bevor
 * Next.js' `Link`-eigener Klick-Handler (der die Navigation ausloest) ihn sieht — dessen
 * Implementierung bricht bereits bei `e.defaultPrevented` ab (`next/dist/client/link.js`),
 * ein `preventDefault()` hier reicht also aus, kein `stopPropagation()` noetig. Ausnahmen:
 * modifizierte Klicks (Strg/Cmd/Shift/Alt, Mittelklick — neuer Tab/Fenster, soll normal
 * funktionieren), Ziele in einem `target != _self`/`download`-Link, fremde Origins (externe
 * Links) und Klicks INNERHALB eines `<dialog>` — das deckt sowohl den eigenen
 * Bestaetigungs-Dialog unten (dessen "Verlassen"-Link darf nicht sich selbst abfangen) als
 * auch `NewCustomerDialog`/`NewProductDialog` ab (beide natives `<dialog>`, siehe dort).
 * Abgefangene Klicks oeffnen denselben Dialog wie der Zurueck-Link, mit `pendingHref` statt
 * `backHref` als Ziel — bestaetigt der Nutzer, navigiert der "Verlassen"-Link dorthin (kein
 * `router.push` noetig, der Klick auf den `Link` reicht).
 */
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { ConfirmDialog, type ConfirmDialogHandle } from "@/components/ui/ConfirmDialog";
import { useSaveShortcut } from "@/components/editor/use-save-shortcut";

function isModifiedClick(e: MouseEvent): boolean {
  return e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey;
}

export function EditorHeader({
  backHref,
  title,
  dirty,
  saving,
  primaryLabel,
  onSave,
  secondaryLabel,
  onSecondary,
  onPreview,
  previewDisabled,
  onQuickSave,
  onSaveAndFinalize,
}: {
  backHref: string;
  title: string;
  dirty: boolean;
  saving: boolean;
  primaryLabel: string;
  onSave: () => void;
  /** Phase 17b: optionale zweite Aktion (z. B. "Lieferschein erstellen"), teilt sich `saving`. */
  secondaryLabel?: string;
  onSecondary?: () => void;
  onPreview: () => void;
  previewDisabled?: boolean;
  /** Strg+S / Cmd+S: speichert ohne Navigation. */
  onQuickSave?: () => void;
  /** Nur Rechnungsentwürfe: speichern, dann Bestätigung zum Festschreiben (Aufrufer). */
  onSaveAndFinalize?: () => void;
}) {
  useSaveShortcut(() => (onQuickSave ?? onSave)(), !saving);
  const dialogRef = useRef<ConfirmDialogHandle>(null);
  // Ziel-Href eines abgefangenen In-App-Navigationsklicks (Sidebar/Topbar/Breadcrumb) —
  // `null` bedeutet "der eigene Zurueck-Link hat den Dialog geoeffnet", dann greift
  // `backHref` als Fallback (siehe `Link href` im Dialog unten).
  const [pendingHref, setPendingHref] = useState<string | null>(null);

  useEffect(() => {
    if (!dirty) return;
    function onDocumentClick(e: MouseEvent) {
      if (e.defaultPrevented || isModifiedClick(e)) return;
      const target = e.target;
      if (!(target instanceof Element)) return;
      // Klicks innerhalb eines nativen <dialog> nicht abfangen — deckt sowohl den
      // eigenen Bestaetigungs-Dialog (dessen "Verlassen"-Link) als auch
      // NewCustomerDialog/NewProductDialog ab (siehe Modulkommentar).
      if (target.closest("dialog")) return;
      const anchor = target.closest("a[href]");
      if (!(anchor instanceof HTMLAnchorElement)) return;
      if (anchor.target && anchor.target !== "_self") return;
      if (anchor.hasAttribute("download")) return;
      let url: URL;
      try {
        url = new URL(anchor.href, window.location.href);
      } catch {
        return;
      }
      if (url.origin !== window.location.origin) return;
      e.preventDefault();
      setPendingHref(`${url.pathname}${url.search}${url.hash}`);
      dialogRef.current?.open();
    }
    document.addEventListener("click", onDocumentClick, true);
    return () => document.removeEventListener("click", onDocumentClick, true);
  }, [dirty]);

  return (
    <div className="sticky top-0 z-20 -mx-4 mb-6 border-b border-rule bg-sheet/95 px-4 py-3 backdrop-blur sm:-mx-6 sm:px-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3">
          {dirty ? (
            <button
              type="button"
              onClick={() => {
                setPendingHref(null);
                dialogRef.current?.open();
              }}
              className="shrink-0 text-sm text-ink-muted hover:text-ink"
            >
              ← Zurück
            </button>
          ) : (
            <Link href={backHref} className="shrink-0 text-sm text-ink-muted hover:text-ink">
              ← Zurück
            </Link>
          )}
          <h1 className="truncate text-lg font-bold tracking-tight text-ink sm:text-xl">{title}</h1>
          <span className="shrink-0 rounded bg-well px-2 py-0.5 text-xs font-medium text-ink-soft">Entwurf</span>
          {dirty && <span className="shrink-0 rounded bg-seal/10 px-2 py-0.5 text-xs font-medium text-seal">ungespeichert</span>}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={onPreview}
            disabled={previewDisabled}
            title={previewDisabled ? "Vorschau folgt" : undefined}
            className="rounded-md border border-rule-strong px-3 py-2 text-sm font-medium text-ink-soft hover:bg-paper disabled:cursor-not-allowed disabled:opacity-50"
          >
            Vorschau
          </button>
          {secondaryLabel && onSecondary && (
            <button
              type="button"
              onClick={onSecondary}
              disabled={saving}
              className="rounded-md border border-rule-strong px-3 py-2 text-sm font-medium text-ink-soft hover:bg-paper disabled:opacity-60"
            >
              {secondaryLabel}
            </button>
          )}
          {onSaveAndFinalize && (
            <button
              type="button"
              onClick={onSaveAndFinalize}
              disabled={saving}
              className="rounded-md border border-rule-strong px-3 py-2 text-sm font-medium text-ink-soft hover:bg-paper disabled:opacity-60"
            >
              Speichern und festschreiben
            </button>
          )}
          <button
            type="button"
            onClick={onSave}
            disabled={saving}
            className="rounded-md bg-pen px-4 py-2 text-sm font-medium text-on-accent hover:bg-pen-strong disabled:opacity-60"
          >
            {saving ? "Speichern…" : primaryLabel}
          </button>
        </div>
      </div>

      <ConfirmDialog
        ref={dialogRef}
        message="Es gibt ungespeicherte Änderungen. Trotzdem verlassen?"
        confirmLabel="Verlassen"
        tone="danger"
        confirmHref={pendingHref ?? backHref}
      />
    </div>
  );
}
