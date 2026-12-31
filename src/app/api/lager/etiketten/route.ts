import { NextResponse } from "next/server";
import { ZodError, z } from "zod";
import { planLabels } from "@/domain/stock/labels";
import { NotFoundError } from "@/domain/errors";
import { AuthRequiredError, authRequiredResponse, requireActionOrg } from "@/lib/auth/require-session";
import { validationResponse } from "@/lib/http/validation-response";
import { renderLabelPdf } from "@/lib/label/label-pdf";
import { describeError } from "@/lib/safe-error";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "cache-control": "no-store" };

/**
 * `POST /api/lager/etiketten`: Etiketten drucken. JSON liefert die Vorschau einer Seite (`{ page, pages, notices }`,
 * `?seite=1`), ein Formular mit dem Feld `auftrag` (derselbe Auftrag als JSON) liefert das PDF. Beide zeichnen dieselben
 * Elemente. Es wird nichts gespeichert.
 */
export async function POST(req: Request) {
  try {
    const org = await requireActionOrg();
    if ((req.headers.get("content-type") ?? "").includes("application/json")) {
      const plan = await planLabels(org.id, await req.json());
      const index = z.coerce.number().int().min(1).catch(1).parse(new URL(req.url).searchParams.get("seite")) - 1;
      return NextResponse.json({ page: plan.pages[Math.min(index, plan.pages.length - 1)], pages: plan.pages.length, notices: plan.notices }, { headers: NO_STORE });
    }
    const order = (await req.formData()).get("auftrag");
    const plan = await planLabels(org.id, JSON.parse(typeof order === "string" ? order : "null"));
    const pdf = await renderLabelPdf(plan.pages);
    return new Response(new Uint8Array(pdf), { headers: { ...NO_STORE, "content-type": "application/pdf", "content-disposition": 'inline; filename="etiketten.pdf"' } });
  } catch (e) {
    if (e instanceof AuthRequiredError) return authRequiredResponse();
    if (e instanceof ZodError) return validationResponse(e, NO_STORE);
    if (e instanceof NotFoundError) return NextResponse.json({ error: e.message }, { status: 404, headers: NO_STORE });
    if (e instanceof SyntaxError || e instanceof TypeError) return NextResponse.json({ error: "Der Druckauftrag ist unlesbar." }, { status: 400, headers: NO_STORE });
    console.error("POST /api/lager/etiketten:", describeError(e));
    return NextResponse.json({ error: "Die Etiketten konnten nicht erstellt werden." }, { status: 500, headers: NO_STORE });
  }
}
