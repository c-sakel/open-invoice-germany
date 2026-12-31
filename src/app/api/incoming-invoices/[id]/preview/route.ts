/** GET /api/incoming-invoices/{id}/preview: Originaldatei zur Anzeige auf der Detailseite (nur PDF, PNG, JPEG; nach Hash-Prüfung). */
import { getIncomingFile } from "@/domain/incoming/files";
import { incomingPreview } from "@/lib/http/incoming-preview";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  return incomingPreview((orgId) => getIncomingFile(orgId, id, "original"));
}
