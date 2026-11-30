"use client";

import { useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { archiveBankRuleAction, setRuleAutoBookAction } from "@/app/actions/accounting-bank-settings";
import { ErrorBanner, inputCls } from "@/components/forms/fields";
import { Button } from "@/components/ui/Button";
import { ConfirmDialog, type ConfirmDialogHandle } from "@/components/ui/ConfirmDialog";
import { formatCents } from "@/lib/money";
import { newUuid } from "@/lib/uuid";
import { dayLabel, parseEuroInput } from "../accounting-ui";
import { AUTO_BOOK_HINT, AUTO_BOOK_MAX_LABEL, type CategoryOption } from "../bank-cash-ui";
import { BankRuleForm, type BankRuleEditValues } from "./BankRuleForm";

export interface BankRuleRowDto extends BankRuleEditValues {
  archived: boolean;
  accountIbanMasked: string | null;
  autoBook: boolean;
  autoBookMaxCents: number | null;
  /** Berliner Tag des Einschaltens der Autobuchung. */
  autoBookEnabledDay: string | null;
}

interface Props {
  rules: readonly BankRuleRowDto[];
  categories: readonly CategoryOption[];
  enabled: boolean;
}

function conditions(r: BankRuleRowDto): string[] {
  const out: string[] = [];
  if (r.direction === "DBIT") out.push("Ausgang");
  if (r.direction === "CRDT") out.push("Eingang");
  if (r.accountIbanMasked) out.push(`Konto ${r.accountIbanMasked}`);
  if (r.hasCounterpartyIban) out.push("Gegenkonto-IBAN");
  if (r.textContains) out.push(`Text enthält „${r.textContains}“`);
  if (r.amountMinCents !== null) out.push(`ab ${formatCents(r.amountMinCents)}`);
  if (r.amountMaxCents !== null) out.push(`bis ${formatCents(r.amountMaxCents)}`);
  return out;
}

function AutoBookControl({ rule, enabled }: { rule: BankRuleRowDto; enabled: boolean }) {
  const router = useRouter();
  const dialog = useRef<ConfirmDialogHandle>(null);
  const [busy, start] = useTransition();
  const [limit, setLimit] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function send(payload: { enabled: boolean; maxCents?: number; confirm: boolean }) {
    setError(null);
    start(async () => {
      const r = await setRuleAutoBookAction({ ruleId: rule.id, ...payload });
      if (!r.ok) return setError(r.error);
      dialog.current?.close();
      setConfirmed(false);
      router.refresh();
    });
  }

  function turnOn() {
    const cents = parseEuroInput(limit);
    if (cents === null || cents < 1) return setError(`Obergrenze: Betrag von 0,01 bis ${AUTO_BOOK_MAX_LABEL}.`);
    send({ enabled: true, maxCents: cents, confirm: confirmed });
  }

  return (
    <div className="space-y-1">
      {rule.autoBook ? (
        <p className="text-xs text-ink-soft">
          {`Automatische Buchung an: bis ${formatCents(rule.autoBookMaxCents ?? 0)}${rule.autoBookEnabledDay ? `, ab ${dayLabel(rule.autoBookEnabledDay)}` : ""}`}
        </p>
      ) : (
        <p className="text-xs text-ink-muted">Automatische Buchung aus</p>
      )}
      <Button variant="secondary" size="sm" disabled={!enabled || busy || rule.archived || (!rule.enabled && !rule.autoBook)} onClick={() => dialog.current?.open()}>
        {rule.autoBook ? "Automatische Buchung ändern" : "Automatische Buchung einschalten"}
      </Button>
      <ConfirmDialog
        ref={dialog}
        size="md"
        title={`Automatische Buchung der Regel „${rule.name}“`}
        message={
          <div className="space-y-3 text-sm">
            <p>{AUTO_BOOK_HINT}</p>
            <label className="flex flex-col gap-1 text-xs text-ink-muted">
              {`Obergrenze je Umsatz (höchstens ${AUTO_BOOK_MAX_LABEL})`}
              <input inputMode="decimal" value={limit} onChange={(e) => setLimit(e.target.value)} placeholder="0,00" className={`${inputCls} text-right`} />
            </label>
            <label className="flex items-start gap-2 text-xs text-ink-soft">
              <input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} className="mt-0.5" />
              <span>Ich habe verstanden: Passende Umsätze werden ohne Beleg und ohne Rückfrage gebucht.</span>
            </label>
            <ErrorBanner message={error ?? undefined} />
            {rule.autoBook && (
              <Button variant="danger-quiet" size="sm" disabled={busy} onClick={() => send({ enabled: false, confirm: true })}>
                Automatische Buchung ausschalten
              </Button>
            )}
          </div>
        }
        confirmLabel="Einschalten"
        confirmDisabled={!confirmed || limit.trim() === ""}
        busy={busy}
        onConfirm={turnOn}
      />
    </div>
  );
}

function RuleRow({ rule, categories, enabled }: { rule: BankRuleRowDto; categories: readonly CategoryOption[]; enabled: boolean }) {
  const router = useRouter();
  const archive = useRef<ConfirmDialogHandle>(null);
  const [busy, start] = useTransition();
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [formKey, setFormKey] = useState(() => newUuid());
  const categoryName = categories.find((c) => c.key === rule.categoryKey)?.name ?? rule.categoryKey;
  const conds = conditions(rule);

  function doArchive() {
    setError(null);
    start(async () => {
      const r = await archiveBankRuleAction({ ruleId: rule.id });
      if (!r.ok) return setError(r.error);
      archive.current?.close();
      router.refresh();
    });
  }

  return (
    <li className="space-y-2 rounded-[var(--radius-card)] bg-sheet p-4 shadow-[var(--shadow-card)]">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <p className="font-medium">
            {rule.name}
            {!rule.enabled && <span className="ml-1.5 rounded bg-well px-1.5 py-0.5 text-xs">inaktiv</span>}
            {rule.archived && <span className="ml-1.5 rounded bg-well px-1.5 py-0.5 text-xs">archiviert</span>}
          </p>
          <p className="text-xs text-ink-muted">{`Priorität ${rule.priority} · Kategorie ${categoryName}${rule.taxCode ? ` · ${rule.taxCode}` : ""}`}</p>
          <p className="text-sm text-ink-soft">{conds.length > 0 ? conds.join(" · ") : "Keine Bedingung"}</p>
        </div>
        {!rule.archived && (
          <div className="flex gap-2">
            <Button variant="secondary" size="sm" disabled={!enabled || busy} onClick={() => {
                if (!editing) setFormKey(newUuid());
                setEditing(!editing);
              }}>
              {editing ? "Schließen" : "Ändern"}
            </Button>
            <Button variant="danger-quiet" size="sm" disabled={!enabled || busy} onClick={() => archive.current?.open()}>
              Archivieren
            </Button>
          </div>
        )}
      </div>
      {!rule.archived && <AutoBookControl rule={rule} enabled={enabled} />}
      <ErrorBanner message={error ?? undefined} />
      {editing && <BankRuleForm key={formKey} categories={categories} initialKey={formKey} enabled={enabled} edit={rule} onDone={() => setEditing(false)} />}
      <ConfirmDialog
        ref={archive}
        title={`Regel „${rule.name}“ archivieren?`}
        message={<p>Eine archivierte Regel macht keine Vorschläge und bucht nicht mehr. Das Trefferprotokoll bleibt erhalten.</p>}
        confirmLabel="Archivieren"
        tone="danger"
        busy={busy}
        onConfirm={doArchive}
      />
    </li>
  );
}

/** Regelliste: ändern, archivieren, Autobuchung je Regel (Standard aus; Einschalten nur mit Obergrenze und Bestätigung). */
export function BankRuleTable({ rules, categories, enabled }: Props) {
  if (rules.length === 0) return <p className="rounded-[var(--radius-card)] bg-well px-4 py-3 text-sm text-ink-soft">Es gibt noch keine Regeln.</p>;
  return (
    <ul className="space-y-3">
      {rules.map((r) => (
        <RuleRow key={r.id} rule={r} categories={categories} enabled={enabled} />
      ))}
    </ul>
  );
}
