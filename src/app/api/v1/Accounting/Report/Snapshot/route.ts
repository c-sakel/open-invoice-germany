/** GET /api/v1/Accounting/Report/Snapshot — als übermittelt markierte Meldungen (nur lesend; Markieren nur in der Oberfläche). */
import { z } from "zod";
import { withApi } from "@/api/auth";
import { apiData } from "@/api/response";
import { apiDataResponseSchema, type RouteSpec } from "@/api/spec";
import { readSnapshots } from "@/api/accounting-report-actions";
import { snapshotSchema } from "@/api/serializers/accounting-report";
import { snapshotListQuerySchema } from "@/schemas/accounting-report";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withApi(async (req, ctx) => apiData(await readSnapshots(ctx.orgId, Object.fromEntries(new URL(req.url).searchParams))), { scope: "read" });

export const spec = {
  list: {
    path: "/api/v1/Accounting/Report/Snapshot",
    method: "GET",
    summary: "Als übermittelt markierte Meldungen (älteste zuerst, Original vor Berichtigung), optional nach kind (USTVA, ZM, EUER, SVZ), year und periodKey: festgehaltene Werte, valuesSha256, Quell-Hash, Berichtigungskette. Nur lesend: das Markieren einer Meldung als übermittelt gibt es nur in der Oberfläche",
    scope: "read",
    request: { query: snapshotListQuerySchema },
    response: apiDataResponseSchema(z.array(snapshotSchema)),
    errors: [400, 401, 403, 429],
    errorNotes: { 400: "Parameter ungültig." },
  },
} satisfies Record<string, RouteSpec>;
