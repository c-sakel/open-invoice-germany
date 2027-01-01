"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { buttonClass } from "@/components/ui/Button";

interface Props {
  allTypes: [string, string][]; // [key, label]
  /** Pflicht-Alarme (Phase 16a): immer aktiv, nicht abwaehlbar. */
  mandatoryTypes: string[];
  initial: { enabledTypes: string[]; emailDigest: boolean; alarmEmail: boolean };
}

/** Task 4: Einstellungen -> Benachrichtigungen — welche Typen erzeugen In-App-
 *  Benachrichtigungen, optional taeglicher E-Mail-Digest. */
export function NotificationSettingsForm({ allTypes, mandatoryTypes, initial }: Props) {
  const router = useRouter();
  const [enabled, setEnabled] = useState<Set<string>>(new Set(initial.enabledTypes));
  const [emailDigest, setEmailDigest] = useState(initial.emailDigest);
  const [alarmEmail, setAlarmEmail] = useState(initial.alarmEmail);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function toggle(key: string) {
    setEnabled((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
    setSaved(false);
  }

  async function save() {
    setBusy(true);
    setError(null);
    const res = await fetch("/api/notification-settings", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ enabledTypes: Array.from(enabled), emailDigest, alarmEmail }),
    });
    setBusy(false);
    if (!res.ok) {
      const j = (await res.json().catch(() => ({}))) as { error?: string };
      setError(j.error ?? "Speichern fehlgeschlagen.");
      return;
    }
    setSaved(true);
    router.refresh();
  }

  return (
    <div className="space-y-4 card p-5">
      <div className="grid gap-x-6 gap-y-2.5 lg:grid-cols-2">
        {allTypes.map(([key, label]) => {
          const mandatory = mandatoryTypes.includes(key);
          const disabled = mandatory;
          return (
            <label key={key} className={`flex items-center gap-2 text-sm ${disabled && !mandatory ? "text-ink-muted" : "text-ink-soft"}`}>
              <input
                type="checkbox"
                checked={mandatory || enabled.has(key)}
                onChange={() => toggle(key)}
                disabled={disabled}
                className="h-4 w-4 rounded border-rule-strong"
              />
              {label}
              {mandatory && <span className="text-xs text-ink-muted">(immer an)</span>}
              {key === "EMAIL_BOUNCED" && <span className="text-xs text-ink-muted">(wenn die Fehlermeldung im abgerufenen Postfach ankommt)</span>}
            </label>
          );
        })}
      </div>
      <label className="flex items-center gap-2 border-t border-rule pt-4 text-sm text-ink-soft">
        <input
          type="checkbox"
          checked={emailDigest}
          onChange={(e) => {
            setEmailDigest(e.target.checked);
            setSaved(false);
          }}
          className="h-4 w-4 rounded border-rule-strong"
        />
        Einmal am Tag eine Zusammenfassung per E-Mail
      </label>
      <div className="space-y-1">
        <label className="flex items-center gap-2 text-sm text-ink-soft">
          <input
            type="checkbox"
            checked={alarmEmail}
            onChange={(e) => {
              setAlarmEmail(e.target.checked);
              setSaved(false);
            }}
            className="h-4 w-4 rounded border-rule-strong"
          />
          Alarme sofort per E-Mail
        </label>
        <p className="pl-6 text-xs text-ink-muted">Empfänger ist die E-Mail-Adresse der Firma (sonst die Absenderadresse). Höchstens eine Mail pro Stunde.</p>
      </div>
      <div className="flex items-center gap-3">
        <button type="button" onClick={() => void save()} disabled={busy} className={buttonClass("primary")}>
          {busy ? "Speichert…" : "Speichern"}
        </button>
        {saved && <span className="text-xs text-ledger">Gespeichert.</span>}
        {error && <span className="text-xs text-stamp">{error}</span>}
      </div>
    </div>
  );
}
