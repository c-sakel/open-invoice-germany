"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { startAuthentication, type PublicKeyCredentialRequestOptionsJSON } from "@simplewebauthn/browser";
import { Button } from "@/components/ui/Button";

/** Anmelden mit Passkey: ein Klick, dann fragt das Gerät nach Fingerabdruck, Gesicht oder PIN. */
export function PasskeyLoginButton({ redirectTo, onError }: { redirectTo: string; onError: (message: string | null) => void }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);

  async function login() {
    setBusy(true);
    onError(null);
    try {
      const post = (url: string, body: unknown) => fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      const started = await post("/api/auth/passkey/options", {});
      if (!started.ok) throw new Error(((await started.json().catch(() => ({}))) as { error?: string }).error);
      const response = await startAuthentication({ optionsJSON: (await started.json()) as PublicKeyCredentialRequestOptionsJSON });
      const done = await post("/api/auth/passkey/login", { response });
      if (!done.ok) throw new Error(((await done.json().catch(() => ({}))) as { error?: string }).error);
      router.push(redirectTo);
      router.refresh();
    } catch (e) {
      const cancelled = e instanceof Error && (e.name === "NotAllowedError" || e.name === "AbortError");
      onError(cancelled ? "Abgebrochen. Versuch es noch einmal oder melde dich mit Passwort an." : (e instanceof Error && e.message) || "Die Anmeldung mit Passkey hat nicht geklappt.");
      setBusy(false);
    }
  }

  return (
    <Button variant="secondary" className="w-full" disabled={busy} onClick={login}>
      {busy ? "…" : "Mit Passkey anmelden"}
    </Button>
  );
}
