import { NextResponse } from "next/server";
import { beginPasskeyLogin } from "@/domain/auth/passkeys";
import { setPasskeyChallenge } from "@/lib/auth/server";
import { errorResponse, jsonNoStore } from "@/lib/http/account-route";
import { clientIpFromHeaders } from "@/lib/http/client-ip";

export const runtime = "nodejs";

/** POST /api/auth/passkey/options: Abfrage für die Anmeldung mit Passkey. Nennt weder Konten noch Passkeys. */
export async function POST(req: Request): Promise<NextResponse> {
  try {
    const begun = await beginPasskeyLogin({ ip: clientIpFromHeaders(req.headers) ?? undefined });
    if (!begun) return jsonNoStore({ error: "Passkeys sind hier nicht eingerichtet." }, { status: 404 });
    await setPasskeyChallenge(begun.challengeId);
    return jsonNoStore(begun.options);
  } catch (e) {
    return errorResponse(e, "auth/passkey/options", "Anfrage ungültig.");
  }
}
