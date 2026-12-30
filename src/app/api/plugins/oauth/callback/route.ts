/**
 * GET /api/plugins/oauth/callback — Rueckkehr von der Anmeldung beim Anbieter. Verlangt eine Sitzung und einen
 * einmaligen `state`; leitet mit festem Code auf die Einstellungen zurueck. Code und Fehlertexte werden nie protokolliert.
 */
import { AuthRequiredError, authRequiredResponse, requireActionOrg, requireSessionActor } from "@/lib/auth/require-session";
import { finishPluginConnect, pluginOrigin } from "@/domain/plugin/connect";
import { PluginError } from "@/lib/plugin/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function back(req: Request, path: string): Response {
  return new Response(null, { status: 303, headers: { Location: new URL(path, pluginOrigin() ?? req.url).toString(), "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" } });
}

export async function GET(req: Request): Promise<Response> {
  try {
    const org = await requireActionOrg();
    const actor = await requireSessionActor();
    const q = new URL(req.url).searchParams;
    const r = await finishPluginConnect(org.id, { state: q.get("state"), code: q.get("code") }, actor);
    return back(req, `/einstellungen/plugins/${r.pluginId}?${r.error ? `fehler=${r.error.code}` : "verbunden=1"}`);
  } catch (e) {
    if (e instanceof AuthRequiredError) return authRequiredResponse();
    if (e instanceof PluginError) return back(req, "/einstellungen/plugins");
    console.error("Plugin-Anmeldung fehlgeschlagen", e instanceof Error ? e.name : "unbekannt");
    return back(req, "/einstellungen/plugins");
  }
}
