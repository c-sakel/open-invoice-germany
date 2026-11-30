/** GET /api/v1/Accounting/MoneyAccount — Geldkonten (Bank und Kasse) mit maskierter IBAN und IBANs ohne Konto. Zuordnen nur in der Oberfläche. */
import { withApi } from "@/api/auth";
import { apiData } from "@/api/response";
import { apiDataResponseSchema, type RouteSpec } from "@/api/spec";
import { readMoneyAccounts } from "@/api/bank-accounting-actions";
import { moneyAccountListSchema } from "@/api/serializers/bank-accounting";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withApi(async (_req, ctx) => apiData(await readMoneyAccounts(ctx.orgId)), { scope: "read" });

export const spec = {
  list: {
    path: "/api/v1/Accounting/MoneyAccount",
    method: "GET",
    summary: "Geldkonten (Bank, Kasse) mit maskierter IBAN und der Angabe, ob schon gebucht wurde (dann ist die IBAN gesperrt), dazu IBANs aus Importen ohne Geldkonto. Die Zuordnung einer IBAN gibt es nur in der Oberfläche",
    scope: "read",
    response: apiDataResponseSchema(moneyAccountListSchema),
    errors: [401, 403, 429],
  },
} satisfies Record<string, RouteSpec>;
