/**
 * POST /api/v1/Recurring/{id}/run — faellige Rechnung fuer EIN Abo sofort erzeugen.
 * Task 3, task-3-facts.md: ruft exakt `emitRecurringNow` (dieselbe Domain-Funktion wie
 * das MCP-Tool `run_recurring`). Kein Basis-Ressourcen-Endpunkt `/api/v1/Recurring`
 * (Liste/Anlegen) ist Teil dieses Tasks — task-3-facts.md nennt nur "recurring
 * update/run" (siehe /state fuer den Status-Wrapper um `updateRecurringInvoice`).
 * `emitRecurringNow` kennt keinen eigenen orgId-Guard (Signatur `(recurringId, opts)`) —
 * die Route prueft die Organisationszugehoerigkeit deshalb selbst vorab.
 *
 * Fix-Runde 1 (Koordinator-Befund 2): liefert das erzeugte DOKUMENT — die vollstaendige
 * neu erzeugte Rechnung (statt {invoiceId,number,finalized,periodDate}) — `run`
 * "returns a document" (Koordinator-Wortlaut); `spec.response` nutzt `invoiceSchema`.
 * Das Abo selbst (Recurring) bleibt unveraendert ueber `GET /api/v1/Recurring/{id}`
 * abrufbar (`lastRunAt`/`issuedCount`/`nextRunDate` zeigen den Lauf).
 */
import { withApi } from "@/api/auth";
import { apiData } from "@/api/response";
import { apiDataResponseSchema, type RouteSpec } from "@/api/spec";
import { serializeInvoice, invoiceSchema } from "@/api/serializers/invoice";
import { z } from "zod";
import { emitRecurringNow, isSkipped } from "@/domain/recurring/run";
import { prisma } from "@/lib/db";
import { NotFoundError } from "@/domain/errors";
import { requireScope } from "@/domain/api-key/verify";

export const runtime = "nodejs";

/** Phase 18f: Abo nur mit verbrauchsabhaengigen Positionen und ohne Verbrauch im Zeitraum. */
const skippedRunSchema = z.object({ skipped: z.literal(true), periodDate: z.string() });
export const dynamic = "force-dynamic";

export const POST = withApi<{ id: string }>(async (_req, ctx) => {
  const existing = await prisma.recurringInvoice.findFirst({ where: { id: ctx.params.id, orgId: ctx.orgId }, select: { id: true, autoSend: true } });
  if (!existing) throw new NotFoundError("Abo nicht gefunden.");
  // Der Lauf versendet dann sofort eine E-Mail.
  if (existing.autoSend) requireScope(ctx.apiKey, "send");
  const result = await emitRecurringNow(ctx.params.id, { actor: ctx.actor });
  if (isSkipped(result)) return apiData({ skipped: true as const, periodDate: result.periodDate.toISOString() }, 200);
  const invoice = await prisma.invoice.findUniqueOrThrow({ where: { id: result.invoiceId }, include: { lines: { orderBy: { position: "asc" } } } });
  return apiData(serializeInvoice(invoice, new Set(["lines"])), 201);
}, { scope: "write" });

export const spec = {
  create: {
    path: "/api/v1/Recurring/{id}/run",
    method: "POST",
    summary: "Fällige Rechnung für ein Abo sofort erzeugen (liefert die erzeugte Rechnung mit Positionen; bei Sammelrechnung gemeinsam mit den Abos der Gruppe, Herkunft je Position in lines[].recurringInvoiceId; ohne Verbrauch im Zeitraum 200 mit skipped)",
    scope: "write",
    response: apiDataResponseSchema(z.union([invoiceSchema, skippedRunSchema])),
    errors: [401, 403, 404, 409, 429],
  },
} satisfies Record<string, RouteSpec>;
