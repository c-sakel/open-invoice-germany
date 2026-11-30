/** GET /api/v1/Accounting/AssetCandidate — Buchungszeilen auf Anlagekonten ohne Anlagegut (Anschaffungen, die noch übernommen werden müssen). */
import { z } from "zod";
import { withApi } from "@/api/auth";
import { apiData } from "@/api/response";
import { apiDataResponseSchema, type RouteSpec } from "@/api/spec";
import { readAssetCandidates } from "@/api/accounting-report-actions";
import { assetCandidateSchema } from "@/api/serializers/accounting-report";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withApi(async (_req, ctx) => apiData(await readAssetCandidates(ctx.orgId)), { scope: "read" });

export const spec = {
  list: {
    path: "/api/v1/Accounting/AssetCandidate",
    method: "GET",
    summary: "Soll-Buchungszeilen auf Anlagekonten, zu denen noch kein Anlagegut besteht (neueste zuerst): lineId für das Anlegen eines Anlageguts mit source LINE. Ein Hinweis, keine Sperre. Nur lesend",
    scope: "read",
    response: apiDataResponseSchema(z.array(assetCandidateSchema)),
    errors: [401, 403, 409, 429],
    errorNotes: { 409: "NOT_ENABLED (Buchhaltung nicht eingeschaltet)." },
  },
} satisfies Record<string, RouteSpec>;
