import { NextResponse } from "next/server";
import { z } from "zod";
import { getActiveOrg } from "@/lib/org";
import { setCustomerCustomFields, parseCustomerCustomFields } from "@/domain/customer/custom-fields";
import { NotFoundError, InvalidOperationError } from "@/domain/errors";
import { describeError } from "@/lib/safe-error";
import { validationResponse } from "@/lib/http/validation-response";
import { requireSessionActor } from "@/lib/auth/require-session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function mapError(e: unknown, routeLabel: string) {
  if (e instanceof z.ZodError) {
    return validationResponse(e);
  }
  if (e instanceof NotFoundError) {
    return NextResponse.json({ error: e.message }, { status: 404 });
  }
  if (e instanceof InvalidOperationError) {
    return NextResponse.json({ error: e.message }, { status: 409 });
  }
  console.error(routeLabel, describeError(e));
  return NextResponse.json({ error: "Interner Fehler" }, { status: 500 });
}

export async function PUT(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  try {
    const org = await getActiveOrg();
    const body = await req.json();
    const customer = await setCustomerCustomFields(org.id, id, body, await requireSessionActor());
    const customFields = await parseCustomerCustomFields(org.id, customer.customFieldsJson);
    return NextResponse.json({ customFields });
  } catch (e) {
    return mapError(e, "PUT /api/customers/[id]/custom-fields:");
  }
}
