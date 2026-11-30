"use client";

import { useState, useTransition, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { createBankRuleAction, updateBankRuleAction } from "@/app/actions/accounting-bank-settings";
import { ErrorBanner, inputCls } from "@/components/forms/fields";
import { Button } from "@/components/ui/Button";
import { newUuid } from "@/lib/uuid";
import { TAX_CODE_LABEL, parseEuroInput, taxCodesForFlow } from "../accounting-ui";
import { directionHasNoTax, type CategoryOption } from "../bank-cash-ui";

export interface BankRuleEditValues {
  id: string;
  name: string;
  priority: number;
  direction: string | null;
  textContains: string | null;
  amountMinCents: number | null;
  amountMaxCents: number | null;
  categoryKey: string;
  taxCode: string | null;
  enabled: boolean;
  /** Eine eigene IBAN bzw. Gegenkonto-IBAN ist als Bedingung hinterlegt (nicht lesbar). */
  hasAccountIban: boolean;
  hasCounterpartyIban: boolean;
}

interface Props {
  categories: readonly CategoryOption[];
  initialKey: string;
  enabled: boolean;
  /** Bestehende Regel aendern; ohne Angabe wird angelegt. */
  edit?: BankRuleEditValues;
  onDone?: () => void;
}

const centsToInput = (c: number | null): string => (c === null ? "" : (c / 100).toFixed(2).replace(".", ","));

/**
 * Formular einer Bankregel. Autobuchung gehoert nicht ins Formular: sie schaltet nur der Bestaetigungsdialog der Regelliste.
 * IBAN-Bedingungen sind nicht zurueckzulesen: leer lassen = unveraendert, Haken = Bedingung entfernen.
 */
export function BankRuleForm({ categories, initialKey, enabled, edit, onDone }: Props) {
  const router = useRouter();
  const [busy, start] = useTransition();
  const [key, setKey] = useState(initialKey);
  const [name, setName] = useState(edit?.name ?? "");
  const [priority, setPriority] = useState(String(edit?.priority ?? 100));
  const [direction, setDirection] = useState(edit?.direction ?? "");
  const [textContains, setTextContains] = useState(edit?.textContains ?? "");
  const [minAmount, setMinAmount] = useState(centsToInput(edit?.amountMinCents ?? null));
  const [maxAmount, setMaxAmount] = useState(centsToInput(edit?.amountMaxCents ?? null));
  const [accountIban, setAccountIban] = useState("");
  const [counterpartyIban, setCounterpartyIban] = useState("");
  const [dropAccountIban, setDropAccountIban] = useState(false);
  const [dropCounterpartyIban, setDropCounterpartyIban] = useState(false);
  const [categoryKey, setCategoryKey] = useState(edit?.categoryKey ?? categories[0]?.key ?? "");
  const [taxCode, setTaxCode] = useState(edit?.taxCode ?? "");
  const [active, setActive] = useState(edit?.enabled ?? true);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  const category = categories.find((c) => c.key === categoryKey);
  const showTax = category !== undefined && !directionHasNoTax(category.direction);
  const taxFlow = direction === "CRDT" ? "IN" : "OUT";

  function amountOrError(label: string, raw: string): { ok: true; value: number | null } | { ok: false } {
    if (raw.trim() === "") return { ok: true, value: null };
    const c = parseEuroInput(raw);
    if (c === null) {
      setError(`${label}: Betrag wie 12,50.`);
      return { ok: false };
    }
    return { ok: true, value: c };
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setDone(null);
    const min = amountOrError("Mindestbetrag", minAmount);
    const max = amountOrError("Höchstbetrag", maxAmount);
    if (!min.ok || !max.ok) return;
    const prio = Number(priority);
    start(async () => {
      if (edit) {
        const r = await updateBankRuleAction({
          ruleId: edit.id,
          idempotencyKey: key,
          name,
          priority: prio,
          direction: direction === "" ? null : direction,
          textContains: textContains.trim() === "" ? null : textContains,
          amountMinCents: min.value,
          amountMaxCents: max.value,
          categoryKey,
          taxCode: showTax && taxCode !== "" ? taxCode : null,
          enabled: active,
          ...(dropAccountIban ? { accountIban: null } : accountIban.trim() !== "" ? { accountIban } : {}),
          ...(dropCounterpartyIban ? { counterpartyIban: null } : counterpartyIban.trim() !== "" ? { counterpartyIban } : {}),
        });
        if (!r.ok) return setError(r.error);
        setDone(r.data.changed ? "Regel geändert." : "Keine Änderung.");
        setKey(newUuid());
        router.refresh();
        onDone?.();
        return;
      }
      const r = await createBankRuleAction({
        idempotencyKey: key,
        name,
        priority: prio,
        ...(direction !== "" ? { direction } : {}),
        ...(textContains.trim() !== "" ? { textContains } : {}),
        ...(min.value !== null ? { amountMinCents: min.value } : {}),
        ...(max.value !== null ? { amountMaxCents: max.value } : {}),
        ...(accountIban.trim() !== "" ? { accountIban } : {}),
        ...(counterpartyIban.trim() !== "" ? { counterpartyIban } : {}),
        categoryKey,
        ...(showTax && taxCode !== "" ? { taxCode } : {}),
        enabled: active,
      });
      if (!r.ok) return setError(r.error);
      setDone(r.data.replayed ? "Diese Regel war schon angelegt." : "Regel angelegt.");
      setName("");
      setTextContains("");
      setMinAmount("");
      setMaxAmount("");
      setAccountIban("");
      setCounterpartyIban("");
      setKey(newUuid());
      router.refresh();
      onDone?.();
    });
  }

  const off = busy || !enabled;

  return (
    <form onSubmit={submit} className="space-y-3" aria-label={edit ? "Regel ändern" : "Regel anlegen"}>
      <input type="hidden" name="idempotencyKey" value={key} />
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-xs text-ink-muted">Name</span>
          <input value={name} required maxLength={80} onChange={(e) => setName(e.target.value)} className={inputCls} />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-xs text-ink-muted">Priorität (1 = zuerst)</span>
          <input inputMode="numeric" value={priority} onChange={(e) => setPriority(e.target.value)} className={inputCls} />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-xs text-ink-muted">Richtung</span>
          <select value={direction} onChange={(e) => setDirection(e.target.value)} className={inputCls}>
            <option value="">Egal</option>
            <option value="DBIT">Ausgang (Belastung)</option>
            <option value="CRDT">Eingang (Gutschrift)</option>
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-xs text-ink-muted">Text enthält (Verwendungszweck oder Gegenpartei)</span>
          <input value={textContains} maxLength={100} onChange={(e) => setTextContains(e.target.value)} className={inputCls} />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-xs text-ink-muted">Betrag ab</span>
          <input inputMode="decimal" value={minAmount} onChange={(e) => setMinAmount(e.target.value)} placeholder="0,00" className={`${inputCls} text-right`} />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-xs text-ink-muted">Betrag bis</span>
          <input inputMode="decimal" value={maxAmount} onChange={(e) => setMaxAmount(e.target.value)} placeholder="0,00" className={`${inputCls} text-right`} />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-xs text-ink-muted">{edit?.hasAccountIban ? "Eigene IBAN (hinterlegt; leer = unverändert)" : "Eigene IBAN (optional)"}</span>
          <input value={accountIban} onChange={(e) => setAccountIban(e.target.value)} autoComplete="off" spellCheck={false} className={inputCls} />
          {edit?.hasAccountIban && (
            <span className="flex items-center gap-2 text-xs text-ink-soft">
              <input type="checkbox" checked={dropAccountIban} onChange={(e) => setDropAccountIban(e.target.checked)} />
              Bedingung entfernen
            </span>
          )}
        </label>
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-xs text-ink-muted">{edit?.hasCounterpartyIban ? "Gegenkonto-IBAN (hinterlegt; leer = unverändert)" : "Gegenkonto-IBAN (optional)"}</span>
          <input value={counterpartyIban} onChange={(e) => setCounterpartyIban(e.target.value)} autoComplete="off" spellCheck={false} className={inputCls} />
          {edit?.hasCounterpartyIban && (
            <span className="flex items-center gap-2 text-xs text-ink-soft">
              <input type="checkbox" checked={dropCounterpartyIban} onChange={(e) => setDropCounterpartyIban(e.target.checked)} />
              Bedingung entfernen
            </span>
          )}
        </label>
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-xs text-ink-muted">Kategorie</span>
          <select value={categoryKey} onChange={(e) => { setCategoryKey(e.target.value); setTaxCode(""); }} className={inputCls}>
            {categories.map((c) => (
              <option key={c.key} value={c.key}>
                {c.name}
              </option>
            ))}
          </select>
        </label>
        {showTax && (
          <label className="flex flex-col gap-1 text-sm">
            <span className="text-xs text-ink-muted">Steuerschlüssel</span>
            <select value={taxCode} onChange={(e) => setTaxCode(e.target.value)} className={inputCls}>
              <option value="">{category?.defaultTaxCode ? `Standard der Kategorie (${category.defaultTaxCode})` : "Standard der Kategorie"}</option>
              {taxCodesForFlow(taxFlow).map((t) => (
                <option key={t.code} value={t.code}>
                  {TAX_CODE_LABEL[t.code]}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} />
        Regel ist aktiv (macht Vorschläge)
      </label>
      <ErrorBanner message={error ?? undefined} />
      {done && (
        <p role="status" className="text-sm text-seal">
          {done}
        </p>
      )}
      <div className="flex gap-2">
        <Button type="submit" variant="primary" disabled={off || name.trim() === "" || categoryKey === ""}>
          {busy ? "Speichert…" : edit ? "Regel speichern" : "Regel anlegen"}
        </Button>
        {edit && onDone && (
          <Button variant="quiet" onClick={onDone}>
            Abbrechen
          </Button>
        )}
      </div>
    </form>
  );
}
