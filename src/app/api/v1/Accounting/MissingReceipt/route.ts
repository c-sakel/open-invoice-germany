/** GET /api/v1/Accounting/MissingReceipt — Buchungen mit Belegpflicht ohne Beleg (Bank und Kasse), älteste zuerst, mit Belegvorschlägen. */
import { withApi } from "@/api/auth";
import { apiData } from "@/api/response";
import { apiDataResponseSchema, type RouteSpec } from "@/api/spec";
import { readMissingReceipts } from "@/api/bank-accounting-actions";
import { missingReceiptPageSchema } from "@/api/serializers/bank-accounting";
import { missingReceiptQuerySchema } from "@/schemas/bank-accounting-api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withApi(async (req, ctx) => apiData(await readMissingReceipts(ctx.orgId, Object.fromEntries(new URL(req.url).searchParams))), { scope: "read" });

export const spec = {
  list: {
    path: "/api/v1/Accounting/MissingReceipt",
    method: "GET",
    summary: "Kategorie-Buchungen von Bank und Kasse mit Belegpflicht, an denen noch kein Beleg hängt (älteste zuerst, höchstens 3 Vorschläge je Zeile; limit 1 bis 100, cursor aus nextCursor). Ist die Buchhaltung ausgeschaltet, ist enabled false und die Liste leer. Ein Hinweis, keine Sperre",
    scope: "read",
    request: { query: missingReceiptQuerySchema },
    response: apiDataResponseSchema(missingReceiptPageSchema),
    errors: [400, 401, 403, 429],
  },
} satisfies Record<string, RouteSpec>;
