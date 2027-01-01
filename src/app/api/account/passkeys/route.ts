import { NextResponse } from "next/server";
import { finishPasskeyRegistration, removePasskey } from "@/domain/auth/passkeys";
import { deviceName } from "@/lib/auth/device-name";
import { takePasskeyChallenge } from "@/lib/auth/server";
import { errorResponse, guardAccountRoute, jsonNoStore } from "@/lib/http/account-route";
import { removePasskeySchema } from "@/schemas/auth";

export const runtime = "nodejs";

/** POST /api/account/passkeys { response, name? }: speichert den neuen Passkey. Die Abfrage davor hat das Konto bestätigt. */
export async function POST(req: Request): Promise<NextResponse> {
  const guard = await guardAccountRoute(req);
  if (guard instanceof NextResponse) return guard;
  try {
    const challengeId = await takePasskeyChallenge();
    const ok = await finishPasskeyRegistration(guard.userId, await req.json(), challengeId, deviceName(req.headers.get("user-agent")), { ip: guard.ip });
    return ok ? jsonNoStore({ ok: true }) : jsonNoStore({ error: "Der Passkey konnte nicht gespeichert werden. Versuch es noch einmal." }, { status: 400 });
  } catch (e) {
    return errorResponse(e, "account/passkeys", "Anfrage ungültig.");
  }
}

/** DELETE /api/account/passkeys { id } */
export async function DELETE(req: Request): Promise<NextResponse> {
  const guard = await guardAccountRoute(req);
  if (guard instanceof NextResponse) return guard;
  try {
    const { id } = removePasskeySchema.parse(await req.json());
    return (await removePasskey(guard.userId, id, { ip: guard.ip })) ? jsonNoStore({ ok: true }) : jsonNoStore({ error: "Diesen Passkey gibt es nicht mehr." }, { status: 404 });
  } catch (e) {
    return errorResponse(e, "account/passkeys", "Anfrage ungültig.");
  }
}
