/**
 * /api/public/plugin/[id]/beleg — Belege aus der Browser-Erweiterung annehmen (POST) und den Schluessel pruefen (GET).
 * Ohne Sitzung; Zugang nur mit dem Schluessel des Plugins im Authorization-Header. Bewusst ohne CORS-Kopfzeilen: fremde
 * Webseiten koennen nichts einliefern, die Erweiterung darf es ueber ihre eigene Berechtigung.
 */
import { NextResponse } from "next/server";
import { ZodError } from "zod";
import { clientIpFromHeaders } from "@/lib/http/client-ip";
import { rateLimit, RateLimitError } from "@/lib/rate-limit";
import { MAX_INCOMING_REST_BODY_BYTES } from "@/domain/incoming/limits";
import { portalSecurityHeaders } from "@/domain/portal/http";
import { authorizePush, receivePushed, type PushAccess } from "@/domain/plugin/push";
import { PluginError, type PluginErrorCode } from "@/lib/plugin/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const STATUS: Partial<Record<PluginErrorCode, number>> = { DISABLED: 403, BUSY: 503, TOO_LARGE: 413 };

function reply(status: number, body: Record<string, string>): NextResponse {
  return NextResponse.json(body, { status, headers: portalSecurityHeaders() });
}

async function readBody(req: Request): Promise<unknown> {
  const declared = Number(req.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > MAX_INCOMING_REST_BODY_BYTES) throw new PluginError("TOO_LARGE");
  const chunks: Uint8Array[] = [];
  let total = 0;
  const reader = req.body?.getReader();
  while (reader) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_INCOMING_REST_BODY_BYTES) {
      await reader.cancel().catch(() => undefined);
      throw new PluginError("TOO_LARGE");
    }
    chunks.push(value);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
}

async function handle(req: Request, params: Promise<{ id: string }>, run: (access: PushAccess) => Promise<NextResponse>): Promise<NextResponse> {
  try {
    rateLimit(`plugin-push:${clientIpFromHeaders(req.headers) ?? "unbekannt"}`, { limit: 120, windowMs: 60_000 });
    const access = await authorizePush((await params).id, req.headers.get("authorization"));
    return access === null ? reply(401, { error: "UNAUTHORIZED" }) : await run(access);
  } catch (e) {
    if (e instanceof RateLimitError) return reply(429, { error: "RATE_LIMITED" });
    if (e instanceof PluginError) return reply(STATUS[e.code] ?? 422, { error: e.code });
    if (e instanceof ZodError || e instanceof SyntaxError) return reply(400, { error: "INVALID" });
    console.error("Belegannahme der Erweiterung fehlgeschlagen", e instanceof Error ? e.name : "unbekannt");
    return reply(500, { error: "INTERNAL" });
  }
}

type Ctx = { params: Promise<{ id: string }> };

export function GET(req: Request, ctx: Ctx): Promise<NextResponse> {
  return handle(req, ctx.params, async () => reply(200, { status: "OK" }));
}

export function POST(req: Request, ctx: Ctx): Promise<NextResponse> {
  return handle(req, ctx.params, async (access) => reply(200, { status: await receivePushed(access, await readBody(req)) }));
}
