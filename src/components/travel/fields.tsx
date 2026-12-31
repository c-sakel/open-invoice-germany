"use client";

import type { ReactNode } from "react";
import { inputCls } from "@/components/forms/fields";
import { loadActiveCustomersByIds, loadCustomerById, searchCustomers } from "@/components/ui/customer-lookup";
import { SearchSelect } from "@/components/ui/SearchSelect";

export const fieldCls = `${inputCls} w-full min-w-0 bg-sheet`;

/** Beschriftung ueber dem Feld. */
export function Labeled({ label, children, className }: { label: string; children: ReactNode; className?: string }) {
  return (
    <label className={`flex min-w-0 flex-col gap-1 text-sm ${className ?? ""}`}>
      <span className="font-medium text-ink-soft">{label}</span>
      {children}
    </label>
  );
}

/** Kundenauswahl wie im Rechnungseditor; `optional` erlaubt „kein Kunde“. */
export function CustomerSelect({ value, onChange, optional }: { value: string | null; onChange: (id: string | null) => void; optional?: boolean }) {
  return (
    <div className="flex min-w-0 flex-col gap-1 text-sm">
      <span className="font-medium text-ink-soft">{optional ? "Kunde (freiwillig)" : "Kunde"}</span>
      <div className="rounded-md bg-sheet">
        <SearchSelect
          label="Kunde"
          placeholder="Name eingeben"
          value={value}
          onChange={(id) => onChange(id)}
          search={searchCustomers}
          loadSelected={loadCustomerById}
          loadByIds={loadActiveCustomersByIds}
          recentKey="customer"
          {...(optional ? { emptyOptionLabel: "— keiner —" } : {})}
        />
      </div>
    </div>
  );
}
