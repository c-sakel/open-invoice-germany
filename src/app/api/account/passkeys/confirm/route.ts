import { NextResponse } from "next/server";
import { beginPasskeyConfirm } from "@/domain/auth/passkeys";
import { errorResponse, guardAccountRoute, jsonNoStore } from "@/lib/http/account-route";

export const runtime = "nodejs";

/** POST /api/account/passkeys/confirm: Abfrage, mit der das angemeldete Konto eine Änderung per Passkey bestätigt (`requireConfirmation`). */
export async function POST(req: Request): Promise<NextResponse> {
  const guard = await guardAccountRoute(req);
  if (guard instanceof NextResponse) return guard;
  try {
    const begun = await beginPasskeyConfirm(guard.userId, { ip: guard.ip });
    return begun ? jsonNoStore(begun) : jsonNoStore({ error: "Für dein Konto gibt es hier keinen Passkey." }, { status: 404 });
  } catch (e) {
    return errorResponse(e, "account/passkeys/confirm", "Anfrage ungültig.");
  }
}
