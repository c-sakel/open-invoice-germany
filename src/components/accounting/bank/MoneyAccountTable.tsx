"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { setLedgerIbanAction } from "@/app/actions/accounting-bank-settings";
import { ErrorBanner, inputCls } from "@/components/forms/fields";
import { Button } from "@/components/ui/Button";
import type { MoneyAccountRow, UnassignedIban } from "@/domain/accounting/bank/money-accounts";

interface Props {
  accounts: readonly MoneyAccountRow[];
  unassigned: readonly UnassignedIban[];
  /** Buchhaltung eingerichtet und eingeschaltet; sonst gesperrt (der Server prueft es erneut). */
  enabled: boolean;
}

function IbanEditor({ account, enabled, onDone }: { account: MoneyAccountRow; enabled: boolean; onDone: () => void }) {
  const router = useRouter();
  const [busy, start] = useTransition();
  const [iban, setIban] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function save(value: string | null) {
    setError(null);
    start(async () => {
      const r = await setLedgerIbanAction({ accountNumber: account.number, iban: value, confirm: confirmed });
      if (!r.ok) return setError(r.error);
      onDone();
      router.refresh();
    });
  }

  return (
    <div className="mt-2 space-y-2">
      <label className="flex flex-col gap-1 text-xs text-ink-muted">
        {`IBAN des Kontos ${account.number}`}
        <input value={iban} onChange={(e) => setIban(e.target.value)} autoComplete="off" spellCheck={false} className={inputCls} placeholder="DE00 0000 0000 0000 0000 00" />
      </label>
      <label className="flex items-start gap-2 text-xs text-ink-soft">
        <input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} className="mt-0.5" />
        <span>Ich bestätige, dass diese IBAN zu diesem Geldkonto gehört. Nach der ersten Buchung auf dem Konto ist sie gesperrt.</span>
      </label>
      <ErrorBanner message={error ?? undefined} />
      <div className="flex gap-2">
        <Button variant="primary" size="sm" disabled={busy || !enabled || !confirmed || iban.trim() === ""} onClick={() => save(iban)}>
          Speichern
        </Button>
        {account.ibanMasked !== null && (
          <Button variant="secondary" size="sm" disabled={busy || !enabled || !confirmed} onClick={() => save(null)}>
            IBAN entfernen
          </Button>
        )}
        <Button variant="quiet" size="sm" disabled={busy} onClick={onDone}>
          Abbrechen
        </Button>
      </div>
    </div>
  );
}

function AccountRow({ account, enabled }: { account: MoneyAccountRow; enabled: boolean }) {
  const [editing, setEditing] = useState(false);
  const locked = account.ibanMasked !== null && account.hasLines;
  return (
    <tr className="align-top">
      <td className="px-3 py-2 tabular-nums">{account.number}</td>
      <td className="px-3 py-2">
        {account.name}
        {account.archived && <span className="ml-1.5 rounded bg-well px-1.5 py-0.5 text-xs">archiviert</span>}
      </td>
      <td className="px-3 py-2">{account.isCash ? "Kasse" : account.systemKey === "BANK" ? "Bankkonto" : "Geldkonto"}</td>
      <td className="px-3 py-2">
        {account.isCash ? (
          <span className="text-ink-muted">Kassenkonten führen keine IBAN</span>
        ) : account.ibanMasked !== null ? (
          <span className="tabular-nums">{account.ibanMasked}</span>
        ) : (
          <span className="text-ink-muted">keine</span>
        )}
        {editing && <IbanEditor account={account} enabled={enabled} onDone={() => setEditing(false)} />}
      </td>
      <td className="px-3 py-2">
        {account.isCash || account.archived ? null : locked ? (
          <span className="text-xs text-ink-muted">gesperrt (Buchungen vorhanden)</span>
        ) : (
          !editing && (
            <Button variant="secondary" size="sm" disabled={!enabled} onClick={() => setEditing(true)}>
              {account.ibanMasked === null ? "IBAN zuordnen" : "IBAN ändern"}
            </Button>
          )
        )}
      </td>
    </tr>
  );
}

/** Geldkonten mit IBAN (maskiert) und die IBANs aus Importen, die noch keinem Konto zugeordnet sind. Die IBAN ist nach der ersten Buchung gesperrt. */
export function MoneyAccountTable({ accounts, unassigned, enabled }: Props) {
  return (
    <div className="space-y-4">
      <div className="overflow-x-auto rounded-[var(--radius-card)] bg-sheet shadow-[var(--shadow-card)]">
        <table className="w-full min-w-[40rem] text-left text-sm">
          <caption className="sr-only">Geldkonten</caption>
          <thead className="border-b border-rule text-xs text-ink-muted">
            <tr>
              <th className="px-3 py-2 font-medium">Konto</th>
              <th className="px-3 py-2 font-medium">Name</th>
              <th className="px-3 py-2 font-medium">Art</th>
              <th className="px-3 py-2 font-medium">IBAN</th>
              <th className="px-3 py-2 font-medium">Aktion</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-rule">
            {accounts.map((a) => (
              <AccountRow key={a.number} account={a} enabled={enabled} />
            ))}
          </tbody>
        </table>
      </div>
      <section aria-label="Nicht zugeordnete IBANs" className="space-y-2">
        <h2 className="text-[15px] font-semibold">Nicht zugeordnete IBANs aus Importen</h2>
        {unassigned.length === 0 ? (
          <p className="text-sm text-ink-muted">Alle importierten Konten sind einem Geldkonto zugeordnet.</p>
        ) : (
          <>
            <ul className="space-y-1 text-sm">
              {unassigned.map((u) => (
                <li key={u.ibanMasked} className="tabular-nums">
                  {`${u.ibanMasked} · ${u.rows} ${u.rows === 1 ? "Eintrag" : "Einträge"}`}
                </li>
              ))}
            </ul>
            <p className="text-xs text-ink-muted">Umsätze solcher Konten lassen sich erst zuordnen, wenn die vollständige IBAN bei einem Geldkonto eingetragen ist.</p>
          </>
        )}
      </section>
    </div>
  );
}
