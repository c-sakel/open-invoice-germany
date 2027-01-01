import { dbInternal } from "@/lib/db";
import { SESSION_MAX_AGE, createSessionToken } from "@/lib/auth/session";

/** Gültiges Sitzungs-Token samt Zeile in `UserSession`, mit frei wählbarem Passwort- und Sitzungsstand. */
export async function sessionTokenFor(userId: string, pwc: number | null = null, sv: number = 0): Promise<string> {
  const row = await dbInternal.userSession.create({
    data: { userId, method: "PASSWORT", device: "Test", expiresAt: new Date(Date.now() + SESSION_MAX_AGE * 1000) },
    select: { id: true },
  });
  return createSessionToken(userId, pwc, sv, row.id);
}
