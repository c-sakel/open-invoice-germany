/**
 * POST /api/shops/{id}/file: Bericht von Amazon hochladen (`multipart/form-data` mit `file`), aus der Oberfläche.
 * Session-Auth über `src/proxy.ts`; die Organisation kommt aus der Sitzung. Prüfreihenfolge wie `/api/incomes`.
 */
import { shopRunText } from "@/components/shop/shop-ui";
import { NotFoundError, ValidationError } from "@/domain/errors";
import { importAmazonFile } from "@/domain/shop/run";
import { shopErrorText } from "@/domain/shop/texts";
import { AuthRequiredError, authRequiredResponse, requireSessionActor } from "@/lib/auth/require-session";
import { jsonNoStore } from "@/lib/http/account-route";
import { isSameOriginRequest } from "@/lib/http/same-origin";
import { getActiveOrg } from "@/lib/org";
import { RateLimitError, rateLimit } from "@/lib/rate-limit";
import { MAX_AMAZON_BYTES } from "@/lib/shop/amazon-file";
import { ShopError } from "@/lib/shop/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MULTIPART_OVERHEAD = 64 * 1024;
const TOO_LARGE = "Datei zu groß (höchstens 20 MB).";

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!isSameOriginRequest(req)) return jsonNoStore({ error: "Anfrage nicht zulässig." }, { status: 403 });
  try {
    if (!/^multipart\/form-data\s*;/i.test((req.headers.get("content-type") ?? "").trim())) return jsonNoStore({ error: "Content-Type muss multipart/form-data sein." }, { status: 415 });
    const rawLength = req.headers.get("content-length");
    if (rawLength === null) return jsonNoStore({ error: TOO_LARGE }, { status: 413 });
    const length = Number(rawLength);
    if (rawLength.trim() === "" || !Number.isFinite(length) || length < 0) return jsonNoStore({ error: "Ungültige Anfragelänge." }, { status: 400 });
    if (length > MAX_AMAZON_BYTES + MULTIPART_OVERHEAD) return jsonNoStore({ error: TOO_LARGE }, { status: 413 });
    const org = await getActiveOrg();
    rateLimit(`shop-file:${org.id}`, { limit: 20, windowMs: 60_000 });
    const file = (await req.formData()).get("file");
    if (!(file instanceof File)) return jsonNoStore({ error: "Keine Datei übermittelt." }, { status: 400 });
    if (file.size > MAX_AMAZON_BYTES) return jsonNoStore({ error: TOO_LARGE }, { status: 413 });
    const r = await importAmazonFile(org.id, (await params).id, new Uint8Array(await file.arrayBuffer()), await requireSessionActor());
    if (r.locked) return jsonNoStore({ error: "Gerade läuft ein Abruf. Versuch es gleich noch einmal." }, { status: 409 });
    if (r.result.error !== null) return jsonNoStore({ error: shopErrorText(r.result.error) }, { status: 422 });
    return jsonNoStore({ message: shopRunText(r.result) }, { status: 200 });
  } catch (e) {
    if (e instanceof AuthRequiredError) return authRequiredResponse();
    if (e instanceof ShopError) return jsonNoStore({ error: shopErrorText(e.code) }, { status: 422 });
    if (e instanceof NotFoundError) return jsonNoStore({ error: e.message }, { status: 404 });
    if (e instanceof ValidationError) return jsonNoStore({ error: e.message }, { status: 422 });
    if (e instanceof RateLimitError) return jsonNoStore({ error: "Zu viele Dateien auf einmal. Bitte kurz warten." }, { status: 429, headers: { "Retry-After": String(Math.ceil(e.retryAfterMs / 1000)) } });
    console.error("POST /api/shops/[id]/file:", e instanceof Error ? e.name : "unbekannt");
    return jsonNoStore({ error: "Interner Fehler" }, { status: 500 });
  }
}
