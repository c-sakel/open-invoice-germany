/**
 * Reine Hilfen der Kameraaufnahme (kein React, ohne Browser testbar): Skalierung auf die lange Kante
 * und die Seitenliste (hinzufügen, entfernen, umsortieren) mit der Obergrenze je Beleg.
 */
import { CAPTURE_LONG_EDGE_PX, CAPTURE_TALL_EDGE_PX, CAPTURE_TALL_RATIO, MAX_CAPTURE_PAGES } from "@/domain/incoming/limits";

/** Lange Kante der gesendeten Seite (A4 bei etwa 300 dpi); hohe Formate siehe `captureMaxEdge`. */
export const CAPTURE_MAX_EDGE = CAPTURE_LONG_EDGE_PX;
export const CAPTURE_JPEG_QUALITY = 0.85;

/** Erlaubte lange Kante: bei hohen Formaten (Seitenverhaeltnis ueber 2:1, z. B. Kassenbons) mehr, sonst A4-Auflösung. */
export function captureMaxEdge(width: number, height: number): number {
  const short = Math.min(width, height);
  return short > 0 && Math.max(width, height) / short > CAPTURE_TALL_RATIO ? CAPTURE_TALL_EDGE_PX : CAPTURE_LONG_EDGE_PX;
}

/** Verkleinert auf höchstens `maxEdge` an der langen Kante, Seitenverhältnis bleibt; nie vergrößern. */
export function fitWithin(width: number, height: number, maxEdge: number): { width: number; height: number } {
  const longEdge = Math.max(width, height);
  if (!(longEdge > maxEdge) || width <= 0 || height <= 0) return { width, height };
  const scale = maxEdge / longEdge;
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/** Wie viele Seiten noch passen. */
export function remainingPages(count: number): number {
  return Math.max(0, MAX_CAPTURE_PAGES - count);
}

/** Hängt neue Seiten an; was über die Obergrenze hinausgeht, wird abgeschnitten (`dropped` = Anzahl). */
export function addPages<T>(list: readonly T[], added: readonly T[]): { list: T[]; dropped: number } {
  const room = remainingPages(list.length);
  return { list: [...list, ...added.slice(0, room)], dropped: Math.max(0, added.length - room) };
}

export function removePage<T>(list: readonly T[], index: number): T[] {
  return list.filter((_, i) => i !== index);
}

/** Verschiebt die Seite `from` nach `to`; ungültige Indizes lassen die Liste unverändert. */
export function movePage<T>(list: readonly T[], from: number, to: number): T[] {
  if (from === to || from < 0 || to < 0 || from >= list.length || to >= list.length) return [...list];
  const next = [...list];
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item!);
  return next;
}

/** Vorschlag fuer den Belegtyp nach dem Format: mehrere Seiten oder ein Blatt wie A4 ist meist eine Rechnung, sonst ein Kassenbon. */
export function suggestDocType(pages: readonly { width: number; height: number }[]): "INVOICE" | "RECEIPT" {
  const first = pages[0];
  if (!first || pages.length > 1) return "INVOICE";
  const ratio = Math.max(first.width, first.height) / Math.max(1, Math.min(first.width, first.height));
  return ratio >= 1.25 && ratio <= 1.6 ? "INVOICE" : "RECEIPT";
}
