import type { ConfirmMeans } from "@/domain/auth/confirm-error";

export interface ActionResult {
  ok: boolean;
  error?: string;
  /** Optionale Erfolgsmeldung (z. B. Ergebnis eines Kursabrufs). */
  message?: string;
  /** Noch nicht ausgeführt: erst mit Passwort oder Passkey bestätigen (`useConfirmed`). */
  confirm?: ConfirmMeans;
}
