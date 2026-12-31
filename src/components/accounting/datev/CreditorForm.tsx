"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { saveDatevBatchSettingsAction, setDatevCreditorAction } from "@/app/actions/accounting-datev";
import { ErrorBanner, inputCls } from "@/components/forms/fields";
import { Button } from "@/components/ui/Button";
import type { BatchSupplierDto } from "./batch-core";

const numberOrNull = (s: string): number | null | undefined => (s.trim() === "" ? null : /^\d{1,9}$/.test(s.trim()) ? Number(s.trim()) : undefined);

/** Sammelkreditor oder je Lieferant, dazu die Nummern der Lieferanten. */
export function CreditorForm({ mode: initialMode, collective: initialCollective, suppliers, supplierTotal }: { mode: "COLLECTIVE" | "PERSONAL"; collective: number | null; suppliers: readonly BatchSupplierDto[]; supplierTotal: number }) {
  const router = useRouter();
  const [busy, start] = useTransition();
  const [mode, setMode] = useState(initialMode);
  const [collective, setCollective] = useState(initialCollective?.toString() ?? "");
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  function save() {
    setError(null);
    setSaved(false);
    const account = numberOrNull(collective);
    if (account === undefined) return setError("Sammelkreditor: nur Ziffern.");
    start(async () => {
      const r = await saveDatevBatchSettingsAction({ creditorMode: mode, collectiveCreditorAccount: account }).catch(() => null);
      if (r === null) setError("Die Anfrage ist fehlgeschlagen. Bitte erneut versuchen.");
      else if (!r.ok) setError(r.error);
      else setSaved(true);
      router.refresh();
    });
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-4">
        <label className="flex flex-col gap-1 text-sm">
          <span className="font-medium text-ink-soft">Kreditoren</span>
          <select className={inputCls} value={mode} onChange={(e) => setMode(e.target.value === "PERSONAL" ? "PERSONAL" : "COLLECTIVE")}>
            <option value="COLLECTIVE">Sammelkreditor</option>
            <option value="PERSONAL">je Lieferant</option>
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm">
          <span className="font-medium text-ink-soft">Sammelkreditor</span>
          <input inputMode="numeric" className={inputCls} value={collective} placeholder="70000" onChange={(e) => setCollective(e.target.value)} />
        </label>
        <Button variant="secondary" disabled={busy} onClick={save}>Speichern</Button>
      </div>
      <p className="text-xs text-ink-muted">Mit „je Lieferant“ steht der Sammelkreditor für Belege ohne zugeordneten Lieferanten. Fehlende Nummern vergibt der Stapel fortlaufend; nach der ersten Übergabe sind sie gesperrt. Bitte mit der Kanzlei abstimmen.</p>
      <ErrorBanner message={error ?? undefined} />
      {saved && <p role="status" className="text-sm text-ledger">Gespeichert.</p>}
      {suppliers.length > 0 && (
        <ul className="max-w-xl divide-y divide-rule text-sm">
          {suppliers.map((s) => (
            <SupplierRow key={`${s.id}|${s.account ?? ""}`} supplier={s} />
          ))}
        </ul>
      )}
      {supplierTotal > suppliers.length && <p className="text-xs text-ink-muted">{`${supplierTotal - suppliers.length} weitere Lieferanten werden hier nicht gezeigt; ihre Nummern lassen sich über REST oder MCP setzen.`}</p>}
    </div>
  );
}

function SupplierRow({ supplier }: { supplier: BatchSupplierDto }) {
  const router = useRouter();
  const [busy, start] = useTransition();
  const [value, setValue] = useState(supplier.account?.toString() ?? "");
  const [error, setError] = useState<string | null>(null);

  function save() {
    setError(null);
    const account = numberOrNull(value);
    if (account === undefined) return setError("Kreditorennummer: nur Ziffern.");
    start(async () => {
      const r = await setDatevCreditorAction({ contactId: supplier.id, account }).catch(() => null);
      if (r === null) setError("Die Anfrage ist fehlgeschlagen. Bitte erneut versuchen.");
      else if (!r.ok) setError(r.error);
      else router.refresh();
    });
  }

  return (
    <li className="space-y-1 py-2">
      <div className="flex flex-wrap items-center gap-2">
        <span className="min-w-0 flex-1 truncate">{supplier.name}</span>
        <input inputMode="numeric" aria-label={`Kreditorennummer ${supplier.name}`} placeholder="automatisch" className={`${inputCls} w-32`} value={value} onChange={(e) => setValue(e.target.value)} />
        <Button variant="secondary" size="sm" disabled={busy || value === (supplier.account?.toString() ?? "")} onClick={save}>Speichern</Button>
      </div>
      <ErrorBanner message={error ?? undefined} />
    </li>
  );
}
