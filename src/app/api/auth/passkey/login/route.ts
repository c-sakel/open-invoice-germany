import { NextResponse } from "next/server";
import { finishPasskeyLogin } from "@/domain/auth/passkeys";
import { clearPendingMfa, setSession, takePasskeyChallenge } from "@/lib/auth/server";
import { errorResponse, jsonNoStore } from "@/lib/http/account-route";
import { clientIpFromHeaders } from "@/lib/http/client-ip";

export const runtime = "nodejs";

/** POST /api/auth/passkey/login { response }: prüft die Antwort des Geräts und meldet an. */
export async function POST(req: Request): Promise<NextResponse> {
  try {
    const challengeId = await takePasskeyChallenge();
    const body: unknown = await req.json();
    const result = await finishPasskeyLogin(body, challengeId, { ip: clientIpFromHeaders(req.headers) ?? undefined });
    if (result.status === "ok") {
      await clearPendingMfa();
      await setSession(result.userId, "PASSKEY");
      return jsonNoStore({ ok: true });
    }
    if (result.status === "access_ended") return jsonNoStore({ error: "Dein Zugang ist beendet. Frag die Person, die dich eingeladen hat." }, { status: 403 });
    return jsonNoStore({ error: "Dieser Passkey passt zu keinem Konto oder die Anfrage ist abgelaufen. Versuch es noch einmal oder melde dich mit Passwort an." }, { status: 401 });
  } catch (e) {
    return errorResponse(e, "auth/passkey/login", "Anfrage ungültig.");
  }
}
