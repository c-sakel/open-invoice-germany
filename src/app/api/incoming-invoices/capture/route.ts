/**
 * POST /api/incoming-invoices/capture — Kameraaufnahme: mehrere JPEG-Seiten (`page`, mehrfach, Reihenfolge = Seiten)
 * und `docType` als `multipart/form-data`; die Annahme macht daraus ein PDF-Original. Session-Auth, Same-Origin,
 * Content-Type, Content-Length (Pflicht, höchstens 15 MB + 64 KB) VOR `formData()`. Antwort wie der Upload.
 */
import { getActiveOrg } from "@/lib/org";
import { AuthRequiredError, authRequiredResponse, requireSessionActor } from "@/lib/auth/require-session";
import { isSameOriginRequest } from "@/lib/http/same-origin";
import { jsonNoStore } from "@/lib/http/account-route";
import { RateLimitError, rateLimit } from "@/lib/rate-limit";
import { receiveIncomingCapture } from "@/domain/incoming/capture";
import { incomingDocTypeSchema } from "@/schemas/incoming";
import { CaptureError, IncomingBusyError, IncomingDuplicateError, IncomingFormatError } from "@/domain/incoming/errors";
import { INCOMING_RECEIVE_PER_MINUTE, MAX_CAPTURE_PAGES, MAX_INCOMING_BYTES } from "@/domain/incoming/limits";
import { serializeReceiveResult } from "@/api/serializers/incoming";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MULTIPART_OVERHEAD = 64 * 1024;
const TOO_LARGE = "Aufnahme zu groß (höchstens 15 MB).";

export async function POST(req: Request) {
  if (!isSameOriginRequest(req)) return jsonNoStore({ error: "Anfrage nicht zulässig." }, { status: 403 });
  try {
    const actor = await requireSessionActor();
    if (!/^multipart\/form-data\s*;/i.test((req.headers.get("content-type") ?? "").trim())) {
      return jsonNoStore({ error: "Content-Type muss multipart/form-data sein." }, { status: 415 });
    }
    const rawLength = req.headers.get("content-length");
    if (rawLength === null) return jsonNoStore({ error: "Content-Length fehlt." }, { status: 411 });
    const length = Number(rawLength);
    if (rawLength.trim() === "" || !Number.isFinite(length) || length < 0) return jsonNoStore({ error: "Ungültige Anfragelänge." }, { status: 400 });
    if (length > MAX_INCOMING_BYTES + MULTIPART_OVERHEAD) return jsonNoStore({ error: TOO_LARGE }, { status: 413 });
    const org = await getActiveOrg();
    rateLimit(`incoming-capture-route:${org.id}`, { limit: INCOMING_RECEIVE_PER_MINUTE, windowMs: 60_000 });
    const form = await req.formData();
    const files = form.getAll("page");
    if (files.length === 0 || !files.every((f): f is File => f instanceof File)) {
      return jsonNoStore({ error: "Keine Seite übermittelt." }, { status: 400 });
    }
    if (files.length > MAX_CAPTURE_PAGES) return jsonNoStore({ error: new CaptureError("TOO_MANY_PAGES").message, code: "TOO_MANY_PAGES" }, { status: 422 });
    const rawType = form.get("docType");
    const docType = incomingDocTypeSchema.safeParse(typeof rawType === "string" && rawType !== "" ? rawType : "INVOICE");
    if (!docType.success) return jsonNoStore({ error: "Belegtyp nicht zulässig." }, { status: 400 });
    let total = 0;
    for (const f of files) total += f.size;
    if (total > MAX_INCOMING_BYTES) return jsonNoStore({ error: TOO_LARGE }, { status: 413 });
    const pages = await Promise.all(files.map(async (f) => Buffer.from(await f.arrayBuffer())));
    const result = await receiveIncomingCapture(org.id, pages, { docType: docType.data, actor });
    return jsonNoStore({ result: serializeReceiveResult(result) }, { status: 201 });
  } catch (e) {
    if (e instanceof AuthRequiredError) return authRequiredResponse();
    if (e instanceof CaptureError) {
      return jsonNoStore({ error: e.message, code: e.code }, { status: e.code === "PAGE_TOO_LARGE" ? 413 : 422 });
    }
    if (e instanceof IncomingFormatError) return jsonNoStore({ error: e.message, code: e.code }, { status: e.code === "TOO_LARGE" ? 413 : 422 });
    if (e instanceof IncomingDuplicateError) {
      return jsonNoStore({ error: e.message, code: "ALREADY_RECEIVED", incomingInvoiceId: e.existingId }, { status: 409 });
    }
    if (e instanceof IncomingBusyError) return jsonNoStore({ error: e.message, code: "BUSY" }, { status: 503, headers: { "Retry-After": "10" } });
    if (e instanceof RateLimitError) {
      return jsonNoStore({ error: "Zu viele Uploads — bitte kurz warten." }, { status: 429, headers: { "Retry-After": String(Math.ceil(e.retryAfterMs / 1000)) } });
    }
    console.error("POST /api/incoming-invoices/capture:", e instanceof Error ? e.name : "unbekannt");
    return jsonNoStore({ error: "Interner Fehler" }, { status: 500 });
  }
}
