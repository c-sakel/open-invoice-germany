/** POST /api/v1/ApiKey/{id}/rotate — Schluessel erneuern: neuer Schluessel mit denselben Rechten, der alte gilt noch `graceHours` Stunden. */
import { z } from "zod";
import { withApi } from "@/api/auth";
import { apiData } from "@/api/response";
import { apiDataResponseSchema, type RouteSpec } from "@/api/spec";
import { apiKeySchema, serializeApiKey } from "@/api/serializers/api-key";
import { rotateApiKey } from "@/domain/api-key/update";
import { rotateApiKeyInputSchema, type RotateApiKeyInput } from "@/schemas";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// `noIdempotency`: die Antwort enthaelt das Klartext-Token und darf nicht fuer eine Wiederholung gespeichert werden.
export const POST = withApi<{ id: string }>(async (_req, ctx) => {
  const { key, oldValidUntil } = await rotateApiKey(ctx.orgId, ctx.params.id, (ctx.body ?? {}) as RotateApiKeyInput, ctx.actor);
  return apiData({ ...serializeApiKey(key), token: key.token, oldValidUntil: oldValidUntil?.toISOString() ?? null }, 201);
}, { scope: "admin", noIdempotency: true });

export const spec = {
  rotate: {
    path: "/api/v1/ApiKey/{id}/rotate",
    method: "POST",
    summary: "API-Schlüssel erneuern (Token nur in dieser Antwort sichtbar, der alte Schlüssel gilt in der Übergangszeit weiter)",
    scope: "admin",
    request: { body: rotateApiKeyInputSchema },
    response: apiDataResponseSchema(apiKeySchema.extend({ token: z.string(), oldValidUntil: z.string().nullable() })),
    errors: [400, 401, 403, 404, 409, 429],
  },
} satisfies Record<string, RouteSpec>;
