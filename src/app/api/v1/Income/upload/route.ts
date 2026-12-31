/** POST /api/v1/Income/upload — Rechnung aus einem anderen Programm (Datei als Base64) ablegen und auslesen; Ergebnis ist ein Entwurf. */
import { withApi } from "@/api/auth";
import { apiDataResponseSchema, type RouteSpec } from "@/api/spec";
import { withIncomeErrors } from "@/api/income-errors";
import { incomeResponse } from "@/api/income-actions";
import { incomeDetailSchema } from "@/api/serializers/income";
import { decodeIncomingBase64 } from "@/domain/incoming/base64";
import { MAX_INCOMING_BYTES, MAX_INCOMING_REST_BODY_BYTES } from "@/domain/incoming/limits";
import { receiveIncomeFile } from "@/domain/income/receive";
import { incomeUploadSchema } from "@/schemas/income";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = withApi((_req, ctx) =>
  withIncomeErrors(async () => {
    const input = incomeUploadSchema.parse(ctx.body);
    const { id } = await receiveIncomeFile(ctx.orgId, decodeIncomingBase64(input.contentBase64, MAX_INCOMING_BYTES), { fileName: input.fileName, channel: "API", actor: ctx.actor });
    return incomeResponse(ctx.orgId, id, 201);
  }),
{ scope: "write", maxBodyBytes: MAX_INCOMING_REST_BODY_BYTES });

export const spec = {
  post: {
    path: "/api/v1/Income/upload",
    method: "POST",
    summary: "Rechnung aus einem anderen Programm (PDF, XML oder Bild) als Base64 hochladen. Die Datei bleibt unverändert im Archiv, die Angaben werden als Entwurf ausgelesen. Datei höchstens 15 MB (Body 21 MB)",
    scope: "write",
    request: { body: incomeUploadSchema },
    response: apiDataResponseSchema(incomeDetailSchema),
    errors: [400, 401, 403, 409, 413, 422, 429, 500, 503],
    errorNotes: {
      409: "ALREADY_RECEIVED: dieselbe Datei wurde schon hochgeladen (details.incomeId).",
      422: "Dateifehler mit fachlichem Code in error.reason (z. B. FORBIDDEN_MARKUP, MALFORMED).",
      503: "Die Annahme ist ausgelastet; später erneut versuchen (Retry-After).",
    },
  },
} satisfies Record<string, RouteSpec>;
