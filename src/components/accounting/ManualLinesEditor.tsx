"use client";

import { useId } from "react";
import { formatCents } from "@/lib/money";
import { inputDenseCls } from "@/components/forms/fields";
import { Button } from "@/components/ui/Button";
import { TAX_CODE_LIST } from "@/domain/accounting/tax-code/codes";
import { TAX_CODE_LABEL, lineBalance, type ManualLineRow } from "./accounting-ui";

export const EMPTY_LINE: ManualLineRow = { account: "", side: "D", amount: "", taxCode: "" };

interface Props {
  rows: readonly ManualLineRow[];
  onChange: (rows: ManualLineRow[]) => void;
  /** Konten des Kontenplans (Nummer, Name) als Auswahlvorschlag. */
  accounts: readonly { number: number; name: string }[];
  disabled?: boolean;
}

/** Zeileneditor der Handauflösung: Konto, Soll/Haben, Betrag, Steuerschlüssel; unten die Summenprüfung (Soll gleich Haben). */
export function ManualLinesEditor({ rows, onChange, accounts, disabled }: Props) {
  const listId = useId();
  const b = lineBalance(rows);
  const names = new Map(accounts.map((a) => [String(a.number), a.name]));
  const set = (i: number, patch: Partial<ManualLineRow>) => onChange(rows.map((r, k) => (k === i ? { ...r, ...patch } : r)));

  return (
    <div className="space-y-2">
      <datalist id={listId}>
        {accounts.map((a) => (
          <option key={a.number} value={String(a.number)}>
            {a.name}
          </option>
        ))}
      </datalist>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[40rem] text-left text-sm">
          <caption className="sr-only">Buchungszeilen</caption>
          <thead className="text-xs text-ink-muted">
            <tr>
              <th className="py-1 pr-2 font-medium">Konto</th>
              <th className="py-1 pr-2 font-medium">Soll/Haben</th>
              <th className="py-1 pr-2 font-medium">Betrag</th>
              <th className="py-1 pr-2 font-medium">Steuerschlüssel</th>
              <th className="py-1 font-medium" />
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={i} className="align-top">
                <td className="py-1 pr-2">
                  <input aria-label={`Konto Zeile ${i + 1}`} list={listId} inputMode="numeric" value={r.account} disabled={disabled} onChange={(e) => set(i, { account: e.target.value })} className={`${inputDenseCls} w-28`} />
                  {names.get(r.account.trim()) && <span className="mt-0.5 block text-xs text-ink-muted">{names.get(r.account.trim())}</span>}
                </td>
                <td className="py-1 pr-2">
                  <select aria-label={`Seite Zeile ${i + 1}`} value={r.side} disabled={disabled} onChange={(e) => set(i, { side: e.target.value === "C" ? "C" : "D" })} className={inputDenseCls}>
                    <option value="D">Soll</option>
                    <option value="C">Haben</option>
                  </select>
                </td>
                <td className="py-1 pr-2">
                  <input aria-label={`Betrag Zeile ${i + 1}`} inputMode="decimal" value={r.amount} disabled={disabled} onChange={(e) => set(i, { amount: e.target.value })} className={`${inputDenseCls} w-28 text-right`} placeholder="0,00" />
                </td>
                <td className="py-1 pr-2">
                  <select aria-label={`Steuerschlüssel Zeile ${i + 1}`} value={r.taxCode} disabled={disabled} onChange={(e) => set(i, { taxCode: e.target.value })} className={`${inputDenseCls} max-w-[16rem]`}>
                    <option value="">ohne</option>
                    {TAX_CODE_LIST.map((t) => (
                      <option key={t.code} value={t.code}>
                        {TAX_CODE_LABEL[t.code]}
                      </option>
                    ))}
                  </select>
                </td>
                <td className="py-1">
                  {rows.length > 2 && (
                    <Button variant="quiet" size="sm" disabled={disabled} onClick={() => onChange(rows.filter((_, k) => k !== i))}>
                      Entfernen
                    </Button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="flex flex-wrap items-center gap-3 text-sm">
        <Button variant="secondary" size="sm" disabled={disabled || rows.length >= 50} onClick={() => onChange([...rows, { ...EMPTY_LINE, side: b.diffCents > 0 ? "C" : "D" }])}>
          Zeile hinzufügen
        </Button>
        <span className="tabular-nums text-ink-soft" aria-live="polite">{`Soll ${formatCents(b.debitCents)}`}</span>
        <span className="tabular-nums text-ink-soft">{`Haben ${formatCents(b.creditCents)}`}</span>
        <span className={`tabular-nums font-medium ${b.balanced ? "text-seal" : "text-stamp"}`}>{`Differenz ${formatCents(Math.abs(b.diffCents))}`}</span>
      </div>
    </div>
  );
}
