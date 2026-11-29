"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import {
  disableExtractionAction,
  enableExtractionAction,
  saveExtractionSettingsAction,
  testExtractionConnectionAction,
} from "@/app/einstellungen/auslesen/actions";
import { inputCls, ErrorBanner } from "@/components/forms/fields";
import { Button } from "@/components/ui/Button";
import type { ExtractionClientView } from "./extraction-actions-core";
import { ENDPOINT_HINT, HOST_NOT_ALLOWED_NOTICE, PRIVACY_FALLBACK_HOST, privacyText } from "./extraction-ui";

function dateText(iso: string | null): string {
  return iso === null ? "noch nie" : new Date(iso).toLocaleString("de-DE", { timeZone: "Europe/Berlin" });
}

/** Einstellungen der Belegauslesung. Der Schlüssel wird nie vorbelegt und nie zurückgegeben. */
export function ExtractionSettingsForm({ initial }: { initial: ExtractionClientView }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [view, setView] = useState(initial);
  const [endpointUrl, setEndpointUrl] = useState(initial.endpointUrl);
  const [model, setModel] = useState(initial.model);
  const [apiKey, setApiKey] = useState("");
  const [removeKey, setRemoveKey] = useState(false);
  const [dailyLimit, setDailyLimit] = useState(String(initial.dailyLimit));
  const [maxPages, setMaxPages] = useState(String(initial.maxPages));
  const [autoExtract, setAutoExtract] = useState(initial.autoExtract);
  const [privacy, setPrivacy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);

  function run(fn: () => Promise<void>) {
    setError(null);
    setInfo(null);
    start(async () => {
      await fn();
      router.refresh();
    });
  }

  function submit(e: React.FormEvent) {
    e.preventDefault();
    const payload = {
      endpointUrl: endpointUrl.trim(),
      model,
      ...(removeKey ? { apiKey: "" } : apiKey === "" ? {} : { apiKey }),
      dailyLimit: Number(dailyLimit),
      maxPages: Number(maxPages),
      autoExtract,
    };
    run(async () => {
      const r = await saveExtractionSettingsAction(payload);
      if (!r.ok) {
        setError(r.error);
        return;
      }
      setView(r.data);
      setApiKey("");
      setRemoveKey(false);
      setPrivacy(false);
      setInfo("Einstellungen gespeichert. Bei geändertem Endpunkt, Modell oder Schlüssel ist die Auslesung ausgeschaltet und muss neu getestet werden.");
    });
  }

  function test() {
    run(async () => {
      const r = await testExtractionConnectionAction();
      if (!r.ok) {
        setError(r.error);
        return;
      }
      setView(r.data.view);
      if (r.data.ok) setInfo("Verbindung erfolgreich.");
      else setError(r.data.message ?? "Verbindungstest fehlgeschlagen.");
    });
  }

  function enable() {
    run(async () => {
      const r = await enableExtractionAction({ privacyAccepted: privacy });
      if (!r.ok) {
        setError(r.error);
        return;
      }
      setView(r.data);
      setPrivacy(false);
      setInfo("Die Auslesung ist eingeschaltet.");
    });
  }

  function disable() {
    run(async () => {
      const r = await disableExtractionAction();
      if (!r.ok) {
        setError(r.error);
        return;
      }
      setView(r.data);
      setInfo("Die Auslesung ist ausgeschaltet.");
    });
  }

  const host = view.endpointHost ?? PRIVACY_FALLBACK_HOST;
  const stateText = view.enabled ? "eingeschaltet" : view.hostNotAllowed ? "eingeschaltet, aber Server nicht freigegeben" : "ausgeschaltet";

  return (
    <div className="space-y-6">
      <p role="note" className="max-w-3xl rounded-md border border-seal/30 bg-seal/10 p-3 text-sm text-ink">
        Datenschutz: Zum Auslesen werden Belege (Text oder Seitenbilder) an den eingetragenen Endpunkt übertragen. Das ist nur mit geklärter Auftragsverarbeitung zulässig. Der Verbindungstest sendet nur einen erfundenen Musterbeleg.
      </p>

      {view.hostNotAllowed ? (
        <p role="alert" className="max-w-3xl rounded-md border border-stamp/30 bg-stamp/10 p-3 text-sm text-stamp">
          {HOST_NOT_ALLOWED_NOTICE}
        </p>
      ) : null}

      <section aria-label="Status" className="max-w-3xl rounded-[var(--radius-card)] border border-rule bg-sheet p-5 text-sm">
        <h2 className="font-semibold text-ink">Status</h2>
        <dl className="mt-2 grid gap-1 sm:grid-cols-[14rem_1fr]">
          <dt className="text-ink-muted">Auslesung</dt>
          <dd>{stateText}</dd>
          <dt className="text-ink-muted">Heute genutzt</dt>
          <dd>
            {view.usedToday} / {view.dailyLimit}
          </dd>
          <dt className="text-ink-muted">Schlüssel</dt>
          <dd>{view.keySet ? "gesetzt" : "nicht gesetzt"}</dd>
          <dt className="text-ink-muted">Letzter Test</dt>
          <dd>
            {view.lastTestOk === null ? "noch nie" : `${view.lastTestOk ? "erfolgreich" : "fehlgeschlagen"} (${dateText(view.lastTestAt)})`}
          </dd>
        </dl>
      </section>

      <ErrorBanner message={error ?? undefined} />
      {info ? <p className="text-sm text-ledger">{info}</p> : null}

      <form onSubmit={submit} className="space-y-6">
        <section className="space-y-4 rounded-[var(--radius-card)] border border-rule bg-sheet p-5">
          <h2 className="font-semibold text-ink">Auslesedienst</h2>
          <label className="flex min-w-0 flex-col gap-1 text-sm">
            <span className="font-medium text-ink-soft">Endpunkt (URL)</span>
            <input className={`${inputCls} w-full min-w-0`} value={endpointUrl} maxLength={300} autoComplete="off" placeholder="https://dienst.example/v1" onChange={(e) => setEndpointUrl(e.target.value)} />
            <span className="text-xs text-ink-muted">{ENDPOINT_HINT}</span>
          </label>
          <div className="grid gap-4 sm:grid-cols-2">
            <label className="flex min-w-0 flex-col gap-1 text-sm">
              <span className="font-medium text-ink-soft">Modell</span>
              <input className={`${inputCls} w-full min-w-0`} value={model} maxLength={100} autoComplete="off" onChange={(e) => setModel(e.target.value)} />
            </label>
            <label className="flex min-w-0 flex-col gap-1 text-sm">
              <span className="font-medium text-ink-soft">Schlüssel {view.keySet ? "(gesetzt)" : ""}</span>
              <input
                type="password"
                className={`${inputCls} w-full min-w-0`}
                value={apiKey}
                maxLength={500}
                autoComplete="new-password"
                disabled={removeKey}
                placeholder={view.keySet ? "gesetzt – zum Ändern neuen Wert eingeben" : "optional"}
                onChange={(e) => setApiKey(e.target.value)}
              />
              {view.keySet ? (
                <span className="flex items-center gap-2 text-xs text-ink-muted">
                  <input id="remove-key" type="checkbox" checked={removeKey} onChange={(e) => setRemoveKey(e.target.checked)} />
                  <label htmlFor="remove-key">Schlüssel entfernen</label>
                </span>
              ) : null}
            </label>
            <label className="flex min-w-0 flex-col gap-1 text-sm">
              <span className="font-medium text-ink-soft">Tageslimit (Auslesungen)</span>
              <input type="number" min={1} className={`${inputCls} w-full min-w-0`} value={dailyLimit} onChange={(e) => setDailyLimit(e.target.value)} />
            </label>
            <label className="flex min-w-0 flex-col gap-1 text-sm">
              <span className="font-medium text-ink-soft">Seiten je Beleg (1 bis 5)</span>
              <input type="number" min={1} max={5} className={`${inputCls} w-full min-w-0`} value={maxPages} onChange={(e) => setMaxPages(e.target.value)} />
            </label>
          </div>
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" className="mt-1 h-4 w-4" checked={autoExtract} onChange={(e) => setAutoExtract(e.target.checked)} />
            <span className="font-medium text-ink-soft">Neue Belege automatisch auslesen</span>
          </label>
          <Button type="submit" variant="primary" disabled={pending}>
            Speichern
          </Button>
        </section>
      </form>

      <section className="max-w-3xl space-y-3 rounded-[var(--radius-card)] border border-rule bg-sheet p-5 text-sm">
        <h2 className="font-semibold text-ink">Verbindung und Einschalten</h2>
        <div className="flex flex-wrap gap-2">
          <Button variant="secondary" disabled={pending || view.endpointUrl === ""} onClick={test}>
            Verbindung testen
          </Button>
          {view.enabled || view.hostNotAllowed ? (
            <Button variant="secondary" disabled={pending} onClick={disable}>
              Ausschalten
            </Button>
          ) : null}
        </div>
        {!view.enabled && !view.hostNotAllowed ? (
          <>
            <label className="flex items-start gap-2">
              <input type="checkbox" className="mt-1 h-4 w-4" checked={privacy} disabled={!view.canEnable} onChange={(e) => setPrivacy(e.target.checked)} />
              <span>{privacyText(host)}</span>
            </label>
            <Button variant="primary" disabled={pending || !view.canEnable || !privacy} onClick={enable}>
              Einschalten
            </Button>
            {!view.canEnable ? <p className="text-xs text-ink-muted">Einschalten ist erst nach erfolgreichem Verbindungstest möglich.</p> : null}
          </>
        ) : null}
      </section>
    </div>
  );
}
