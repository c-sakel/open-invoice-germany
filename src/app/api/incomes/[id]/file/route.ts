/** GET /api/incomes/{id}/file — Originaldatei einer Einnahme aus der Oberfläche (nur als Anhang, nach Hash-Prüfung). */
import { getIncomeFile } from "@/domain/income/receive";
import { incomingDownload } from "@/lib/http/incoming-download";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  return incomingDownload((orgId) => getIncomeFile(orgId, id));
}
