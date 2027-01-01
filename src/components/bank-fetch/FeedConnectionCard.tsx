"use client";

import { useRef, useState } from "react";
import { disconnectFeedAction, selectFeedAccountsAction } from "@/app/bankabgleich/verbinden/actions";
import { IfAllowed } from "@/components/auth/RoleProvider";
import { ErrorBanner } from "@/components/forms/fields";
import { Button, buttonClass } from "@/components/ui/Button";
import { ConfirmDialog, type ConfirmDialogHandle } from "@/components/ui/ConfirmDialog";
import { useAction } from "@/components/ui/use-action";
import { formatCents } from "@/lib/money";
import { formatDateTime, formatDay } from "./bank-fetch-ui";
import { ONLINE_SERVICE_URL, OnlineConnectSteps, PayPalConnectSteps } from "./ConnectBankWizard";
import type { FeedConnectionClientView } from "./feed-core";
import { FetchNowButton } from "./FetchNowButton";

/** Eine bestehende Verbindung (Kontodienst oder PayPal): Zustand je Konto, abrufen, erneut freigeben, neu anmelden, trennen. */
export function FeedConnectionCard({ connection: c }: { connection: FeedConnectionClientView }) {
  const { run, pending, note } = useAction();
  const confirm = useRef<ConfirmDialogHandle>(null);
  const [replace, setReplace] = useState(false);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set(c.accounts.filter((a) => a.selected).map((a) => a.id)));
  const changed = c.accounts.some((a) => a.selected !== selected.has(a.id));
  const expired = c.accounts.some((a) => a.selected && a.expired);

  return (
    <article aria-label={c.title} className="space-y-4 card p-4 text-sm sm:p-5">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <h3 className="font-semibold text-ink">{c.title}</h3>
          <p className="text-xs text-ink-muted">
            {c.lastSuccessAt ? `Zuletzt abgerufen ${formatDateTime(c.lastSuccessAt)}` : "Noch nicht abgerufen"}
            {c.autoEnabled ? " · jeden Tag automatisch" : " · automatischer Abruf ist aus"}
          </p>
        </div>
        <span className={`rounded-full px-2.5 py-1 text-xs font-medium ${c.ok ? "bg-ledger-tint/12 text-ledger" : "bg-stamp-tint/12 text-stamp"}`}>{c.stateText}</span>
      </header>
      {c.problem ? <p className="rounded-md bg-seal-tint/12 px-3 py-2 text-seal">{c.problem}</p> : null}
      <ul aria-label="Konten dieser Verbindung" className="divide-y divide-rule">
        {c.accounts.map((a) => (
          <li key={a.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 py-2">
            <label className="flex min-h-8 min-w-0 items-start gap-2.5">
              <IfAllowed href="/einstellungen/kontoabruf">
                <input
                  type="checkbox"
                  className="mt-0.5 size-5 shrink-0 accent-pen"
                  checked={selected.has(a.id)}
                  disabled={pending}
                  onChange={() => setSelected((s) => (s.has(a.id) ? new Set([...s].filter((x) => x !== a.id)) : new Set([...s, a.id])))}
                />
              </IfAllowed>
              <span className="min-w-0">
                <span className="font-medium text-ink">{a.name}</span> {a.ibanMasked ? <span className="text-ink-muted">{a.ibanMasked}</span> : null}
                {a.consentUntil ? (
                  <span className={`block text-xs ${a.expired ? "text-stamp" : "text-ink-muted"}`}>{a.expired ? "Freigabe abgelaufen am" : "Freigabe gilt bis"} {formatDay(a.consentUntil)}</span>
                ) : null}
              </span>
            </label>
            {a.balanceCents !== null ? <span className="tabular font-semibold text-ink">{formatCents(a.balanceCents)}</span> : null}
          </li>
        ))}
      </ul>
      {changed ? (
        <Button variant="secondary" size="sm" disabled={pending} onClick={() => run(() => selectFeedAccountsAction(c.id, [...selected]))}>
          Auswahl der Konten speichern
        </Button>
      ) : null}
      <ErrorBanner message={note && !note.ok ? note.text : undefined} />
      <div className="flex flex-wrap items-start gap-2">
        <FetchNowButton connectionId={c.id} variant={expired ? "secondary" : "primary"} />
        <IfAllowed href="/einstellungen/kontoabruf">
          {c.kind === "ONLINE" ? (
            <a href={ONLINE_SERVICE_URL} target="_blank" rel="noopener noreferrer" className={buttonClass(expired ? "primary" : "secondary")}>
              Erneut freigeben <span aria-hidden="true">↗</span>
              <span className="sr-only"> (öffnet eine neue Seite)</span>
            </a>
          ) : null}
          <Button variant="quiet" onClick={() => setReplace((v) => !v)} aria-expanded={replace}>
            Zugangsdaten erneuern
          </Button>
          <Button variant="danger-quiet" disabled={pending} onClick={() => confirm.current?.open()}>
            Trennen
          </Button>
        </IfAllowed>
      </div>
      {expired ? <p className="text-ink-soft">Gib die Bank beim Dienst erneut frei und klicke danach hier auf „Jetzt abrufen“. Die fehlenden Tage werden nachgeholt.</p> : null}
      {replace ? <div className="border-t border-rule pt-4">{c.kind === "ONLINE" ? <OnlineConnectSteps onDone={() => setReplace(false)} /> : <PayPalConnectSteps onDone={() => setReplace(false)} />}</div> : null}
      <ConfirmDialog
        ref={confirm}
        tone="danger"
        title="Verbindung trennen?"
        message="Die Zugangsdaten werden gelöscht und es kommen keine neuen Umsätze mehr. Alle bisherigen Umsätze bleiben."
        confirmLabel="Trennen"
        onConfirm={() => run(() => disconnectFeedAction(c.id))}
      />
    </article>
  );
}
