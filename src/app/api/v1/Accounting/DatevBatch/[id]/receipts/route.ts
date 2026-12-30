/** GET /api/v1/Accounting/DatevBatch/{id}/receipts — Belegpaket eines Stapels als ZIP (Scope admin). */
import { NextResponse } from "next/server";
import { z } from "zod";
import { withApi } from "@/api/auth";
import { type RouteSpec } from "@/api/spec";
import { buildReceiptPackage } from "@/domain/accounting/datev/receipts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withApi<{ id: string }>(async (_req, ctx) => {
  const { bytes, filename } = await buildReceiptPackage(ctx.orgId, ctx.params.id);
  return new NextResponse(new Uint8Array(bytes), {
    headers: {
      "content-type": "application/zip",
      "content-length": String(bytes.length),
      "content-disposition": `attachment; filename="${filename}"`,
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    },
  });
}, { scope: "admin" });

export const spec = {
  get: {
    path: "/api/v1/Accounting/DatevBatch/{id}/receipts",
    method: "GET",
    summary: "Belegpaket eines Stapels aus dem Journal (ZIP mit document.xml; die Beleglinks im Stapel verweisen darauf)",
    scope: "admin",
    // ZIP-Bytes statt {data}-Umschlag.
    response: z.unknown(),
    errors: [401, 403, 404, 409, 422, 429],
    errorNotes: { 409: "NOTHING_TO_EXPORT: Der Stapel hat keine Belege.", 422: "RECEIPTS_TOO_LARGE: mehr als 400 MB." },
  },
} satisfies Record<string, RouteSpec>;
