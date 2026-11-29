/**
 * POST /api/v1/IncomingInvoice/{id}/extract — Kopfdaten auslesen (LOCAL: Datei bzw. PDF-Text auf diesem Server, AI: konfigurierter Auslesedienst).
 * Legt genau eine neue, unveraenderliche Ergebniszeile an; die Rechnung selbst aendert sich nie. Mit `Idempotency-Key` liefert eine
 * Wiederholung dieselbe Zeile ohne zweiten Aufruf des Auslesedienstes.
 */
import { withApi } from "@/api/auth";
import { apiData } from "@/api/response";
import { apiDataResponseSchema, type RouteSpec } from "@/api/spec";
import { withIncomingErrors } from "@/api/incoming-errors";
import { extractResultSchema, serializeExtractionRow } from "@/api/serializers/extraction";
import { NotFoundError } from "@/domain/errors";
import { extractIncoming } from "@/domain/incoming/extract/run";
import { loadIncomingExtractions } from "@/domain/incoming/extract/read";
import { extractInputSchema } from "@/schemas/extraction";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = withApi<{ id: string }>((_req, ctx) =>
  withIncomingErrors(async () => {
    const input = extractInputSchema.parse(ctx.body ?? {});
    const run = await extractIncoming(ctx.orgId, ctx.params.id, { mode: input.mode, trigger: "API", actor: ctx.actor });
    const row = (await loadIncomingExtractions(ctx.orgId, ctx.params.id)).find((r) => r.id === run.id);
    if (row === undefined) throw new NotFoundError("Eingangsrechnung nicht gefunden.");
    return apiData({ extraction: serializeExtractionRow(row), plausible: run.plausible });
  }),
{ scope: "write" });

export const spec = {
  extract: {
    path: "/api/v1/IncomingInvoice/{id}/extract",
    method: "POST",
    summary: "Kopfdaten auslesen (mode LOCAL oder AI); Ergebnis ist nur ein Vorschlag, die Rechnung wird nicht geändert. Header Idempotency-Key optional",
    scope: "write",
    request: { body: extractInputSchema },
    response: apiDataResponseSchema(extractResultSchema),
    errors: [400, 401, 403, 404, 409, 422, 429, 500, 502, 503],
    errorNotes: {
      409: "NOT_ENABLED (KI-Auslesung aus), E_INVOICE_AUTHORITATIVE (bei E-Rechnung gelten die Daten der Datei) oder STATUS_LOCKED (nur NEW und CHECKED); Code in error.reason.",
      422: "NO_CONTENT oder TOO_LARGE; Code in error.reason.",
      429: "LIMIT_REACHED (Tageslimit der KI-Auslesung) oder Anfragegrenze.",
      502: "Der Auslesedienst ist nicht erreichbar oder nicht freigegeben (HOST_NOT_ALLOWED, NETWORK_BLOCKED, AUTH, SERVER, TIMEOUT, INVALID_RESPONSE); fester Text, kein Antwortinhalt.",
      503: "Die Auslesung ist ausgelastet; später erneut versuchen (Retry-After).",
    },
  },
} satisfies Record<string, RouteSpec>;
