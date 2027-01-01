import { z } from "zod";
import { withApi } from "@/api/auth";
import { apiData } from "@/api/response";
import { apiDataResponseSchema, type RouteSpec } from "@/api/spec";
import { serializeQuote } from "@/api/serializers/document";
import { parseEmbed } from "@/api/serializers/common";
import { updateDraftDocument } from "@/domain/document/update";
import { updateDocumentSchema } from "@/schemas";
import { apiDocumentUpdateBodyDocSchema, assertGrossPatchDiscount, grossResponseFields, resolvePriceInput } from "@/domain/document/price-input";
import { setQuoteProject } from "@/domain/project/assign";
import { prisma } from "@/lib/db";
import { NotFoundError } from "@/domain/errors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withApi<{ id: string }>(async (req, ctx) => {
  const { searchParams } = new URL(req.url);
  const embed = parseEmbed(searchParams);
  const row = await prisma.quote.findFirst({
    where: { id: ctx.params.id, orgId: ctx.orgId, kind: "AUFTRAGSBESTAETIGUNG" },
    include: { lines: embed.has("lines"), customer: embed.has("customer") },
  });
  if (!row) throw new NotFoundError("Auftragsbestätigung nicht gefunden.");
  return apiData(serializeQuote(row, "OrderConfirmation", embed));
}, { scope: "read" });

const onlyProject = (body: unknown): body is { projectId: unknown } => typeof body === "object" && body !== null && Object.keys(body).join() === "projectId";

export const PATCH = withApi<{ id: string }>(async (_req, ctx) => {
  const existing = await prisma.quote.findFirst({ where: { id: ctx.params.id, orgId: ctx.orgId, kind: "AUFTRAGSBESTAETIGUNG" }, select: { id: true, documentDiscountPermille: true, documentDiscountCents: true, documentChargePermille: true, documentChargeCents: true } });
  if (!existing) throw new NotFoundError("Auftragsbestätigung nicht gefunden.");
  // Das Projekt allein ist rein intern und geht deshalb auch nach dem Versand.
  if (onlyProject(ctx.body)) {
    await setQuoteProject(ctx.orgId, existing.id, ctx.body.projectId, ctx.actor);
    return apiData(serializeQuote(await prisma.quote.findUniqueOrThrow({ where: { id: existing.id } }), "OrderConfirmation", new Set()));
  }
  const priced = resolvePriceInput(ctx.body);
  assertGrossPatchDiscount(priced, existing);
  const input = updateDocumentSchema.parse(priced.body);
  await updateDraftDocument(ctx.orgId, ctx.params.id, input, ctx.actor);
  const full = await prisma.quote.findUniqueOrThrow({ where: { id: ctx.params.id } });
  return apiData({ ...serializeQuote(full, "OrderConfirmation", new Set()), ...grossResponseFields(priced, full.grossTotalCents) });
}, { scope: "write" });

export const spec = {
  get: {
    path: "/api/v1/OrderConfirmation/{id}",
    method: "GET",
    summary: "Auftragsbestätigung abrufen",
    scope: "read",
    response: apiDataResponseSchema(z.unknown()),
    errors: [401, 403, 404, 429],
  },
  update: {
    path: "/api/v1/OrderConfirmation/{id}",
    method: "PATCH",
    summary: "Auftragsbestätigung aktualisieren (nur Entwurf; `projectId` allein geht auch danach)",
    scope: "write",
    request: { body: apiDocumentUpdateBodyDocSchema },
    response: apiDataResponseSchema(z.unknown()),
    errors: [400, 401, 403, 404, 409, 429],
    errorNotes: { 400: "Bruttopreise: error.code GROSS_DEVIATION_TOO_LARGE bei mehr als 1 Cent Abweichung je Steuersatz; GROSS_DISCOUNT_CONFLICT bei gespeichertem Belegrabatt (Bruttopreise sind nicht mit Belegrabatt kombinierbar)." },
  },
} satisfies Record<string, RouteSpec>;
