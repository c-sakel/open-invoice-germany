/** GET /api/v1/Accounting/BalanceCheck — Saldo-Abgleich: Auszugssalden gegen den Journalsaldo je Bank-Geldkonto. Nur lesend. */
import { withApi } from "@/api/auth";
import { apiData } from "@/api/response";
import { apiDataResponseSchema, type RouteSpec } from "@/api/spec";
import { readBalanceCheck } from "@/api/bank-accounting-actions";
import { balanceCheckSchema } from "@/api/serializers/bank-accounting";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withApi(async (_req, ctx) => apiData(await readBalanceCheck(ctx.orgId)), { scope: "read" });

export const spec = {
  get: {
    path: "/api/v1/Accounting/BalanceCheck",
    method: "GET",
    summary: "Saldo-Abgleich je Bank-Geldkonto: jüngster Auszugssaldo (CLBD, ITBD oder CLAV) gegen den Journalsaldo, Beginn der Abweichung, noch offene Umsätze und Umbuchungen bis dahin. Salden außerhalb des Wertebereichs (Warnung BALANCE_OUT_OF_RANGE beim Import) werden verworfen und fehlen hier. IBANs maskiert",
    scope: "read",
    response: apiDataResponseSchema(balanceCheckSchema),
    errors: [401, 403, 429],
  },
} satisfies Record<string, RouteSpec>;
