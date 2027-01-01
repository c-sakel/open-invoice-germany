"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { startRegistration, WebAuthnError, type PublicKeyCredentialCreationOptionsJSON } from "@simplewebauthn/browser";
import { Button } from "@/components/ui/Button";
import type { PasskeyListItem } from "@/domain/auth/passkeys";

const day = (iso: string): string => new Date(iso).toLocaleDateString("de-DE", { timeZone: "Europe/Berlin" });
const input = "rounded-md border border-rule-strong px-3 py-2 text-sm";

async function send<T>(url: string, method: "POST" | "DELETE", body: unknown): Promise<T> {
  const res = await fetch(url, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const j = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(j.error ?? "Das hat nicht geklappt. Versuch es noch einmal.");
  return j;
}

function messageOf(e: unknown): string {
  if (e instanceof WebAuthnError && e.code === "ERROR_AUTHENTICATOR_PREVIOUSLY_REGISTERED") return "Auf diesem Gerät gibt es schon einen Passkey für dein Konto.";
  if (e instanceof Error && (e.name === "NotAllowedError" || e.name === "AbortError")) return "Abgebrochen. Es wurde kein Passkey gespeichert.";
  return e instanceof Error && !(e instanceof WebAuthnError) ? e.message : "Dieses Gerät konnte keinen Passkey anlegen.";
}

/** Passkeys des eigenen Kontos: ansehen, hinzufügen, entfernen. */
export function PasskeySettings({ passkeys, available, totpEnabled }: { passkeys: PasskeyListItem[]; available: boolean; totpEnabled: boolean }) {
  const router = useRouter();
  const [adding, setAdding] = useState(false);
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function run(job: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await job();
      router.refresh();
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setBusy(false);
    }
  }

  const add = (e: React.FormEvent) => {
    e.preventDefault();
    return run(async () => {
      const optionsJSON = await send<PublicKeyCredentialCreationOptionsJSON>("/api/account/passkeys/options", "POST", { password, ...(totpEnabled ? { code } : {}) });
      // Passwort und Code sind jetzt verbraucht; bei einem Abbruch am Gerät beginnt es von vorn.
      setPassword("");
      setCode("");
      const response = await startRegistration({ optionsJSON });
      await send("/api/account/passkeys", "POST", { response });
      setAdding(false);
    });
  };

  return (
    <div className="max-w-2xl space-y-3">
      <p className="text-sm text-ink-soft">Mit einem Passkey meldest du dich per Fingerabdruck, Gesicht oder Geräte-PIN an, ohne Passwort und Code.</p>
      {error && <p role="alert" className="rounded-md bg-stamp-tint/12 p-2 text-sm text-stamp">{error}</p>}
      {passkeys.length > 0 && (
        <ul className="divide-y divide-rule card">
          {passkeys.map((p) => (
            <li key={p.id} className="flex items-center justify-between gap-4 px-5 py-3">
              <div>
                <p className="text-sm font-medium text-ink">{p.name}</p>
                <p className="text-xs text-ink-muted">Hinzugefügt am {day(p.createdAt)}, {p.lastUsedAt ? `zuletzt benutzt am ${day(p.lastUsedAt)}` : "noch nicht benutzt"}</p>
              </div>
              <Button variant="danger-quiet" size="sm" disabled={busy} aria-label={`Passkey ${p.name} entfernen`} onClick={() => run(async () => void (await send("/api/account/passkeys", "DELETE", { id: p.id })))}>
                Entfernen
              </Button>
            </li>
          ))}
        </ul>
      )}
      {!available ? (
        <p className="text-sm text-ink-muted">Passkeys brauchen eine feste Adresse mit https. Trage sie auf dem Server als APP_BASE_URL ein.</p>
      ) : adding ? (
        <form onSubmit={add} className="max-w-md space-y-3 card p-5">
          <label className="flex flex-col gap-1 text-sm">
            <span className="font-medium text-ink-soft">Dein Passwort</span>
            <input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} className={input} required autoFocus />
          </label>
          {totpEnabled && (
            <label className="flex flex-col gap-1 text-sm">
              <span className="font-medium text-ink-soft">Code aus der App oder Wiederherstellungscode</span>
              <input type="text" autoComplete="one-time-code" value={code} onChange={(e) => setCode(e.target.value)} className={input} required />
            </label>
          )}
          <div className="flex gap-2">
            <Button variant="primary" type="submit" disabled={busy}>{busy ? "…" : "Weiter zum Gerät"}</Button>
            <Button variant="quiet" disabled={busy} onClick={() => setAdding(false)}>Abbrechen</Button>
          </div>
        </form>
      ) : (
        <Button variant={passkeys.length ? "secondary" : "primary"} onClick={() => setAdding(true)}>Passkey hinzufügen</Button>
      )}
    </div>
  );
}
