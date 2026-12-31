/** Zugang beendet: vom Inhaber gesperrt oder Ablaufdatum erreicht. Gilt fuer Anmeldung, Sitzung, 2FA-Schritt und Passwort-Reset. */
export function accessEnded(u: { blockedAt: Date | null; accessExpiresAt: Date | null }, now: Date = new Date()): boolean {
  return u.blockedAt !== null || (u.accessExpiresAt !== null && u.accessExpiresAt.getTime() <= now.getTime());
}
