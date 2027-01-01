import { NextResponse } from "next/server";
import { z } from "zod";
import { createRecurringSchema } from "@/schemas";
import { createRecurring, RecurringError } from "@/domain/recurring/create";
import { getActiveOrg } from "@/lib/org";
import { dbInternal } from "@/lib/db";
import { TaxRateNotAllowedError } from "@/domain/settings/tax-rates";
import { describeError } from "@/lib/safe-error";
import { validationResponse } from "@/lib/http/validation-response";
import { requireSessionActor } from "@/lib/auth/require-session";

export const runtime = "nodejs";

export async function POST(req: Request) {
  try {
    const org = await getActiveOrg();
    const input = createRecurringSchema.parse(await req.json());
    const rec = await createRecurring(org.id, input, await requireSessionActor());
    return NextResponse.json({ id: rec.id, title: rec.title, nextRunDate: rec.nextRunDate }, { status: 201 });
  } catch (e) {
    if (e instanceof z.ZodError) {
      return validationResponse(e);
    }
    // Fix-Welle 12c (I2): sonst unter den generischen 400-Zweig gefallen — derselbe
    // Konflikt liefert am /api/v1-Zwilling bereits 409 (src/api/errors.ts).
    if (e instanceof TaxRateNotAllowedError) return NextResponse.json({ error: e.message }, { status: 409 });
    if (e instanceof RecurringError) return NextResponse.json({ error: e.message }, { status: 422 });
    console.error("POST /api/recurring:", describeError(e));
    return NextResponse.json({ error: "Abo konnte nicht angelegt werden." }, { status: 400 });
  }
}

export async function GET() {
  const org = await dbInternal.organization.findFirst();
  if (!org) return NextResponse.json([]);
  const recs = await dbInternal.recurringInvoice.findMany({
    where: { orgId: org.id },
    include: { customer: { select: { name: true } }, _count: { select: { invoices: true } } },
    orderBy: { createdAt: "desc" },
  });
  return NextResponse.json(recs);
}
