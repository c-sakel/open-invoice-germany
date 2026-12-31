import { NextResponse } from "next/server";
import { z } from "zod";
import { updateRecurringStatusSchema } from "@/schemas";
import { getActiveOrg } from "@/lib/org";
import { AuthRequiredError, authRequiredResponse, requireSessionActor } from "@/lib/auth/require-session";
import { updateRecurringInvoice } from "@/domain/recurring/update";
import { RecurringError } from "@/domain/recurring/create";
import { RecurringMissedPeriodsError, RecurringTimingChangeError } from "@/domain/recurring/errors";
import { NotFoundError, InvalidOperationError } from "@/domain/errors";
import { TaxRateNotAllowedError } from "@/domain/settings/tax-rates";
import { describeError } from "@/lib/safe-error";
import { validationResponse } from "@/lib/http/validation-response";

export const runtime = "nodejs";

/**
 * Reiner Statuswechsel (Task 1/2, unveraendert): `{ status }` allein. Fuer alle anderen
 * Felder (Titel/Rhythmus/Enddatum/maxRuns/… — Task 4, §43) `{ patch: {...} }` verwenden,
 * das an `updateRecurringInvoice` (Zod: `updateRecurringSchema`) geht. Beide Formen sind
 * ueber denselben Endpunkt erreichbar, damit das Bearbeiten-Formular NICHT zwei Routen
 * braucht.
 *
 * Fix-Welle (Nit): der reine Statuswechsel lief vorher an `updateRecurringInvoice` VORBEI
 * (direktes `prisma.recurringInvoice.updateMany`) — damit konnte ein ENDED-Abo ueber
 * diesen Pfad reaktiviert werden, ohne die maxRuns/issuedCount-Pruefung zu durchlaufen
 * (Bypass). Beide Formen gehen jetzt durch `updateRecurringInvoice`.
 */
export async function PATCH(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  try {
    const org = await getActiveOrg();
    const actor = await requireSessionActor();
    const body: unknown = await req.json();

    if (body && typeof body === "object" && "patch" in body) {
      const updated = await updateRecurringInvoice(org.id, id, (body as { patch: unknown }).patch, actor);
      return NextResponse.json(updated);
    }

    const { status, missedPeriods } = updateRecurringStatusSchema.parse(body);
    const updated = await updateRecurringInvoice(org.id, id, { status, ...(missedPeriods ? { missedPeriods } : {}) }, actor);
    return NextResponse.json({ id: updated.id, status: updated.status });
  } catch (e) {
    if (e instanceof AuthRequiredError) return authRequiredResponse();
    if (e instanceof z.ZodError) return validationResponse(e);
    if (e instanceof NotFoundError) return NextResponse.json({ error: e.message }, { status: 404 });
    if (e instanceof InvalidOperationError) return NextResponse.json({ error: e.message }, { status: 409 });
    // Fix-Welle 12c (I2): derselbe Konflikt liefert am /api/v1-Zwilling bereits 409
    // (src/api/errors.ts) — vorher fiel dieser Fall unter den generischen 400-Zweig.
    if (e instanceof TaxRateNotAllowedError) return NextResponse.json({ error: e.message }, { status: 409 });
    if (e instanceof RecurringTimingChangeError) return NextResponse.json({ error: e.message, reason: "TIMING_CHANGE_UNACKNOWLEDGED", details: e.details }, { status: 409 });
    if (e instanceof RecurringMissedPeriodsError) {
      return NextResponse.json({ error: e.message, reason: e.code, details: { missedCount: e.missedCount } }, { status: 409 });
    }
    if (e instanceof RecurringError) return NextResponse.json({ error: e.message }, { status: 400 });
    console.error("PATCH /api/recurring/[id]:", describeError(e));
    return NextResponse.json({ error: "Abo konnte nicht geändert werden." }, { status: 400 });
  }
}
