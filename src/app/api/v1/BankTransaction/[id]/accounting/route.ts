/** GET /api/v1/BankTransaction/{id}/accounting — Zuordnungsstand eines Umsatzes (Rest, Geldkonto, Zuordnungen, Kategorien). Nur lesend. */
import { withApi } from "@/api/auth";
import { apiData } from "@/api/response";
import { apiDataResponseSchema, type RouteSpec } from "@/api/spec";
import { readTransactionAccounting } from "@/api/bank-accounting-actions";
import { bankTransactionAccountingSchema } from "@/api/serializers/bank-accounting";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withApi<{ id: string }>(async (_req, ctx) => apiData(await readTransactionAccounting(ctx.orgId, ctx.params.id)), { scope: "read" });

export const spec = {
  get: {
    path: "/api/v1/BankTransaction/{id}/accounting",
    method: "GET",
    summary: "Zuordnungsstand eines Bankumsatzes: Rest, Geldkonto der IBAN, Zuordnungen (auch zurückgenommene), Zahlungs-Matches, zulässige Ziele und Kategorien, Gegenumsatz-Vorschläge für Umbuchungen. IBANs maskiert, kein Verwendungszweck",
    scope: "read",
    response: apiDataResponseSchema(bankTransactionAccountingSchema),
    errors: [401, 403, 404, 429],
  },
} satisfies Record<string, RouteSpec>;
