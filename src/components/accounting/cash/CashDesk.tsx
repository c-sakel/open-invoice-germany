"use client";

/**
 * Kopf des Kassenbuchs: was in der Kasse liegt und die Handgriffe. „Einnahme“ und „Ausgabe“ sind die zwei grossen Knoepfe,
 * das Formular oeffnet sich direkt darunter.
 */
import { useState } from "react";
import { IfAllowed } from "@/components/auth/RoleProvider";
import { Button } from "@/components/ui/Button";
import { formatCents } from "@/lib/money";
import { newUuid } from "@/lib/uuid";
import type { CategoryOption } from "../bank-cash-ui";
import { CashCountForm } from "./CashCountForm";
import { CashEntryForm, type ReceiptOption } from "./CashEntryForm";
import { CashTransferForm } from "./CashTransferForm";

type Mode = "IN" | "OUT" | "TO_BANK" | "FROM_BANK" | "COUNT";

const TITLES: Readonly<Record<Mode, string>> = { IN: "Einnahme", OUT: "Ausgabe", TO_BANK: "Geld zur Bank bringen", FROM_BANK: "Geld von der Bank holen", COUNT: "Kasse zählen" };

interface Props {
  cashBookId: string;
  balanceCents: number;
  /** „Zuletzt gezählt am …“ oder der Hinweis, dass noch nie gezaehlt wurde. */
  countText: string;
  categories: readonly CategoryOption[];
  today: string;
  enabled: boolean;
  receipts: readonly ReceiptOption[];
}

export function CashDesk({ cashBookId, balanceCents, countText, categories, today, enabled, receipts }: Props) {
  const [open, setOpen] = useState<{ mode: Mode; key: string } | null>(null);
  const [done, setDone] = useState<string | null>(null);

  function show(mode: Mode) {
    setDone(null);
    setOpen((o) => (o?.mode === mode ? null : { mode, key: newUuid() }));
  }
  function finish(text: string) {
    setOpen(null);
    setDone(text);
  }
  const close = () => setOpen(null);
  const shared = { cashBookId, today, enabled, onDone: finish, onCancel: close };

  return (
    <section aria-label="Kasse" className="card p-5 sm:p-6">
      <div className="grid gap-5 sm:grid-cols-[1fr_auto] sm:items-center">
        <div>
          <p className="text-sm text-ink-muted">In der Kasse</p>
          <p className={`tabular text-[2.5rem] font-bold leading-tight tracking-tight ${balanceCents < 0 ? "text-stamp" : "text-ink"}`}>{formatCents(balanceCents)}</p>
          <p className="text-sm text-ink-muted">{countText}</p>
        </div>
        {enabled ? (
          <IfAllowed>
            <div className="grid grid-cols-2 gap-3">
              {(["IN", "OUT"] as const).map((m) => (
                <Button key={m} variant={open === null || open.mode === m ? "primary" : "secondary"} aria-expanded={open?.mode === m} className="min-h-16 text-lg! sm:min-w-44" onClick={() => show(m)}>
                  <span aria-hidden="true">{m === "IN" ? "+" : "−"}</span> {TITLES[m]}
                </Button>
              ))}
            </div>
          </IfAllowed>
        ) : null}
      </div>
      {enabled ? (
        <IfAllowed>
          <div className="mt-4 flex flex-wrap gap-2 border-t border-rule pt-4">
            {(["TO_BANK", "FROM_BANK", "COUNT"] as const).map((m) => (
              <Button key={m} variant={open?.mode === m ? "tonal" : "secondary"} size="sm" className="max-sm:min-h-11" aria-expanded={open?.mode === m} onClick={() => show(m)}>
                {TITLES[m]}
              </Button>
            ))}
          </div>
        </IfAllowed>
      ) : null}
      {done ? (
        <p role="status" className="mt-4 rounded-md bg-ledger-tint/12 px-3 py-2 text-sm text-ledger">
          {done}
        </p>
      ) : null}
      {open ? (
        <div className="mt-5 space-y-4 border-t border-rule pt-5">
          <h2 className="text-lg font-semibold text-ink">{TITLES[open.mode]}</h2>
          {open.mode === "IN" || open.mode === "OUT" ? (
            <CashEntryForm key={open.key} flow={open.mode} categories={categories} receipts={receipts} initialKey={open.key} {...shared} />
          ) : open.mode === "COUNT" ? (
            <CashCountForm key={open.key} categories={categories} bookBalanceCents={balanceCents} initialKey={open.key} {...shared} />
          ) : (
            <CashTransferForm key={open.key} flow={open.mode === "TO_BANK" ? "OUT" : "IN"} initialKey={open.key} {...shared} />
          )}
        </div>
      ) : null}
    </section>
  );
}
