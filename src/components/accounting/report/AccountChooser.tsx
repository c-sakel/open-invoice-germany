"use client";

import { AllowedLink } from "@/components/auth/AllowedLink";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { inputCls } from "@/components/forms/fields";
import { REPORTS_BASE, reportQuery, sheetHref } from "./result-ui";

export interface ChooserAccount {
  number: number;
  name: string;
}

const fold = (s: string): string => s.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");

/** Konto wechseln, der Zeitraum bleibt. */
export function AccountSelect({ accounts, account, year, period }: { accounts: readonly ChooserAccount[]; account: ChooserAccount; year: number; period: string }) {
  const router = useRouter();
  const list = accounts.some((a) => a.number === account.number) ? accounts : [account, ...accounts];
  return (
    <label className="flex w-full min-w-0 flex-col gap-1 text-sm sm:w-80">
      <span className="font-medium text-ink-soft">Konto</span>
      <select
        value={account.number}
        onChange={(e) => router.push(`${REPORTS_BASE}/kontenblatt?${reportQuery({ account: e.target.value, year, period })}`, { scroll: false })}
        className="min-h-9 w-full min-w-0 rounded-md border border-rule-strong bg-sheet px-3 text-sm focus:border-pen"
      >
        {list.map((a) => <option key={a.number} value={a.number}>{a.number} {a.name}</option>)}
      </select>
    </label>
  );
}

/** Erster Schritt ohne gewähltes Konto: suchen nach Nummer oder Name und antippen. */
export function AccountList({ accounts, year }: { accounts: readonly ChooserAccount[]; year: number }) {
  const [q, setQ] = useState("");
  const words = fold(q).split(/\s+/).filter(Boolean);
  const hits = accounts.filter((a) => words.every((w) => fold(`${a.number} ${a.name}`).includes(w)));
  return (
    <div className="max-w-3xl space-y-3">
      <label className="flex flex-col gap-1 text-sm">
        <span className="font-medium text-ink-soft">Welches Konto willst du sehen?</span>
        <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Nummer oder Name, zum Beispiel Bank" maxLength={100} className={`w-full ${inputCls}`} />
      </label>
      {hits.length === 0 ? (
        <p role="status" className="text-sm text-ink-muted">{accounts.length === 0 ? "Es ist noch nichts gebucht." : "Kein Konto passt dazu. Hier stehen nur Konten mit Buchungen."}</p>
      ) : (
        <ul className="card divide-y divide-rule overflow-hidden text-sm">
          {hits.map((a) => (
            <li key={a.number}>
              <AllowedLink href={sheetHref(a.number, year)} className="flex min-h-11 items-center gap-3 px-4 py-2 hover:bg-well">
                <span className="tabular w-16 shrink-0 text-ink-muted">{a.number}</span>
                <span className="min-w-0 font-medium text-ink [overflow-wrap:anywhere]">{a.name}</span>
              </AllowedLink>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
