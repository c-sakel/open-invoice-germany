"use client";

/**
 * Schwebendes Panel (Menue/Dropdown) am Anker-Element, gerendert per Portal in
 * `document.body` (bzw. im offenen `<dialog>` des Ankers, sonst laege es dahinter) mit `position: fixed` — dadurch nie von einem `overflow`-Container
 * (z. B. dem waagerecht scrollenden Positionsblock) abgeschnitten.
 *
 * Kollisionserkennung: Standard ist "unterhalb des Ankers"; reicht der Platz dort nicht
 * fuer die gemessene Panelhoehe und oben ist mehr Platz, klappt das Panel nach oben.
 * Horizontal wird auf den Viewport geklemmt. Scrollen und Groessenaenderung
 * fuehren die Position nach, ein Klick ausserhalb schliesst (`onClose`).
 * Fokus-Rueckgabe/Tastatur (Esc, Pfeile) verantwortet der Aufrufer.
 */
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";

const GAP = 4;
const MARGIN = 8;

interface Position {
  top: number;
  left: number;
  width: number | undefined;
  maxHeight: number;
}

export function FloatingPanel({
  anchorRef,
  open,
  onClose,
  align = "start",
  matchAnchorWidth = false,
  sheetOnMobile = false,
  width,
  className,
  children,
  role,
  id,
  "aria-label": ariaLabel,
  onKeyDown,
}: {
  anchorRef: RefObject<HTMLElement | null>;
  open: boolean;
  onClose: () => void;
  /** `end`: Panel schliesst rechtsbuendig mit dem Anker ab (Menues am rechten Rand). */
  align?: "start" | "end";
  matchAnchorWidth?: boolean;
  /** Unter 640 px Viewportbreite als Bottom-Sheet in voller Breite. */
  sheetOnMobile?: boolean;
  /** Feste Breite in px (ignoriert bei `matchAnchorWidth`). */
  width?: number;
  className?: string;
  children: ReactNode;
  role?: string;
  id?: string;
  "aria-label"?: string;
  onKeyDown?: (e: KeyboardEvent<HTMLDivElement>) => void;
}) {
  const panelRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  const [pos, setPos] = useState<Position | null>(null);
  const [host, setHost] = useState<Element | null>(null);

  useEffect(() => {
    closeRef.current = onClose;
  });

  useLayoutEffect(() => {
    if (open) setHost(anchorRef.current?.closest("dialog") ?? document.body);
  }, [open, anchorRef]);

  useLayoutEffect(() => {
    if (!open || host === null) return;
    function place() {
      const anchor = anchorRef.current;
      const panel = panelRef.current;
      if (!anchor || !panel) return;
      const a = anchor.getBoundingClientRect();
      const vw = window.innerWidth;
      // Handy: die Bildschirmtastatur verkleinert nur den sichtbaren Ausschnitt, nicht `innerHeight`.
      const view = window.visualViewport;
      const viewTop = view?.offsetTop ?? 0;
      const vh = viewTop + (view?.height ?? window.innerHeight);
      if (sheetOnMobile && vw < 640) {
        const sheetMax = Math.round(vh * 0.6);
        const sheetH = Math.min(panel.scrollHeight, sheetMax);
        setPos({ top: vh - sheetH, left: 0, width: vw, maxHeight: sheetMax });
        return;
      }
      const w = matchAnchorWidth ? (vw < 640 ? vw - 2 * MARGIN : a.width) : (width ?? panel.offsetWidth);
      const naturalH = panel.scrollHeight;
      const below = vh - a.bottom - GAP - MARGIN;
      const above = a.top - viewTop - GAP - MARGIN;
      const openUp = naturalH > below && above > below;
      const maxHeight = Math.max(96, openUp ? above : below);
      const h = Math.min(naturalH, maxHeight);
      const top = openUp ? a.top - GAP - h : a.bottom + GAP;
      const rawLeft = align === "end" ? a.right - w : a.left;
      const left = Math.min(Math.max(MARGIN, rawLeft), Math.max(MARGIN, vw - w - MARGIN));
      setPos({ top, left, width: matchAnchorWidth || width !== undefined ? w : undefined, maxHeight });
    }
    // Positionsmessung nach dem Rendern des Panels (Hoehe erst dann bekannt); bei Scroll
    // (auch durch Fokus-Scrollen) und Resize mitfuehren statt zu schliessen.
    place();
    window.addEventListener("scroll", place, true);
    window.addEventListener("resize", place);
    window.visualViewport?.addEventListener("resize", place);
    window.visualViewport?.addEventListener("scroll", place);
    return () => {
      window.removeEventListener("scroll", place, true);
      window.removeEventListener("resize", place);
      window.visualViewport?.removeEventListener("resize", place);
      window.visualViewport?.removeEventListener("scroll", place);
    };
  }, [open, host, anchorRef, align, matchAnchorWidth, sheetOnMobile, width, children]);

  useEffect(() => {
    if (!open) return;
    function onPointerDown(e: PointerEvent) {
      const t = e.target;
      if (!(t instanceof Node)) return;
      if (panelRef.current?.contains(t) || anchorRef.current?.contains(t)) return;
      closeRef.current();
    }
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
    };
  }, [open, anchorRef]);

  if (!open || host === null) return null;
  return createPortal(
    <div
      ref={panelRef}
      role={role}
      id={id}
      aria-label={ariaLabel}
      onKeyDown={onKeyDown}
      style={{
        position: "fixed",
        top: pos?.top ?? 0,
        left: pos?.left ?? 0,
        width: pos?.width ?? (matchAnchorWidth ? undefined : width),
        maxHeight: pos?.maxHeight,
        visibility: pos ? "visible" : "hidden",
      }}
      className={`z-50 overflow-y-auto pop-in ${className ?? ""}`}
    >
      {children}
    </div>,
    host,
  );
}
