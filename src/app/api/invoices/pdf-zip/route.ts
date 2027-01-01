import { z } from "zod";
import { NextResponse } from "next/server";
import { NotFoundError } from "@/domain/errors";
import { invoicePdfZip } from "@/domain/invoice/pdf-zip";
import { berlinDateKey } from "@/lib/berlin-time";
import { validationResponse } from "@/lib/http/validation-response";
import { getActiveOrg } from "@/lib/org";
import { rateLimit, RateLimitError } from "@/lib/rate-limit";
import { describeError } from "@/lib/safe-error";

export const runtime = "nodejs";

const NO_STORE = { "cache-control": "no-store" };

/** PDFs der ausgewaehlten Rechnungen als ZIP: `?ids=a,b,c`, hoechstens 50. */
export async function GET(req: Request) {
  try {
    const org = await getActiveOrg();
    rateLimit(`invoice-pdf-zip:${org.id}`, { limit: 10, windowMs: 60_000 });
    const ids = (new URL(req.url).searchParams.get("ids") ?? "").split(",").filter(Boolean);
    const { bytes } = await invoicePdfZip(org.id, ids);
    return new Response(new Uint8Array(bytes), {
      headers: {
        ...NO_STORE,
        "content-type": "application/zip",
        "content-disposition": `attachment; filename="rechnungen-${berlinDateKey(new Date())}.zip"`,
        "x-content-type-options": "nosniff",
      },
    });
  } catch (e) {
    if (e instanceof z.ZodError) return validationResponse(e, NO_STORE);
    if (e instanceof NotFoundError) return NextResponse.json({ error: e.message }, { status: 404, headers: NO_STORE });
    if (e instanceof RateLimitError) {
      return NextResponse.json({ error: "Zu viele Anfragen. Bitte kurz warten." }, { status: 429, headers: { ...NO_STORE, "retry-after": String(Math.ceil(e.retryAfterMs / 1000)) } });
    }
    console.error("[pdf-zip]", describeError(e));
    return NextResponse.json({ error: "Das ZIP ließ sich nicht erstellen." }, { status: 500, headers: NO_STORE });
  }
}
