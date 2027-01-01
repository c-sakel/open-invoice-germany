import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { NotFoundError, ValidationError } from "@/domain/errors";
import { timeFilterOf } from "@/domain/time/query";
import { timeReportPdf } from "@/domain/time/report";
import { AuthRequiredError, authRequiredResponse, requireSessionActor } from "@/lib/auth/require-session";
import { getActiveOrg } from "@/lib/org";
import { describeError } from "@/lib/safe-error";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const invoiceParam = z.string().min(1).max(64);
const fail = (error: string, status: number) => NextResponse.json({ error }, { status, headers: { "cache-control": "no-store" } });

/** Stundennachweis als PDF: gefilterte Zeiten eines Kunden oder (`rechnung`) die Zeiten einer Rechnung. */
export async function GET(req: NextRequest) {
  try {
    await requireSessionActor();
  } catch (e) {
    if (e instanceof AuthRequiredError) return authRequiredResponse();
    throw e;
  }
  const raw = Object.fromEntries(new URL(req.url).searchParams);
  const invoice = raw.rechnung === undefined ? undefined : invoiceParam.safeParse(raw.rechnung);
  if (invoice !== undefined && !invoice.success) return fail("Rechnung nicht gefunden.", 404);
  try {
    const org = await getActiveOrg();
    const { pdf, filename } = await timeReportPdf(org.id, { ...timeFilterOf(raw), ...(invoice === undefined ? {} : { invoiceId: invoice.data }) });
    return new Response(new Uint8Array(pdf), { headers: { "content-type": "application/pdf", "content-disposition": `inline; filename="${filename}"`, "cache-control": "no-store" } });
  } catch (e) {
    if (e instanceof NotFoundError) return fail(e.message, 404);
    if (e instanceof ValidationError) return fail(e.message, 400);
    console.error("Stundennachweis:", describeError(e));
    return fail("Das PDF konnte nicht erstellt werden. Details stehen im Serverprotokoll.", 500);
  }
}
