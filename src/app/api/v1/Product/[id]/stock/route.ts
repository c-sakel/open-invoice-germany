/**
 * POST /api/v1/Product/{id}/stock: Zugang, Abgang, Zaehlung oder Umlagerung buchen. Verkaeufe bucht das Festschreiben
 * der Rechnung selbst. Wiederholungen schuetzt der Header Idempotency-Key oder `requestKey` im Body.
 */
import { z } from "zod";
import { withApi } from "@/api/auth";
import { apiData } from "@/api/response";
import { apiDataResponseSchema, type RouteSpec } from "@/api/spec";
import { bookStock } from "@/domain/stock/book";
import { stockBookingSchema } from "@/schemas/stock";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = withApi<{ id: string }>(async (_req, ctx) => {
  const res = await bookStock(ctx.orgId, ctx.params.id, ctx.body, { actor: ctx.actor });
  return apiData({ objectName: "StockBooking" as const, productId: ctx.params.id, ...res }, 201);
}, { scope: "write" });

export const spec = {
  create: {
    path: "/api/v1/Product/{id}/stock",
    method: "POST",
    summary: "Lagerbestand buchen (RECEIPT Zugang, ISSUE Abgang, COUNT gezaehlter Bestand, TRANSFER Umlagerung)",
    scope: "write",
    request: { body: stockBookingSchema },
    response: apiDataResponseSchema(
      z.object({
        objectName: z.literal("StockBooking"),
        productId: z.string(),
        totalMilli: z.number().int().describe("Bestand des Artikels nach der Buchung in 1/1000 Einheit"),
        locationMilli: z.number().int().describe("Bestand am gebuchten Ort (Umlagerung: am Zielort)"),
        booked: z.boolean().describe("false: nichts zu buchen oder schon gebucht"),
      }),
    ),
    errors: [400, 401, 403, 404, 429],
  },
} satisfies Record<string, RouteSpec>;
