"use client";

import { useState } from "react";
import Link from "next/link";

/** Einladung annehmen: eigenes Passwort festlegen, danach normal anmelden. */
export function InvitationForm({ token, email, roleLabel, totpRequired }: { token: string; email: string; roleLabel: string; totpRequired: boolean }) {
  const [newPassword, setNewPassword] = useState("");
  const [newPasswordRepeat, setNewPasswordRepeat] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const res = await fetch("/api/auth/invitation", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token, newPassword, newPasswordRepeat }),
    }).catch(() => null);
    setBusy(false);
    if (!res?.ok) {
      const j = (await res?.json().catch(() => null)) as { error?: string } | null | undefined;
      setError(j?.error ?? "Das hat nicht geklappt. Bitte noch einmal versuchen.");
      return;
    }
    setNewPassword("");
    setNewPasswordRepeat("");
    setDone(true);
  }

  const input = "rounded-md border border-rule-strong px-3 py-2 text-sm focus:border-pen";
  return (
    <div className="mx-auto max-w-sm">
      <div className="mb-6 text-center">
        <h1 className="text-[26px] font-semibold leading-tight tracking-tight">Willkommen</h1>
        <p className="mt-1 text-sm break-words text-ink-muted">
          Zugang für {email}, Rolle: {roleLabel}
        </p>
      </div>
      <form onSubmit={submit} className="space-y-4 rounded-[var(--radius-card)] bg-sheet p-6 shadow-[var(--shadow-card)]">
        {error && <div role="alert" className="rounded-md border border-stamp/30 bg-stamp/10 p-3 text-sm text-stamp">{error}</div>}
        {done ? (
          <>
            <div role="status" className="rounded-md border border-rule-strong p-3 text-sm">
              Dein Zugang ist fertig. Melde dich jetzt mit deiner E-Mail-Adresse und dem neuen Passwort an.
            </div>
            <p className="text-center text-sm">
              <Link href="/login" className="text-pen hover:underline">
                Zur Anmeldung
              </Link>
            </p>
          </>
        ) : (
          <>
            <input type="email" autoComplete="username" value={email} readOnly hidden />
            <label className="flex flex-col gap-1 text-sm">
              <span className="font-medium text-ink-soft">Dein Passwort (mind. 10 Zeichen)</span>
              <input className={input} type="password" autoComplete="new-password" minLength={10} value={newPassword} onChange={(e) => setNewPassword(e.target.value)} required />
            </label>
            <label className="flex flex-col gap-1 text-sm">
              <span className="font-medium text-ink-soft">Wiederholung</span>
              <input className={input} type="password" autoComplete="new-password" value={newPasswordRepeat} onChange={(e) => setNewPasswordRepeat(e.target.value)} required />
            </label>
            {totpRequired && <p className="text-xs text-ink-muted">Nach der ersten Anmeldung richtest du noch die Zwei-Faktor-Anmeldung ein.</p>}
            <button type="submit" disabled={busy} className="w-full rounded-md bg-pen px-4 py-2.5 text-sm font-medium text-on-accent hover:bg-pen-strong disabled:opacity-60">
              {busy ? "…" : "Passwort festlegen"}
            </button>
          </>
        )}
      </form>
    </div>
  );
}
