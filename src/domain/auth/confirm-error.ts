/** Womit sich das angemeldete Konto ausweisen kann: Passwort immer, dazu der Code bei aktiver Zwei-Faktor-Anmeldung, oder ein Passkey. */
export interface ConfirmMeans {
  code: boolean;
  passkey: boolean;
}

/** Die Änderung braucht eine (neue) Bestätigung. Der Text darf dem Nutzer gezeigt werden; es wurde nichts geändert. */
export class ConfirmationError extends Error {
  constructor(
    message: string,
    readonly means: ConfirmMeans,
    /** Gesetzt, wenn vorerst gar kein Versuch mehr möglich ist. */
    readonly retryAfterMs: number | null = null,
  ) {
    super(message);
    this.name = "ConfirmationError";
  }
}
