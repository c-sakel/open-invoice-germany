"use client";

/**
 * Passwort noch einmal eingeben, bevor weitreichende Rechte entstehen. Ob das nötig ist, entscheidet allein der Server
 * (`requireConfirmation`): Er antwortet mit `confirm`, dann geht hier der Dialog auf und derselbe Aufruf läuft mit dem Nachweis
 * noch einmal. Alles andere merkt davon nichts.
 *
 *   const { confirmed, confirmDialog } = useConfirmed();
 *   run(() => confirmed((proof) => updateUserAction(id, rights, proof)));
 *   return <>…{confirmDialog}</>;
 */
import { startAuthentication, type AuthenticationResponseJSON, type PublicKeyCredentialRequestOptionsJSON } from "@simplewebauthn/browser";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { request } from "@/components/api-keys/request";
import { inputCls } from "@/components/forms/fields";
import { Button } from "@/components/ui/Button";
import { ConfirmDialog, type ConfirmDialogHandle } from "@/components/ui/ConfirmDialog";
import type { ConfirmMeans } from "@/domain/auth/confirm-error";

export type Proof = { password: string; code?: string } | { passkey: { challengeId: string; response: AuthenticationResponseJSON } };
interface Outcome {
  ok: boolean;
  error?: string | undefined;
  confirm?: ConfirmMeans | undefined;
}
interface Waiting {
  means: ConfirmMeans;
  /** Führt den Aufruf mit Nachweis aus; liefert den Fehlertext, wenn der Nachweis nicht stimmt. */
  attempt: (proof: Proof) => Promise<string | null>;
  cancel: () => void;
}

const CANCELLED = "Abgebrochen. Es wurde nichts geändert.";

export function useConfirmed(): { confirmed: <R extends Outcome>(call: (proof?: Proof) => Promise<R>) => Promise<R>; confirmDialog: ReactNode } {
  const [waiting, setWaiting] = useState<Waiting | null>(null);

  async function confirmed<R extends Outcome>(call: (proof?: Proof) => Promise<R>): Promise<R> {
    const first = await call();
    if (first.ok || !first.confirm) return first;
    const means = first.confirm;
    return new Promise<R>((resolve, reject) => {
      setWaiting({
        means,
        attempt: async (proof) => {
          let next: R;
          try {
            next = await call(proof);
          } catch (e) {
            setWaiting(null);
            reject(e);
            return null;
          }
          if (!next.ok && next.confirm) return next.error ?? "Das hat nicht geklappt.";
          setWaiting(null);
          resolve(next);
          return null;
        },
        cancel: () => {
          setWaiting(null);
          resolve({ ...first, error: CANCELLED, confirm: undefined });
        },
      });
    });
  }

  return { confirmed, confirmDialog: waiting && <ConfirmIdentity {...waiting} /> };
}

function ConfirmIdentity({ means, attempt, cancel }: Waiting) {
  const dialog = useRef<ConfirmDialogHandle>(null);
  const form = useRef<HTMLFormElement>(null);
  const first = useRef<HTMLInputElement>(null);
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    dialog.current?.open();
    first.current?.focus();
  }, []);

  async function check(proof: () => Promise<Proof>) {
    setBusy(true);
    setError(null);
    try {
      const wrong = await attempt(await proof());
      if (wrong === null) return;
      setError(wrong);
      // Ein Code gilt nur einmal, auch wenn nur das Passwort falsch war.
      setCode("");
      if (!means.code) setPassword("");
      first.current?.focus();
    } catch (e) {
      const stopped = e instanceof Error && (e.name === "NotAllowedError" || e.name === "AbortError");
      setError(stopped ? "Abgebrochen. Versuch es noch einmal oder nimm dein Passwort." : (e instanceof Error && e.message) || "Das hat nicht geklappt.");
    }
    setBusy(false);
  }

  const passkey = () =>
    check(async () => {
      const begun = await request<{ options: PublicKeyCredentialRequestOptionsJSON; challengeId: string }>("POST", "/api/account/passkeys/confirm", {});
      if (!begun.ok) throw new Error(begun.error);
      return { passkey: { challengeId: begun.data.challengeId, response: await startAuthentication({ optionsJSON: begun.data.options }) } };
    });

  return (
    <ConfirmDialog
      ref={dialog}
      title="Bist du es?"
      onClose={cancel}
      busy={busy}
      confirmLabel="Bestätigen"
      confirmDisabled={password === "" || (means.code && code.trim() === "")}
      onConfirm={() => form.current?.requestSubmit()}
      message={
        <div className="space-y-3">
          <p>Damit gibst du sehr weite Rechte. Bitte bestätige das kurz.</p>
          {error && (
            <p role="alert" className="rounded-md bg-stamp-tint/12 p-2 text-stamp">
              {error}
            </p>
          )}
          <form
            ref={form}
            className="space-y-3"
            onSubmit={(e) => {
              e.preventDefault();
              if (!busy) void check(async () => (means.code ? { password, code } : { password }));
            }}
          >
            <label className="flex flex-col gap-1">
              <span className="font-medium">Dein Passwort</span>
              <input ref={first} type="password" autoComplete="current-password" required maxLength={1024} className={inputCls} value={password} onChange={(e) => setPassword(e.target.value)} />
            </label>
            {means.code && (
              <label className="flex flex-col gap-1">
                <span className="font-medium">Code aus der App oder Wiederherstellungscode</span>
                <input type="text" autoComplete="one-time-code" required maxLength={32} className={inputCls} value={code} onChange={(e) => setCode(e.target.value)} />
              </label>
            )}
            {/* Enter schickt ab, auch mit zwei Feldern; der sichtbare Knopf steht unten im Dialog. */}
            <button type="submit" hidden />
          </form>
          {means.passkey && (
            <Button variant="secondary" className="w-full" disabled={busy} onClick={() => void passkey()}>
              Mit Passkey bestätigen
            </Button>
          )}
        </div>
      }
    />
  );
}
