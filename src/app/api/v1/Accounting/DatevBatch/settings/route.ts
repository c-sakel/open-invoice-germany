/** /api/v1/Accounting/DatevBatch/settings — Kreditoren im DATEV-Stapel (Scope admin). Übrige Angaben: `Settings/datev`. */
import { withApi } from "@/api/auth";
import { apiData } from "@/api/response";
import { apiDataResponseSchema, type RouteSpec } from "@/api/spec";
import { creditorSettingsSchema, serializeCreditorSettings } from "@/api/serializers/datev";
import { creditorSettings, saveCreditorSettings } from "@/domain/accounting/datev/creditors";
import { journalBatchSettingsSchema } from "@/schemas/accounting-datev";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withApi(async (_req, ctx) => apiData(serializeCreditorSettings(await creditorSettings(ctx.orgId))), { scope: "admin" });

export const PUT = withApi(
  async (_req, ctx) => apiData(serializeCreditorSettings(await saveCreditorSettings(ctx.orgId, journalBatchSettingsSchema.parse(ctx.body ?? {}), ctx.actor))),
  { scope: "admin" },
);

export const spec = {
  get: {
    path: "/api/v1/Accounting/DatevBatch/settings",
    method: "GET",
    summary: "Kreditoren im DATEV-Stapel: Sammelkreditor oder je Lieferant",
    scope: "admin",
    response: apiDataResponseSchema(creditorSettingsSchema),
    errors: [401, 403, 429],
  },
  update: {
    path: "/api/v1/Accounting/DatevBatch/settings",
    method: "PUT",
    summary: "Kreditoren im DATEV-Stapel einstellen (Teil-Update)",
    scope: "admin",
    request: { body: journalBatchSettingsSchema },
    response: apiDataResponseSchema(creditorSettingsSchema),
    errors: [400, 401, 403, 409, 422, 429],
    errorNotes: { 409: "DEBTOR_DUPLICATE: Die Nummer gehört einem Lieferanten.", 422: "ACCOUNT_OUT_OF_RANGE oder SETTINGS_INCOMPLETE (Buchhaltung nicht eingerichtet)." },
  },
} satisfies Record<string, RouteSpec>;
