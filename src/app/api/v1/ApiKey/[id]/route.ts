/**
 * GET one + PATCH: `{ revoked: true }` widerruft, sonst aendern sich genau die genannten Felder (Name, Berechtigungen, Bereiche,
 * Adressen, Ablauf). Nutzt dieselben Domain-Funktionen wie die Oberflaeche (src/domain/api-key) — kein Bypass.
 */
import { z } from "zod";
import { withApi } from "@/api/auth";
import { apiData } from "@/api/response";
import { apiDataResponseSchema, type RouteSpec } from "@/api/spec";
import { apiKeySchema, serializeApiKey } from "@/api/serializers/api-key";
import { getApiKey } from "@/domain/api-key/list";
import { revokeApiKey } from "@/domain/api-key/revoke";
import { updateApiKey } from "@/domain/api-key/update";
import { updateApiKeyInputSchema, type UpdateApiKeyInput } from "@/schemas";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withApi<{ id: string }>(async (_req, ctx) => apiData(serializeApiKey(await getApiKey(ctx.orgId, ctx.params.id))), { scope: "admin" });

const revokeBodySchema = z.object({ revoked: z.literal(true) }).strict();
const patchBodySchema = z.union([revokeBodySchema, updateApiKeyInputSchema]);

export const PATCH = withApi<{ id: string }>(async (_req, ctx) => {
  if (revokeBodySchema.safeParse(ctx.body).success) {
    await revokeApiKey(ctx.orgId, ctx.params.id, ctx.actor);
    return apiData(serializeApiKey(await getApiKey(ctx.orgId, ctx.params.id)));
  }
  const input = updateApiKeyInputSchema.refine((v) => Object.keys(v).length > 0, "Mindestens ein Feld angeben.").parse(ctx.body);
  return apiData(serializeApiKey(await updateApiKey(ctx.orgId, ctx.params.id, input as UpdateApiKeyInput, ctx.actor, ctx.apiKey.allowedIps)));
}, { scope: "admin" });

export const spec = {
  get: {
    path: "/api/v1/ApiKey/{id}",
    method: "GET",
    summary: "API-Schlüssel abrufen (nie Token/Hash)",
    scope: "admin",
    response: apiDataResponseSchema(apiKeySchema),
    errors: [401, 403, 404, 429],
  },
  update: {
    path: "/api/v1/ApiKey/{id}",
    method: "PATCH",
    summary: "API-Schlüssel ändern (Name, Scopes, Bereiche, Adressen, Ablauf) oder widerrufen ({revoked:true})",
    scope: "admin",
    request: { body: patchBodySchema },
    response: apiDataResponseSchema(apiKeySchema),
    errors: [400, 401, 403, 404, 409, 429],
  },
} satisfies Record<string, RouteSpec>;
