/** GET /api/incomes/{id}/preview — Originaldatei einer Einnahme zur Anzeige neben dem Formular (nur PDF, PNG, JPEG; nach Hash-Prüfung). */
import { getIncomeFile } from "@/domain/income/receive";
import { incomingPreview } from "@/lib/http/incoming-preview";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  return incomingPreview((orgId) => getIncomeFile(orgId, id));
}
