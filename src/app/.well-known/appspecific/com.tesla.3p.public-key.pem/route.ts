/** Oeffentlicher Schluessel, den Tesla bei der Registrierung der Anwendung abruft (Belegquelle Tesla). Ohne Einrichtung 404. */
import { dbInternal } from "@/lib/db";
import { getPluginPublicKey } from "@/domain/plugin/connect";
import { teslaPlugin } from "@/lib/plugin/tesla";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
  const org = await dbInternal.organization.findFirst({ orderBy: { createdAt: "asc" }, select: { id: true } });
  const pem = org ? await getPluginPublicKey(org.id, teslaPlugin.id) : null;
  if (pem === null) return new Response("Nicht gefunden.", { status: 404, headers: { "Cache-Control": "no-store", "Content-Type": "text/plain; charset=utf-8" } });
  return new Response(pem, { headers: { "Content-Type": "application/x-pem-file", "Cache-Control": "public, max-age=300" } });
}
