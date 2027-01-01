import { z } from "zod";
import { withApi } from "@/api/auth";
import { apiData } from "@/api/response";
import { apiDataResponseSchema, type RouteSpec } from "@/api/spec";
import { serializeInvoice } from "@/api/serializers/invoice";
import { parseEmbed } from "@/api/serializers/common";
import { setInvoiceCostCenter } from "@/domain/cost-center/assign";
import { setInvoiceProject } from "@/domain/project/assign";
import { updateDraftInvoice } from "@/domain/invoice/update";
import { prisma } from "@/lib/db";
import { apiInvoiceUpdateBodyDocSchema, assertGrossPatchDiscount, grossResponseFields, grossTargetOf, resolvePriceInput } from "@/domain/document/price-input";
import { NotFoundError } from "@/domain/errors";
import { loadAutoSendView } from "@/domain/recurring/auto-send-view";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withApi<{ id: string }>(async (req, ctx) => {
  const { searchParams } = new URL(req.url);
  const embed = parseEmbed(searchParams);
  const row = await prisma.invoice.findFirst({
    where: { id: ctx.params.id, orgId: ctx.orgId },
    include: { lines: embed.has("lines"), customer: embed.has("customer"), payments: embed.has("payments") },
  });
  if (!row) throw new NotFoundError("Rechnung nicht gefunden.");
  return apiData(serializeInvoice(row, embed, await loadAutoSendView(ctx.orgId, row.id)));
}, { scope: "read" });

const onlyProject = (body: unknown): body is { projectId: unknown } => typeof body === "object" && body !== null && Object.keys(body).join() === "projectId";

function onlyCostCenter(body: unknown): body is { costCenterId: unknown } {
  return typeof body === "object" && body !== null && Object.keys(body).join() === "costCenterId";
}

export const PATCH = withApi<{ id: string }>(async (_req, ctx) => {
  const existing = await prisma.invoice.findFirst({ where: { id: ctx.params.id, orgId: ctx.orgId }, select: { id: true, documentDiscountPermille: true, documentDiscountCents: true, documentChargePermille: true, documentChargeCents: true } });
  if (!existing) throw new NotFoundError("Rechnung nicht gefunden.");
  // Kostenstelle oder Projekt allein ist rein intern und geht deshalb auch nach dem Festschreiben.
  if (onlyCostCenter(ctx.body)) {
    await setInvoiceCostCenter(ctx.orgId, existing.id, ctx.body.costCenterId, ctx.actor);
    return apiData(serializeInvoice(await prisma.invoice.findUniqueOrThrow({ where: { id: existing.id } }), new Set()));
  }
  if (onlyProject(ctx.body)) {
    await setInvoiceProject(ctx.orgId, existing.id, ctx.body.projectId, ctx.actor);
    return apiData(serializeInvoice(await prisma.invoice.findUniqueOrThrow({ where: { id: existing.id } }), new Set()));
  }
  const priced = resolvePriceInput(ctx.body);
  assertGrossPatchDiscount(priced, existing);
  // Die Domain prueft den Rohwert selbst; zweimal geparst waere fxOverrideRate schon eine Zahl und wuerde abgelehnt.
  await updateDraftInvoice(ctx.orgId, ctx.params.id, priced.body, ctx.actor, { grossTargetCents: grossTargetOf(priced) });
  const full = await prisma.invoice.findUniqueOrThrow({ where: { id: ctx.params.id } });
  return apiData({ ...serializeInvoice(full, new Set()), ...grossResponseFields(priced, full.grossTotalCents, full.roundingCents) });
}, { scope: "write" });

export const spec = {
  get: {
    path: "/api/v1/Invoice/{id}",
    method: "GET",
    summary: "Rechnung abrufen",
    scope: "read",
    response: apiDataResponseSchema(z.unknown()),
    errors: [401, 403, 404, 429],
  },
  update: {
    path: "/api/v1/Invoice/{id}",
    method: "PATCH",
    summary: "Rechnung aktualisieren (nur Entwurf; `costCenterId` oder `projectId` allein geht auch nach dem Festschreiben). Bruttozeilen setzen den Rundungsbetrag roundingCents (BT-114) neu, Nettozeilen heben ihn auf",
    scope: "write",
    request: { body: apiInvoiceUpdateBodyDocSchema },
    response: apiDataResponseSchema(z.unknown()),
    errors: [400, 401, 403, 404, 409, 429],
    errorNotes: { 400: "Bruttopreise: error.code GROSS_DEVIATION_TOO_LARGE bei mehr als 1 Cent Abweichung je Steuersatz; GROSS_DISCOUNT_CONFLICT bei gespeichertem Belegrabatt (Bruttopreise sind nicht mit Belegrabatt kombinierbar)." },
  },
} satisfies Record<string, RouteSpec>;
