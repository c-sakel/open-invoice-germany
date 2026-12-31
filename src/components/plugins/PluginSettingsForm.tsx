"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import {
  connectPluginAction,
  disconnectPluginAction,
  fetchPluginNowAction,
  registerPluginAction,
  savePluginAction,
  setPluginEnabledAction,
  testPluginAction,
} from "@/app/einstellungen/plugins/[id]/actions";
import { ErrorBanner, inputCls } from "@/components/forms/fields";
import { Button } from "@/components/ui/Button";
import { formatReceivedAt } from "@/components/incoming/incoming-ui";
import type { PluginClientView } from "./plugin-actions-core";
import { pluginErrorText } from "./plugin-ui";

export interface PluginFieldView {
  key: string;
  label: string;
  type: "text" | "secret" | "select";
  required: boolean;
  maxLength: number;
  options: { value: string; label: string }[];
  help: string | null;
}

/** Zugangsdaten, Anmeldung und Schalter eines Plugins. Geheimnisse werden nie vorbefüllt und nie zurückgegeben. */
export function PluginSettingsForm({ initial, fields, sinceLabel, sinceHelp }: { initial: PluginClientView; fields: PluginFieldView[]; sinceLabel: string; sinceHelp: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [values, setValues] = useState<Record<string, string>>(initial.values);
  const [fetchSince, setFetchSince] = useState(initial.fetchSince ?? "");
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const view = initial;
  const source = view.kind === "SOURCE";
  const noun = source ? "Der Abruf" : "Die Weiterleitung";
  const secretKeys = fields.filter((f) => f.type === "secret").map((f) => f.key);

  function run<T>(fn: () => Promise<{ ok: true; data: T } | { ok: false; error: string }>, done: (data: T) => string | null) {
    setError(null);
    setInfo(null);
    start(async () => {
      const r = await fn();
      if (r.ok) setInfo(done(r.data));
      else setError(r.error);
      router.refresh();
    });
  }

  function submit(e: React.FormEvent) {
    e.preventDefault();
    run(
      () => savePluginAction(view.id, { values, fetchSince: fetchSince === "" ? null : fetchSince }),
      () => {
        setValues((v) => Object.fromEntries(Object.entries(v).filter(([k]) => !secretKeys.includes(k))));
        return "Einstellungen gespeichert.";
      },
    );
  }

  function toggle(enabled: boolean) {
    run(
      () => setPluginEnabledAction(view.id, enabled),
      (v) => {
        setFetchSince(v.fetchSince ?? "");
        return `${noun} ist ${enabled ? "eingeschaltet" : "ausgeschaltet"}.`;
      },
    );
  }

  return (
    <div className="space-y-6">
      <section aria-label="Status" className="max-w-3xl space-y-2 rounded-[var(--radius-card)] border border-rule bg-sheet p-5 text-sm">
        <h2 className="font-semibold text-ink">Status</h2>
        <p role="status" className={`rounded-md border p-3 font-medium ${view.enabled ? "border-ledger/30 bg-ledger/10 text-ledger" : "border-rule bg-paper text-ink-soft"}`}>
          {`${noun} ist ${view.enabled ? "eingeschaltet" : "ausgeschaltet"}.`}
        </p>
        <dl className="grid gap-x-6 gap-y-1 sm:grid-cols-[max-content_1fr]">
          {source ? (
            <>
              <dt className="text-ink-muted">{view.usesApiToken ? "Zugang" : "Konto"}</dt>
              <dd>{view.usesApiToken ? (view.connected ? "getestet" : "nicht getestet") : view.connected ? "verbunden" : "nicht verbunden"}</dd>
            </>
          ) : null}
          <dt className="text-ink-muted">Letzter Lauf</dt>
          <dd className="min-w-0 [overflow-wrap:anywhere]">
            {view.lastRunAt === null ? "noch nicht erfolgt" : `${formatReceivedAt(view.lastRunAt)}: ${view.lastRunError === null ? `${view.lastRunFetched} ${source ? "neue Beleg(e)" : "Beleg(e) gesendet"}` : pluginErrorText(view.lastRunError)}`}
          </dd>
        </dl>
      </section>

      <ErrorBanner message={error ?? undefined} />
      {info ? (
        <p role="status" className="text-sm text-ledger">
          {info}
        </p>
      ) : null}

      <form onSubmit={submit} className="max-w-3xl space-y-4 rounded-[var(--radius-card)] border border-rule bg-sheet p-5">
        <h2 className="font-semibold text-ink">Zugangsdaten</h2>
        <div className="grid gap-4 sm:grid-cols-2">
          {fields.map((f) => {
            const stored = view.storedSecrets.includes(f.key);
            const set = (value: string) => setValues((v) => ({ ...v, [f.key]: value }));
            return (
              <label key={f.key} className="flex min-w-0 flex-col gap-1 text-sm">
                <span className="font-medium text-ink-soft">{f.label}</span>
                {f.type === "select" ? (
                  <select className={`${inputCls} w-full min-w-0`} value={values[f.key] ?? ""} onChange={(e) => set(e.target.value)}>
                    {f.options.map((o) => (
                      <option key={o.value} value={o.value}>
                        {o.label}
                      </option>
                    ))}
                  </select>
                ) : (
                  <input
                    className={`${inputCls} w-full min-w-0`}
                    type={f.type === "secret" ? "password" : "text"}
                    value={values[f.key] ?? ""}
                    maxLength={f.maxLength}
                    autoComplete="off"
                    spellCheck={false}
                    placeholder={stored ? "unverändert lassen" : ""}
                    onChange={(e) => set(e.target.value)}
                  />
                )}
                {f.type === "secret" ? <span className="text-xs text-ink-muted">{stored ? "Hinterlegt." : "Noch nicht hinterlegt."}</span> : null}
                {f.help ? <span className="text-xs text-ink-muted">{f.help}</span> : null}
              </label>
            );
          })}
          <label className="flex min-w-0 flex-col gap-1 text-sm">
            <span className="font-medium text-ink-soft">{sinceLabel}</span>
            <input className={`${inputCls} w-full min-w-0`} type="date" value={fetchSince} onChange={(e) => setFetchSince(e.target.value)} />
            <span className="text-xs text-ink-muted">{sinceHelp}</span>
          </label>
        </div>
        <Button type="submit" variant="primary" disabled={pending}>
          {pending ? "Bitte warten …" : "Speichern"}
        </Button>
      </form>

      <section className="max-w-3xl space-y-3 rounded-[var(--radius-card)] border border-rule bg-sheet p-5">
        <h2 className="font-semibold text-ink">{view.usesApiToken ? "Testen, einschalten, abrufen" : source ? "Verbinden, einschalten, abrufen" : "Einschalten, weiterleiten"}</h2>
        <p className="text-xs text-ink-muted">{view.usesApiToken ? "Ändern sich die Zugangsdaten, muss die Verbindung neu getestet werden. „Trennen“ löscht auch das gespeicherte Token." : source ? "Ändern sich die Zugangsdaten, muss das Konto neu verbunden werden." : "Ändert sich die Adresse, muss die Weiterleitung neu eingeschaltet werden."}</p>
        <div className="flex flex-wrap gap-2">
          {view.registerLabel ? (
            <Button type="button" variant="secondary" disabled={pending || !view.configured} onClick={() => run(() => registerPluginAction(view.id), () => "Die Anwendung ist registriert.")}>
              {view.registered ? `${view.registerLabel} (erledigt)` : view.registerLabel}
            </Button>
          ) : null}
          {view.usesApiToken ? (
            <Button type="button" variant="secondary" disabled={pending || !view.configured} onClick={() => run(() => testPluginAction(view.id), () => "Die Verbindung funktioniert. Der Abruf kann eingeschaltet werden.")}>
              Verbindung testen
            </Button>
          ) : null}
          {source && !view.usesApiToken ? (
            <Button
              type="button"
              variant="secondary"
              disabled={pending || !view.configured}
              onClick={() =>
                run(
                  () => connectPluginAction(view.id),
                  (d) => {
                    window.location.assign(d.url);
                    return null;
                  },
                )
              }
            >
              {view.connected ? "Neu verbinden" : "Mit Konto verbinden"}
            </Button>
          ) : null}
          {view.enabled ? (
            <Button type="button" variant="secondary" disabled={pending} onClick={() => toggle(false)}>
              Ausschalten
            </Button>
          ) : (
            <Button type="button" variant="primary" disabled={pending || !view.connected} onClick={() => toggle(true)}>
              Einschalten
            </Button>
          )}
          <Button type="button" variant="secondary" disabled={pending || !view.enabled} onClick={() => run(() => fetchPluginNowAction(view.id), (text) => text)}>
            {source ? "Jetzt abrufen" : "Jetzt weiterleiten"}
          </Button>
          {source && view.connected ? (
            <Button type="button" variant="secondary" disabled={pending} onClick={() => run(() => disconnectPluginAction(view.id), () => "Die Verbindung ist getrennt.")}>
              Trennen
            </Button>
          ) : null}
        </div>
      </section>
    </div>
  );
}
