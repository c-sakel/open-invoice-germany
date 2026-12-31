/** PUT /api/v1/Accounting/DatevBatch/creditor — Kreditorennummer eines Lieferanten setzen oder löschen (Scope admin). */
import { withApi } from "@/api/auth";
import { apiData } from "@/api/response";
import { apiDataResponseSchema, type RouteSpec } from "@/api/spec";
import { setCreditorAccount } from "@/domain/accounting/datev/creditors";
import { creditorAccountSchema } from "@/schemas/accounting-datev";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const PUT = withApi(async (_req, ctx) => {
  const input = creditorAccountSchema.parse(ctx.body ?? {});
  await setCreditorAccount(ctx.orgId, input.contactId, input.account, ctx.actor);
  return apiData(input);
}, { scope: "admin" });

export const spec = {
  update: {
    path: "/api/v1/Accounting/DatevBatch/creditor",
    method: "PUT",
    summary: "Kreditorennummer eines Kontakts setzen (account) oder löschen (null); nach der ersten Übergabe gesperrt",
    scope: "admin",
    request: { body: creditorAccountSchema },
    response: apiDataResponseSchema(creditorAccountSchema),
    errors: [400, 401, 403, 404, 409, 422, 429],
    errorNotes: { 409: "DEBTOR_LOCKED (Buchungen des Lieferanten schon übergeben) oder DEBTOR_DUPLICATE.", 422: "ACCOUNT_OUT_OF_RANGE." },
  },
} satisfies Record<string, RouteSpec>;
