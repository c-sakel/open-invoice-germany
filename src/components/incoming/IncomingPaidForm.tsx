"use client";

import { useMayEdit } from "@/components/auth/RoleProvider";
import { useId, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { markPaidAction } from "@/app/eingang/bulk-actions";
import { inputCls } from "@/components/forms/fields";
import { RowPaymentDialog } from "@/components/list/RowPaymentDialog";
import { Button } from "@/components/ui/Button";
import { newUuid } from "@/lib/uuid";
import type { BulkItemDto } from "./incoming-bulk-core";
import type { MoneyAccountDto } from "./incoming-accounting-core";
import { payAccountLabel } from "./incoming-booking-ui";

interface FormProps {
  ids: readonly string[];
  today: string;
  /** Geldkonten; leer = Buchhaltung aus, dann ist „bezahlt“ nur ein Merker ohne Konto. */
  accounts: readonly MoneyAccountDto[];
  /** Vorbelegung: Konto der letzten Zahlung von Hand; sonst nur, wenn es keine andere Wahl gibt. */
  lastAccount?: number | null;
  onDone: (items: BulkItemDto[]) => void;
}

/** Datum und Konto fuer „Als bezahlt markieren“. Bankkonten mit Abgleich und Kassen mit Kassenbuch bleiben gesperrt. */
export function IncomingPaidForm({ ids, today, accounts, lastAccount = null, onDone }: FormProps) {
  const uid = useId();
  const free = accounts.filter((a) => !a.blockedVia);
  const usual = free.find((a) => a.number === lastAccount) ?? (free.length === 1 ? free[0] : undefined);
  const [paidOn, setPaidOn] = useState(today);
  const [account, setAccount] = useState(usual ? String(usual.number) : "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** Je Beleg eine Id; sie bleibt bei „keine Antwort“, damit ein zweiter Versuch nicht doppelt bucht. */
  const keys = useRef(new Map<string, string>());
  const viaBank = accounts.some((a) => a.blockedVia === "BANK");

  async function submit() {
    if (busy) return;
    setBusy(true);
    setError(null);
    for (const id of ids) if (!keys.current.has(id)) keys.current.set(id, newUuid());
    try {
      const r = await markPaidAction({ items: ids.map((id) => ({ id, idempotencyKey: keys.current.get(id)! })), paidOn, ...(account === "" ? {} : { moneyAccountNumber: Number(account) }) });
      keys.current.clear();
      if (r.ok) onDone(r.data);
      else setError(r.error);
    } catch {
      setError("Keine Antwort vom Server. Bitte in der Liste nachsehen, was erfasst wurde.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form
      className="space-y-4 text-sm"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <label className="flex flex-col gap-1">
        <span className="font-medium text-ink-soft">Bezahlt am</span>
        <input type="date" required max={today} className={`${inputCls} w-full min-w-0`} value={paidOn} onChange={(e) => setPaidOn(e.target.value)} />
      </label>
      {accounts.length > 0 ? (
        <div className="flex flex-col gap-1">
          <label htmlFor={`${uid}-account`} className="font-medium text-ink-soft">
            Konto
          </label>
          <select id={`${uid}-account`} required className={`${inputCls} w-full min-w-0`} aria-describedby={viaBank ? `${uid}-bank` : undefined} value={account} onChange={(e) => setAccount(e.target.value)}>
            <option value="">Bitte wählen</option>
            {accounts.map((a) => (
              <option key={a.number} value={a.number} disabled={!!a.blockedVia}>
                {payAccountLabel(a, false)}
              </option>
            ))}
          </select>
          {viaBank ? (
            <p id={`${uid}-bank`} className="text-xs text-ink-muted">
              Vom Bankkonto bezahlt? Dann die Zahlung unter „Bank“ dem Beleg zuordnen.
            </p>
          ) : null}
        </div>
      ) : null}
      {error ? (
        <p role="alert" className="text-stamp">
          {error}
        </p>
      ) : null}
      <Button variant="primary" type="submit" className="min-h-11 w-full" disabled={busy}>
        {busy ? "Wird gespeichert …" : ids.length === 1 ? "Als bezahlt markieren" : `${ids.length} Belege als bezahlt markieren`}
      </Button>
    </form>
  );
}

/** Knopf „Als bezahlt“ an der Zeile. */
export function RowPaid({ id, label, today, accounts, lastAccount, size = "md" }: { id: string; label: string; size?: "sm" | "md" } & Pick<FormProps, "today" | "accounts" | "lastAccount">) {
  const mayEdit = useMayEdit();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  if (!mayEdit) return null;
  return (
    <>
      <Button variant="secondary" size={size} className={size === "sm" ? "min-h-11 shrink-0 md:min-h-8" : "min-h-11 shrink-0 sm:min-h-0"} aria-label={`Als bezahlt markieren: ${label}`} onClick={() => setOpen(true)}>
        Als bezahlt
      </Button>
      <RowPaymentDialog
        open={open}
        title={`Als bezahlt markieren: ${label}`}
        onClose={() => {
          setOpen(false);
          setProblem(null);
        }}
      >
        {open ? (
          <IncomingPaidForm
            ids={[id]}
            today={today}
            accounts={accounts}
            lastAccount={lastAccount}
            onDone={([r]) => {
              if (r && !r.ok) {
                setProblem(r.text);
                return;
              }
              setOpen(false);
              router.refresh();
            }}
          />
        ) : null}
        {problem ? (
          <p role="alert" className="mt-3 text-sm text-stamp">
            {problem}
          </p>
        ) : null}
      </RowPaymentDialog>
    </>
  );
}
