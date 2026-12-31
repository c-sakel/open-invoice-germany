/** POST /api/auth/invitation { token, newPassword, newPasswordRepeat }: Einladung annehmen. Meldet nicht automatisch an. */
import { errorResponse, jsonNoStore } from "@/lib/http/account-route";
import { clientIpFromHeaders } from "@/lib/http/client-ip";
import { acceptInvitation } from "@/domain/auth/invitations";

export const runtime = "nodejs";

const INVALID = "Der Link ist ungültig oder abgelaufen. Bitte lass dir einen neuen schicken.";

export async function POST(req: Request) {
  try {
    const result = await acceptInvitation(await req.json(), { ip: clientIpFromHeaders(req.headers) ?? undefined });
    if (result.status === "ok") return jsonNoStore({ ok: true });
    if (result.status === "email_taken") return jsonNoStore({ error: "Für diese E-Mail-Adresse gibt es schon ein Konto. Bitte melde dich an." }, { status: 409 });
    return jsonNoStore({ error: INVALID }, { status: 400 });
  } catch (e) {
    if (e instanceof SyntaxError) return jsonNoStore({ error: INVALID }, { status: 400 });
    return errorResponse(e, "auth/invitation", "Bitte beide Felder ausfüllen (mindestens 10 Zeichen, Wiederholung muss übereinstimmen).");
  }
}
