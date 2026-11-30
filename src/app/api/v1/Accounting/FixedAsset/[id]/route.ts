/** GET/PATCH /api/v1/Accounting/FixedAsset/{id} — Anlagegut lesen, Stammtext (Name, Inventarnummer, Notiz) ändern. */
import { withApi } from "@/api/auth";
import { apiData } from "@/api/response";
import { apiDataResponseSchema, type RouteSpec } from "@/api/spec";
import { requireIdempotencyKey } from "@/api/idempotency";
import { REPORT_IDEMPOTENCY_REQUIRED, readAsset, updateAsset } from "@/api/accounting-report-actions";
import { fixedAssetDetailSchema, fixedAssetResultSchema } from "@/api/serializers/accounting-report";
import { fixedAssetPatchBodySchema } from "@/schemas/accounting-report-api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withApi<{ id: string }>(async (_req, ctx) => apiData(await readAsset(ctx.orgId, ctx.params.id)), { scope: "read" });

// withApi liest den Idempotency-Key nur bei POST; bei PATCH liest ihn der Handler (der Dienst erkennt Wiederholungen am Schlüssel).
export const PATCH = withApi<{ id: string }>(async (req, ctx) => {
  const key = requireIdempotencyKey(req.headers.get("idempotency-key") ?? undefined, REPORT_IDEMPOTENCY_REQUIRED);
  return apiData(await updateAsset(ctx.orgId, ctx.params.id, ctx.body, key, ctx.actor));
}, { scope: "write" });

export const spec = {
  get: {
    path: "/api/v1/Accounting/FixedAsset/{id}",
    method: "GET",
    summary: "Anlagegut mit Abschreibungsplan je Jahr (geplant, gebucht), Ereignissen (AfA, Abgang, Storno, Gegenbuchung) und Buchwert",
    scope: "read",
    response: apiDataResponseSchema(fixedAssetDetailSchema),
    errors: [401, 403, 404, 409, 429],
    errorNotes: { 404: "Anlagegut nicht gefunden (auch Anlagegut einer fremden Firma).", 409: "NOT_ENABLED (Buchhaltung nicht eingeschaltet)." },
  },
  patch: {
    path: "/api/v1/Accounting/FixedAsset/{id}",
    method: "PATCH",
    summary: "Stammtext eines Anlageguts ändern: name, inventoryNo, note (null löscht). Betrag, Datum, Methode, Nutzungsdauer und Konto sind unveränderlich (andere Felder -> 400). Wiederholung mit gleichem Schlüssel = replayed. Idempotency-Key-Header ist Pflicht",
    scope: "write",
    request: { body: fixedAssetPatchBodySchema },
    response: apiDataResponseSchema(fixedAssetResultSchema),
    errors: [400, 401, 403, 404, 409, 429],
    errorNotes: { 400: "Idempotency-Key fehlt (Pflicht), Eingabe ungültig oder unveränderliches Feld im Rumpf.", 404: "Anlagegut nicht gefunden.", 409: "IDEMPOTENCY_CONFLICT, NOT_ENABLED u. a. (Code in error.reason)." },
  },
} satisfies Record<string, RouteSpec>;
