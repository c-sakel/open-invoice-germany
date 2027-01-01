"use client";

import { IfAllowed } from "@/components/auth/RoleProvider";
import { SelectionBar } from "@/components/list/SelectionBar";
import { BulkCancelDialog } from "./BulkCancelDialog";
import { BulkPayDialog, type BulkPayOptions } from "./BulkPayDialog";
import { BulkSendDialog } from "./BulkSendDialog";
import { buttonClass } from "@/components/ui/Button";
import { BULK_CANCEL_MAX } from "@/schemas/bulk-limits";

/** Die PDFs der Auswahl als ZIP; eine einzelne Rechnung kommt ebenso als ZIP. */
function PdfZipLink({ ids }: { ids: string[] }) {
  if (ids.length > BULK_CANCEL_MAX) return null;
  return (
    <a href={`/api/invoices/pdf-zip?ids=${ids.map(encodeURIComponent).join(",")}`} download className={buttonClass("secondary", "sm")}>
      PDF herunterladen
    </a>
  );
}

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
            <BulkSendDialog ids={sel} onDone={clear} />
            <PdfZipLink ids={sel} />
            <BulkPayDialog ids={sel} options={pay} onDone={clear} />
            <BulkCancelDialog ids={sel} onDone={clear} />
          </span>
        </IfAllowed>
      )}
    </SelectionBar>
  );
}
