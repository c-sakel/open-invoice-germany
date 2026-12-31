import { z } from "zod";
import { withApi } from "@/api/auth";
import { apiData } from "@/api/response";
import { apiDataResponseSchema, type RouteSpec } from "@/api/spec";
import { serializeContact } from "@/api/serializers/contact";
import { customerFieldsSchema } from "@/schemas";
import { partialInputShape } from "@/schemas/partial-input";
import { dbInternal } from "@/lib/db";
import { CustomerValidationError } from "@/domain/customer/save";
import { updateCustomerWithDatev } from "@/domain/customer/update-with-datev";
import { datevAccountInputSchema } from "@/schemas/datev";
import { NotFoundError } from "@/domain/errors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withApi<{ id: string }>(async (_req, ctx) => {
  const row = await dbInternal.customer.findFirst({ where: { id: ctx.params.id, orgId: ctx.orgId } });
  if (!row) throw new NotFoundError("Kunde nicht gefunden.");
  return apiData(serializeContact(row));
}, { scope: "read" });

export const PATCH = withApi<{ id: string }>(async (_req, ctx) => {
  try {
    const updated = await updateCustomerWithDatev(ctx.orgId, ctx.params.id, ctx.body, ctx.actor);
    return apiData(serializeContact(updated));
  } catch (e) {
    if (e instanceof CustomerValidationError) throw new z.ZodError([{ code: "custom", path: [e.path ?? "defaultPaymentMethodId"], message: e.message }]);
    throw e;
  }
}, { scope: "write" });

export const spec = {
  get: {
    path: "/api/v1/Contact/{id}",
    method: "GET",
    summary: "Kunden abrufen",
    scope: "read",
    response: apiDataResponseSchema(z.unknown()),
    errors: [401, 403, 404, 429],
  },
  update: {
    path: "/api/v1/Contact/{id}",
    method: "PATCH",
    summary: "Kunden aktualisieren (Stammdaten)",
    scope: "write",
    request: { body: z.object(partialInputShape(customerFieldsSchema)).extend({ datevAccount: datevAccountInputSchema.optional().describe("DATEV-Debitorennummer (Bereich je Kontenlaenge, eindeutig); nach dem ersten Export gesperrt (409).") }) },
    response: apiDataResponseSchema(z.unknown()),
    errors: [400, 401, 403, 404, 409, 422, 429],
  },
} satisfies Record<string, RouteSpec>;
