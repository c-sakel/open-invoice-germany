"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { createPushKeyAction, disconnectPluginAction, setPluginEnabledAction } from "@/app/einstellungen/plugins/[id]/actions";
import { ErrorBanner, inputCls } from "@/components/forms/fields";
import { Button, buttonClass } from "@/components/ui/Button";
import { formatReceivedAt } from "@/components/incoming/incoming-ui";
import type { PluginClientView, PluginUiResult } from "./plugin-actions-core";

/** Download, Schlüssel und Schalter eines Plugins, das Belege von einer Browser-Erweiterung annimmt. */
export function PushPluginPanel({ view, notice }: { view: PluginClientView; notice: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [key, setKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  function run<T>(fn: () => Promise<PluginUiResult<T>>, done: (data: T) => void) {
    setError(null);
    start(async () => {
      const r = await fn();
      if (r.ok) done(r.data);
      else setError(r.error);
      router.refresh();
    });
  }

  return (
    <section className="max-w-3xl space-y-4 rounded-[var(--radius-card)] border border-rule bg-sheet p-5 text-sm">
      <h2 className="font-semibold text-ink">Erweiterung und Schlüssel</h2>
      <p className="rounded-md border border-seal/30 bg-seal/10 p-3 text-ink">{notice}</p>
      <p role="status" className={`rounded-md border p-3 font-medium ${view.enabled ? "border-ledger/30 bg-ledger/10 text-ledger" : "border-rule bg-paper text-ink-soft"}`}>
        {view.enabled ? "Belege aus der Erweiterung werden angenommen." : "Belege aus der Erweiterung werden nicht angenommen."}
      </p>
      {view.lastRunAt ? <p className="text-ink-soft">{`Letzter Beleg: ${formatReceivedAt(view.lastRunAt)}`}</p> : null}
      <ErrorBanner message={error ?? undefined} />
      {key ? (
        <label className="flex flex-col gap-1">
          <span className="font-medium text-ink-soft">Neuer Schlüssel</span>
          <input readOnly value={key} className={`${inputCls} w-full min-w-0 font-mono`} onFocus={(e) => e.currentTarget.select()} />
          <span className="text-xs text-ink-muted">Er wird nur jetzt angezeigt. Damit lassen sich nur Belege einliefern, nichts lesen oder ändern.</span>
        </label>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <a href={`/einstellungen/plugins/${view.id}/erweiterung`} className={buttonClass("secondary")}>
          Erweiterung herunterladen
        </a>
        <Button type="button" variant={view.connected ? "secondary" : "primary"} disabled={pending} onClick={() => run(() => createPushKeyAction(view.id), setKey)}>
          {view.connected ? "Neuen Schlüssel erzeugen" : "Schlüssel erzeugen"}
        </Button>
        {view.connected ? (
          <>
            <Button type="button" variant="secondary" disabled={pending} onClick={() => run(() => setPluginEnabledAction(view.id, !view.enabled), () => undefined)}>
              {view.enabled ? "Ausschalten" : "Einschalten"}
            </Button>
            <Button type="button" variant="secondary" disabled={pending} onClick={() => run(() => disconnectPluginAction(view.id), () => setKey(null))}>
              Schlüssel löschen
            </Button>
          </>
        ) : null}
      </div>
      {view.connected ? <p className="text-xs text-ink-muted">Ein neuer Schlüssel ersetzt den bisherigen sofort.</p> : null}
    </section>
  );
}
