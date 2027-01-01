import { NextResponse } from "next/server";
import { MAX_PASSKEYS, beginPasskeyRegistration } from "@/domain/auth/passkeys";
import { confirmAccount } from "@/domain/auth/two-factor";
import { setPasskeyChallenge } from "@/lib/auth/server";
import { errorResponse, guardAccountRoute, jsonNoStore, lockedResponse } from "@/lib/http/account-route";

export const runtime = "nodejs";

/** POST /api/account/passkeys/options { password, code? }: bestätigt das Konto und liefert die Abfrage zum Hinzufügen. */
export async function POST(req: Request): Promise<NextResponse> {
  const guard = await guardAccountRoute(req);
  if (guard instanceof NextResponse) return guard;
  try {
    const confirmed = await confirmAccount(guard.userId, await req.json(), { ip: guard.ip });
    if (confirmed.status === "locked") return lockedResponse(confirmed.retryAfterMs);
    if (confirmed.status !== "ok") return jsonNoStore({ error: "Passwort oder Code ist falsch." }, { status: 401 });
    const begun = await beginPasskeyRegistration(guard.userId);
    if ("error" in begun) {
      const error = begun.error === "limit" ? `Mehr als ${MAX_PASSKEYS} Passkeys gehen nicht. Entferne zuerst einen.` : "Passkeys brauchen eine feste Adresse mit https (APP_BASE_URL).";
      return jsonNoStore({ error }, { status: 409 });
    }
    await setPasskeyChallenge(begun.challengeId);
    return jsonNoStore(begun.options);
  } catch (e) {
    return errorResponse(e, "account/passkeys/options", "Bitte das Passwort eingeben.");
  }
}
