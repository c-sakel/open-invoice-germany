import { NextResponse } from "next/server";
import { logAccountEvent } from "@/domain/auth/attempts";
import { endOtherSessions, endSession } from "@/domain/auth/sessions";
import { getViewer } from "@/lib/auth/server";
import { errorResponse, guardAccountRoute, jsonNoStore } from "@/lib/http/account-route";
import { endSessionsSchema } from "@/schemas/auth";

export const runtime = "nodejs";

/** DELETE /api/account/sessions { id } oder { others: true }: meldet ein Gerät oder alle anderen ab. */
export async function DELETE(req: Request): Promise<NextResponse> {
  const guard = await guardAccountRoute(req);
  if (guard instanceof NextResponse) return guard;
  const viewer = await getViewer();
  if (!viewer) return jsonNoStore({ error: "Nicht angemeldet." }, { status: 401 });
  try {
    const input = endSessionsSchema.parse(await req.json());
    const ended = "id" in input ? Number(await endSession(viewer.id, input.id)) : await endOtherSessions(viewer.id, viewer.sessionId);
    if (ended > 0) await logAccountEvent(viewer.id, "SESSIONS_ENDED", guard.ip, "Gerät abgemeldet", new Date(), { anzahl: ended });
    return jsonNoStore({ ok: true, ended });
  } catch (e) {
    return errorResponse(e, "account/sessions", "Anfrage ungültig.");
  }
}
