"use client";

import { IfAllowed } from "@/components/auth/RoleProvider";
import { SelectionBar } from "@/components/list/SelectionBar";
import { BulkCancelDialog } from "./BulkCancelDialog";
import { BulkPayDialog, type BulkPayOptions } from "./BulkPayDialog";

/**
 * Aktionsleiste der Rechnungsliste. Eigene Client-Komponente, weil `SelectionBar` eine
 * Funktion als Kind erwartet und Funktionen nicht von Server- an Client-Komponenten gereicht werden duerfen.
 */
export function InvoiceSelectionBar({ pay }: { pay: BulkPayOptions }) {
  return (
    <SelectionBar noun={["Rechnung", "Rechnungen"]}>
      {(sel, clear) => (
        <IfAllowed>
          <span className="flex flex-wrap items-center gap-2">
            <BulkPayDialog ids={sel} options={pay} onDone={clear} />
            <BulkCancelDialog ids={sel} onDone={clear} />
          </span>
        </IfAllowed>
      )}
    </SelectionBar>
  );
}
