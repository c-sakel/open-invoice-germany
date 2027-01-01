"use client";

import { IfAllowed } from "@/components/auth/RoleProvider";
import { useRef } from "react";
import { AmountText } from "./AmountText";
import { formatCents } from "@/lib/money";
import { newUuid } from "@/lib/uuid";
import { undoAssignmentAction } from "@/app/bankabgleich/accounting-actions";
import { BankReasonDialog } from "./BankReasonDialog";
import { assignTargetLabel, withTax, type BankRowView } from "./bank-view";

const dayFmt = new Intl.DateTimeFormat("de-DE", { timeZone: "Europe/Berlin" });

function UndoButton({ row, assignmentId, recorded, label, amount, onDone }: { row: BankRowView; assignmentId: string; recorded: boolean; label: string; amount: string; onDone: (message: string) => void }) {
  // Ein Schluessel je Rücknahme-Dialog: doppeltes Absenden nimmt nur einmal zurück; nach einem Fehler gibt es einen neuen.
  const key = useRef<string | null>(null);
  return (
    <BankReasonDialog
      triggerLabel={recorded ? "Verbindung lösen" : "Zurücknehmen"}
      title={recorded ? "Verbindung lösen" : "Zuordnung zurücknehmen"}
      tone="danger"
      message={recorded ? `Der Umsatz über ${amount} ist danach wieder offen und wird nicht noch einmal verbunden. Die eingetragene Zahlung bleibt bestehen.` : `Die Zuordnung „${label}“ über ${amount} wird per Gegenbuchung storniert. Die ursprüngliche Buchung bleibt erhalten. Liegt sie in einer geschlossenen Periode, wird am 1. des Folgemonats storniert.`}
      fieldLabel="Grund (mindestens 10 Zeichen)"
      confirmLabel={recorded ? "Verbindung lösen" : "Zurücknehmen"}
      minLength={10}
      onSubmit={async (reason) => {
        key.current ??= newUuid();
        try {
          const r = await undoAssignmentAction(row.id, { assignmentId, reason, idempotencyKey: key.current });
          if (!r.ok) {
            key.current = null;
            return r.error;
          }
          key.current = null;
          onDone(r.data.shifted ? "Zuordnung zurückgenommen (Storno im Folgemonat, da die Periode geschlossen ist)." : "Zuordnung zurückgenommen.");
          return null;
        } catch {
          return "Die Anfrage ist fehlgeschlagen. Bitte erneut absenden.";
        }
      }}
    />
  );
}

/** Zuordnungen eines Umsatzes (Beleg, Kategorie, Umbuchung, Kasse, schon eingetragene Zahlung) mit Rücknahme per Gegenbuchung und Grund. */
export function BankAssignmentList({ row, onDone }: { row: BankRowView; onDone: (message: string) => void }) {
  const list = row.assignments ?? [];
  if (list.length === 0) return null;
  return (
    <ul aria-label="Zuordnungen" className="space-y-1 text-xs text-ink-muted">
      {list.map((a) => {
        const recorded = a.target === "RECORDED";
        const label = a.categoryName ?? (recorded && a.text ? `${assignTargetLabel(a.target)}: ${a.text}` : assignTargetLabel(a.target));
        const amount = formatCents(a.amountCents, row.currency);
        return (
          <li key={a.id} className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span className={a.undone ? "line-through" : undefined}>
              {a.categoryName === null ? label : `${assignTargetLabel(a.target)}: ${withTax(label, a.taxCode)}`} · <AmountText text={amount} /> · {dayFmt.format(new Date(a.createdAt))}
              {a.counterpartTransactionId ? " · Umbuchung mit Gegenumsatz" : ""}
              {a.text && !recorded ? ` · ${a.text}` : ""}
            </span>
            {a.undone ? <span className="rounded bg-well px-1.5 py-0.5">zurückgenommen</span> : <IfAllowed><UndoButton row={row} assignmentId={a.id} recorded={recorded} label={label} amount={amount} onDone={onDone} /></IfAllowed>}
          </li>
        );
      })}
    </ul>
  );
}
