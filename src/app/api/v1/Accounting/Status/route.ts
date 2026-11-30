/** GET /api/v1/Accounting/Status — Einrichtung, Schalter, Geschaeftsjahre und Aufgabenzaehler (nur lesend, keine Umgebungswerte). */
import { withApi } from "@/api/auth";
import { apiData } from "@/api/response";
import { apiDataResponseSchema, type RouteSpec } from "@/api/spec";
import { accountingStatusSchema, serializeAccountingStatus } from "@/api/serializers/accounting";
import { getAccountingStatus } from "@/domain/accounting/settings";
import { getTimeliness } from "@/domain/accounting/timeliness";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withApi(async (_req, ctx) => apiData(serializeAccountingStatus(await getAccountingStatus(ctx.orgId), await getTimeliness(ctx.orgId, { now: new Date() }))), { scope: "read" });

export const spec = {
  get: {
    path: "/api/v1/Accounting/Status",
    method: "GET",
    summary: "Buchhaltungsstatus: eingerichtet, eingeschaltet, Kontenrahmen, Geschäftsjahre, Zähler der Buchungsaufgaben je Status, Hinweis zur Zeitnähe. Einrichten, Einschalten und Nachbuchen gibt es nur in der Oberfläche.",
    scope: "read",
    response: apiDataResponseSchema(accountingStatusSchema),
    errors: [401, 403, 429],
  },
} satisfies Record<string, RouteSpec>;
