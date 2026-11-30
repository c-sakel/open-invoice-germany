"use client";

import { newUuid } from "@/lib/uuid";
import Link from "next/link";
import { useState, useTransition, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { createManualEntryAction } from "@/app/actions/accounting";
import { ErrorBanner, inputCls } from "@/components/forms/fields";
import { Button } from "@/components/ui/Button";
import { ACCOUNTING_DISCLAIMER, TAX_CODE_LABEL, parseEuroInput, taxCodesForFlow } from "./accounting-ui";

export interface ManualCategoryOption {
  key: string;
  name: string;
  direction: string;
  defaultTaxCode: string | null;
}

export interface ManualAccountOption {
  number: number;
  name: string;
  kind: string;
  systemKey?: string | null;
}

interface Props {
  categories: readonly ManualCategoryOption[];
  accounts: readonly ManualAccountOption[];
  /** Berliner Tag `JJJJ-MM-TT` als Vorbelegung des Datums. */
  today: string;
  /** Idempotenz-Id dieses Formularaufrufs (UUID, serverseitig erzeugt); nach dem Buchen erzeugt das Formular eine neue. */
  initialKey: string;
  /** Buchhaltung eingerichtet und eingeschaltet. */
  enabled?: boolean;
}

type Mode = "CATEGORY" | "ACCOUNTS";
type Flow = "IN" | "OUT";

const NO_TAX_DIRECTIONS: readonly string[] = ["PRIVATE", "TRANSFER", "TAX"];

function isMoney(a: ManualAccountOption): boolean {
  return a.kind === "MONEY" || a.systemKey === "BANK" || a.systemKey === "CASH";
}

/** Im Kontenpaar gesperrt: Steuerkonten und Sammelkonten für offene Posten (laufen nur über Belege und Zahlungen). */
function isPairBlocked(a: ManualAccountOption): boolean {
  const k = a.systemKey ?? "";
  return k.startsWith("VAT_") || k.startsWith("INPUT_VAT_") || k === "RECEIVABLES" || k === "PAYABLES";
}

function defaultFlow(c: ManualCategoryOption | undefined, current: Flow): Flow {
  if (!c) return current;
  if (c.direction === "INCOME") return "IN";
  if (c.direction === "EXPENSE" || c.direction === "ASSET") return "OUT";
  if (c.key === "PRIVATEINLAGE") return "IN";
  if (c.key === "PRIVATENTNAHME") return "OUT";
  return current;
}

function newKey(): string {
  return newUuid();
}

/** Formular der Handbuchung: Kategorie (Richtung, Brutto, Steuerschlüssel, Geldkonto) oder Kontenpaar, Schnellwahl für Privatentnahme und -einlage. */
export function ManualEntryForm({ categories, accounts, today, initialKey, enabled = true }: Props) {
  const router = useRouter();
  const [busy, start] = useTransition();
  const [mode, setMode] = useState<Mode>("CATEGORY");
  const [key, setKey] = useState(initialKey);
  const [categoryKey, setCategoryKey] = useState(categories[0]?.key ?? "");
  const [flow, setFlow] = useState<Flow>(defaultFlow(categories[0], "OUT"));
  const [gross, setGross] = useState("");
  const [taxCode, setTaxCode] = useState("");
  const moneyAccounts = accounts.filter(isMoney);
  const [money, setMoney] = useState(String(moneyAccounts[0]?.number ?? ""));
  const pairAccounts = accounts.filter((a) => !isPairBlocked(a));
  const [debit, setDebit] = useState("");
  const [credit, setCredit] = useState("");
  const [amount, setAmount] = useState("");
  const [date, setDate] = useState(today);
  const [text, setText] = useState("");
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<{ label: string; replayed: boolean } | null>(null);

  const category = categories.find((c) => c.key === categoryKey);
  const showTax = mode === "CATEGORY" && !(category && NO_TAX_DIRECTIONS.includes(category.direction));
  const flowChoices: Flow[] = category?.direction === "INCOME" ? ["IN"] : category?.direction === "EXPENSE" || category?.direction === "ASSET" ? ["OUT"] : ["IN", "OUT"];

  function pickCategory(k: string) {
    setCategoryKey(k);
    setFlow((f) => defaultFlow(categories.find((c) => c.key === k), f));
    setTaxCode("");
  }

  function quick(k: string, label: string) {
    setMode("CATEGORY");
    pickCategory(k);
    setText((t) => (t.trim() === "" ? label : t));
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setDone(null);
    const cents = parseEuroInput(mode === "CATEGORY" ? gross : amount);
    if (cents === null || cents < 1) return setError("Betrag: größer 0, z. B. 1.234,56.");
    const base = { date, text, reason, idempotencyKey: key };
    const payload =
      mode === "CATEGORY"
        ? { mode, categoryKey, flow, grossCents: cents, moneyAccountNumber: Number(money), ...(showTax && taxCode !== "" ? { taxCode } : {}), ...base }
        : { mode, debitAccount: Number(debit), creditAccount: Number(credit), amountCents: cents, ...base };
    start(async () => {
      const r = await createManualEntryAction(payload);
      if (r.ok) {
        setDone({ label: `${r.data.seq}/${r.data.fiscalYear}`, replayed: r.data.replayed });
        setGross("");
        setAmount("");
        setText("");
        setReason("");
        setKey(newKey());
        router.refresh();
      } else setError(r.error);
    });
  }

  const off = busy || !enabled;

  return (
    <form onSubmit={submit} className="max-w-3xl space-y-4 rounded-[var(--radius-card)] bg-sheet p-4 shadow-[var(--shadow-card)] sm:p-5" aria-label="Handbuchung">
      <p className="text-sm text-ink-soft">{ACCOUNTING_DISCLAIMER}</p>
      <input type="hidden" name="idempotencyKey" value={key} />
      {!enabled && <p className="rounded-md bg-well px-3 py-2 text-sm">Die Buchhaltung ist nicht eingeschaltet.</p>}

      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span className="text-xs text-ink-muted">Schnellwahl</span>
        {categories.some((c) => c.key === "PRIVATENTNAHME") && (
          <Button variant="secondary" size="sm" disabled={off} onClick={() => quick("PRIVATENTNAHME", "Privatentnahme")}>
            Privatentnahme
          </Button>
        )}
        {categories.some((c) => c.key === "PRIVATEINLAGE") && (
          <Button variant="secondary" size="sm" disabled={off} onClick={() => quick("PRIVATEINLAGE", "Privateinlage")}>
            Privateinlage
          </Button>
        )}
      </div>

      <fieldset className="flex gap-4 text-sm">
        <legend className="sr-only">Art der Buchung</legend>
        <label className="flex items-center gap-2">
          <input type="radio" name="mode" checked={mode === "CATEGORY"} onChange={() => setMode("CATEGORY")} />
          Kategorie
        </label>
        <label className="flex items-center gap-2">
          <input type="radio" name="mode" checked={mode === "ACCOUNTS"} onChange={() => setMode("ACCOUNTS")} />
          Kontenpaar
        </label>
      </fieldset>

      <div className="grid gap-3 sm:grid-cols-2">
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-xs text-ink-muted">Datum</span>
          <input type="date" value={date} required onChange={(e) => setDate(e.target.value)} className={inputCls} />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-xs text-ink-muted">Buchungstext</span>
          <input value={text} required maxLength={200} onChange={(e) => setText(e.target.value)} className={inputCls} />
        </label>

        {mode === "CATEGORY" ? (
          <>
            <label className="flex flex-col gap-1 text-sm">
              <span className="text-xs text-ink-muted">Kategorie</span>
              <select value={categoryKey} onChange={(e) => pickCategory(e.target.value)} className={inputCls}>
                {categories.map((c) => (
                  <option key={c.key} value={c.key}>
                    {c.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex flex-col gap-1 text-sm">
              <span className="text-xs text-ink-muted">Richtung</span>
              <select value={flow} onChange={(e) => setFlow(e.target.value === "IN" ? "IN" : "OUT")} className={inputCls}>
                {flowChoices.includes("IN") && <option value="IN">Einnahme (Geld kommt herein)</option>}
                {flowChoices.includes("OUT") && <option value="OUT">Ausgabe (Geld geht hinaus)</option>}
              </select>
            </label>
            <label className="flex flex-col gap-1 text-sm">
              <span className="text-xs text-ink-muted">Bruttobetrag</span>
              <input inputMode="decimal" value={gross} onChange={(e) => setGross(e.target.value)} placeholder="0,00" className={`${inputCls} text-right`} />
            </label>
            <label className="flex flex-col gap-1 text-sm">
              <span className="text-xs text-ink-muted">Geldkonto</span>
              <select value={money} onChange={(e) => setMoney(e.target.value)} className={inputCls}>
                {moneyAccounts.map((a) => (
                  <option key={a.number} value={a.number}>
                    {`${a.number} ${a.name}`}
                  </option>
                ))}
              </select>
            </label>
            {showTax && (
              <label className="flex flex-col gap-1 text-sm sm:col-span-2">
                <span className="text-xs text-ink-muted">Steuerschlüssel</span>
                <select value={taxCode} onChange={(e) => setTaxCode(e.target.value)} className={inputCls}>
                  <option value="">{category?.defaultTaxCode ? `Standard der Kategorie (${category.defaultTaxCode})` : "Standard der Kategorie"}</option>
                  {taxCodesForFlow(flow).map((t) => (
                    <option key={t.code} value={t.code}>
                      {TAX_CODE_LABEL[t.code]}
                    </option>
                  ))}
                </select>
              </label>
            )}
          </>
        ) : (
          <>
            <label className="flex flex-col gap-1 text-sm">
              <span className="text-xs text-ink-muted">Sollkonto</span>
              <select value={debit} required onChange={(e) => setDebit(e.target.value)} className={inputCls}>
                <option value="" />
                {pairAccounts.map((a) => (
                  <option key={a.number} value={a.number}>
                    {`${a.number} ${a.name}`}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex flex-col gap-1 text-sm">
              <span className="text-xs text-ink-muted">Habenkonto</span>
              <select value={credit} required onChange={(e) => setCredit(e.target.value)} className={inputCls}>
                <option value="" />
                {pairAccounts.map((a) => (
                  <option key={a.number} value={a.number}>
                    {`${a.number} ${a.name}`}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex flex-col gap-1 text-sm">
              <span className="text-xs text-ink-muted">Betrag</span>
              <input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0,00" className={`${inputCls} text-right`} />
            </label>
          </>
        )}
      </div>

      <label className="flex flex-col gap-1 text-sm">
        <span className="text-xs text-ink-muted">Begründung (10 bis 500 Zeichen)</span>
        <textarea value={reason} rows={2} maxLength={500} required onChange={(e) => setReason(e.target.value)} className={inputCls} />
      </label>

      <ErrorBanner message={error ?? undefined} />
      {done && (
        <p role="status" className="text-sm text-seal">
          {done.replayed ? `Diese Buchung war schon erfasst: ${done.label}. ` : `Gebucht als ${done.label}. `}
          <Link href="/buchhaltung/journal" className="font-medium text-pen hover:underline">
            Zum Journal
          </Link>
        </p>
      )}
      <Button type="submit" variant="primary" disabled={off || reason.trim().length < 10 || text.trim() === ""}>
        {busy ? "Bucht…" : "Buchen"}
      </Button>
    </form>
  );
}
