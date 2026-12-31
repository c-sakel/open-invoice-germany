"use client";

import { useMayEdit } from "@/components/auth/RoleProvider";
import Link from "next/link";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { bookSureAction, setCategoryAction } from "@/app/eingang/bulk-actions";
import { CategoryPicker } from "@/components/accounting/CategoryPicker";
import { RowPaymentDialog } from "@/components/list/RowPaymentDialog";
import { SelectionBar } from "@/components/list/SelectionBar";
import { Button } from "@/components/ui/Button";
import type { BulkItemDto } from "./incoming-bulk-core";
import type { BookingChoices, UiResult } from "./incoming-accounting-core";
import { IncomingPaidForm } from "./IncomingPaidForm";

/** Auswahllisten der Leiste; ohne Kategorien ist die Buchhaltung aus. */
export interface BulkOptions extends BookingChoices {
  today: string;
  /** Konto der letzten Zahlung von Hand. */
  lastAccount?: number | null;
}

const NO_ANSWER = "Keine Antwort vom Server. Bitte in der Liste nachsehen, was erledigt ist.";

/** Aktionen fuer die ausgewaehlten Belege, am unteren Rand; danach das Ergebnis je Beleg. */
export function IncomingBulkBar({ options }: { options: BulkOptions }) {
  const mayEdit = useMayEdit();
  const router = useRouter();
  const [dialog, setDialog] = useState<"category" | "paid" | null>(null);
  const [category, setCategory] = useState("");
  const [busy, setBusy] = useState(false);
  const [items, setItems] = useState<BulkItemDto[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const accounting = options.categories.length > 0;

  function finish(done: BulkItemDto[], clear: () => void) {
    setItems(done);
    setDialog(null);
    clear();
    router.refresh();
  }

  async function run(action: () => Promise<UiResult<BulkItemDto[]>>, clear: () => void) {
    if (busy) return;
    setBusy(true);
    setError(null);
    setItems(null);
    try {
      const r = await action();
      if (r.ok) finish(r.data, clear);
      else setError(r.error);
    } catch {
      setError(NO_ANSWER);
    } finally {
      setBusy(false);
    }
  }

  const ok = items?.filter((i) => i.ok) ?? [];
  const open = items?.filter((i) => !i.ok) ?? [];
  if (!mayEdit) return null;
  return (
    <div className="sticky bottom-[calc(var(--bottom-nav)+0.5rem)] z-10 space-y-2">
      {items ? (
        <section aria-label="Ergebnis" className="max-h-[45dvh] space-y-2 overflow-y-auto rounded-[var(--radius-card)] border border-rule-strong bg-sheet p-3 text-sm shadow-lg">
          <div className="flex items-start justify-between gap-3">
            <p role="status" className="font-medium text-ink">
              {ok.length} von {items.length} erledigt{open.length > 0 ? `, ${open.length} übersprungen` : ""}
            </p>
            <Button variant="quiet" size="sm" onClick={() => setItems(null)}>
              Schließen
            </Button>
          </div>
          <ul className="space-y-1">
            {[...open, ...ok].map((i) => (
              <li key={i.id} className="[overflow-wrap:anywhere]">
                <span aria-hidden="true" className={i.ok ? "text-ledger" : "text-seal"}>
                  {i.ok ? "✓" : "–"}{" "}
                </span>
                <Link href={`/eingang/${i.id}`} className="font-medium text-ink underline">
                  {i.label}
                </Link>
                : {i.text}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      <SelectionBar noun={["Beleg", "Belege"]}>
        {(sel, clear) => (
          <span className="flex flex-wrap items-center gap-2">
            {accounting ? (
              <>
                <Button variant="primary" className="min-h-11" disabled={busy} onClick={() => void run(() => bookSureAction(sel), clear)}>
                  {busy ? "Läuft …" : "Sichere buchen"}
                </Button>
                <Button variant="secondary" className="min-h-11" disabled={busy} onClick={() => setDialog("category")}>
                  Kategorie setzen
                </Button>
              </>
            ) : null}
            <Button variant="secondary" className="min-h-11" disabled={busy} onClick={() => setDialog("paid")}>
              Als bezahlt markieren
            </Button>
            {error ? (
              <span role="alert" className="w-full text-stamp">
                {error}
              </span>
            ) : null}
            <RowPaymentDialog open={dialog === "category"} onClose={() => setDialog(null)} title={sel.length === 1 ? "Kategorie setzen" : `Kategorie für ${sel.length} Belege`}>
              <div className="space-y-4">
                <CategoryPicker label="Kategorie" value={category} categories={options.categories} disabled={busy} onChange={setCategory} />
                <p className="text-ink-muted">Schon gebuchte Belege bleiben unverändert.</p>
                <Button variant="primary" className="min-h-11 w-full" disabled={busy || category === ""} onClick={() => void run(() => setCategoryAction(sel, category), clear)}>
                  {busy ? "Wird gespeichert …" : "Übernehmen"}
                </Button>
              </div>
            </RowPaymentDialog>
            <RowPaymentDialog open={dialog === "paid"} onClose={() => setDialog(null)} title="Als bezahlt markieren">
              {dialog === "paid" ? <IncomingPaidForm ids={sel} today={options.today} accounts={options.moneyAccounts} lastAccount={options.lastAccount} onDone={(r) => finish(r, clear)} /> : null}
            </RowPaymentDialog>
          </span>
        )}
      </SelectionBar>
    </div>
  );
}
