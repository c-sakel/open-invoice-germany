/**
 * POST /api/v1/Invoice/{id}/send — Rechnung/Gutschrift per E-Mail versenden. docType/docId kommen aus der URL bzw. dem
 * Rechnungstyp (nicht vom Aufrufer waehlbar); alles Weitere steht in src/api/send-email.ts.
 */
import { withApi } from "@/api/auth";
import { sendActionBodySchema, sendActionResponseSchema, sendDocumentAction } from "@/api/send-email";
import { apiDataResponseSchema, type RouteSpec } from "@/api/spec";
import { prisma } from "@/lib/db";
import { NotFoundError } from "@/domain/errors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = withApi<{ id: string }>(async (_req, ctx) => {
  const existing = await prisma.invoice.findFirst({ where: { id: ctx.params.id, orgId: ctx.orgId }, select: { id: true, type: true } });
  if (!existing) throw new NotFoundError("Rechnung nicht gefunden.");
  return sendDocumentAction(ctx, existing.type === "CREDIT_NOTE" ? "CREDIT_NOTE" : "INVOICE", existing.id);
}, { scope: "send" });

export const spec = {
  create: {
    path: "/api/v1/Invoice/{id}/send",
    method: "POST",
    summary: "Rechnung/Gutschrift per E-Mail versenden",
    scope: "send",
    request: { body: sendActionBodySchema },
    response: apiDataResponseSchema(sendActionResponseSchema),
    errors: [400, 401, 403, 404, 409, 429],
  },
} satisfies Record<string, RouteSpec>;
