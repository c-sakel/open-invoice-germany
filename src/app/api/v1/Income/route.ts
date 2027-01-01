/** /api/v1/Income — Einnahmen ohne eigene Rechnung auflisten (GET) und ohne Datei als Entwurf erfassen (POST). */
import { withApi } from "@/api/auth";
import { apiList } from "@/api/response";
import { apiDataResponseSchema, apiListResponseSchema, type RouteSpec } from "@/api/spec";
import { withIncomeErrors } from "@/api/income-errors";
import { incomeResponse } from "@/api/income-actions";
import { incomeDetailSchema, incomeListItemSchema, serializeIncomeListItem } from "@/api/serializers/income";
import { incomeListQuerySchema, listIncomes } from "@/domain/income/read";
import { createIncome } from "@/domain/income/save";
import { incomeSaveSchema } from "@/schemas/income";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withApi(async (req, ctx) => {
  const r = await listIncomes(ctx.orgId, incomeListQuerySchema.parse(Object.fromEntries(new URL(req.url).searchParams)));
  return apiList(r.rows.map(serializeIncomeListItem), { total: r.total, limit: r.limit, offset: r.offset });
}, { scope: "read" });

export const POST = withApi((_req, ctx) =>
  withIncomeErrors(async () => {
    const { id } = await createIncome(ctx.orgId, ctx.body, ctx.actor, { channel: "API" });
    return incomeResponse(ctx.orgId, id, 201);
  }),
{ scope: "write" });

export const spec = {
  list: {
    path: "/api/v1/Income",
    method: "GET",
    summary: "Einnahmen ohne eigene Rechnung auflisten (Rechnungen anderer Programme, Marktplatz, Erstattung, Zinsen, Zuschuss), neueste zuerst",
    scope: "read",
    request: { query: incomeListQuerySchema },
    response: apiListResponseSchema(incomeListItemSchema),
    errors: [400, 401, 403, 429],
  },
  create: {
    path: "/api/v1/Income",
    method: "POST",
    summary: "Einnahme ohne Datei als Entwurf erfassen. Gebucht wird erst mit confirm; der eigene Nummernkreis bleibt unberührt",
    scope: "write",
    request: { body: incomeSaveSchema },
    response: apiDataResponseSchema(incomeDetailSchema),
    errors: [400, 401, 403, 422, 429],
    errorNotes: { 422: "CUSTOMER_NOT_FOUND, SCHEME_NOT_ALLOWED, DELIVERY_INVALID, DUE_BEFORE_ISSUE, OSS_COUNTRY oder CORRECTION_TARGET; Code in error.reason, Feld in error.details.field." },
  },
} satisfies Record<string, RouteSpec>;
