/** Alle eingebauten Belegquellen. Ein neues Plugin braucht nur ein Modul und einen Eintrag hier. */
import { teslaPlugin } from "./tesla";
import type { ReceiptSourcePlugin } from "./types";

export const RECEIPT_SOURCES: readonly ReceiptSourcePlugin[] = [teslaPlugin];

export function findReceiptSource(id: string): ReceiptSourcePlugin | null {
  return RECEIPT_SOURCES.find((p) => p.id === id) ?? null;
}
