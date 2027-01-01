import { NextResponse } from "next/server";
import { z } from "zod";
import { getActiveOrg } from "@/lib/org";
import { listApiKeys } from "@/domain/api-key/list";
import { createApiKey } from "@/domain/api-key/create";
import { AuthRequiredError, authRequiredResponse, requireSessionActor } from "@/lib/auth/require-session";
import { describeError } from "@/lib/safe-error";
import { requireConfirmation } from "@/domain/auth/confirm";
import { ConfirmationError } from "@/domain/auth/confirm-error";
import { clientIpFromHeaders } from "@/lib/http/client-ip";
import { confirmationResponse, splitProof } from "@/lib/http/confirm-response";
import { validationResponse } from "@/lib/http/validation-response";
import { createApiKeyInputSchema, type CreateApiKeyInput } from "@/schemas";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const org = await getActiveOrg();
  const { rows: keys } = await listApiKeys(org.id, { limit: 1000, offset: 0 });
  return NextResponse.json({ keys });
}

export async function POST(req: Request) {
  try {
    const org = await getActiveOrg();
    const userId = await requireSessionActor();
    const { body, proof } = splitProof(await req.json());
    if (createApiKeyInputSchema.parse(body).scopes.includes("admin")) await requireConfirmation(userId, proof, { ip: clientIpFromHeaders(req.headers) ?? undefined });
    const key = await createApiKey(org.id, body as CreateApiKeyInput, userId);
    // Token nur hier, einmalig — die Liste (GET) liefert es nie wieder.
    return NextResponse.json({ key }, { status: 201 });
  } catch (e) {
    if (e instanceof AuthRequiredError) return authRequiredResponse();
    if (e instanceof ConfirmationError) return confirmationResponse(e);
    if (e instanceof z.ZodError) {
      return validationResponse(e);
    }
    console.error("POST /api/api-keys:", describeError(e));
    return NextResponse.json({ error: "Interner Fehler" }, { status: 500 });
  }
}
