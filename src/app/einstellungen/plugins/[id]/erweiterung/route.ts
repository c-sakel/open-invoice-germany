/** Lädt die Browser-Erweiterung eines Plugins als ZIP herunter (nur mit Sitzung). */
import { NextResponse } from "next/server";
import { AuthRequiredError, authRequiredResponse, requireSessionActor } from "@/lib/auth/require-session";
import { zipResponse } from "@/components/accounting/report/report-csv";
import { buildExtensionZip } from "@/domain/plugin/extension-zip";
import { findPlugin } from "@/lib/plugin/registry";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }): Promise<NextResponse> {
  try {
    await requireSessionActor();
  } catch (e) {
    if (e instanceof AuthRequiredError) return authRequiredResponse() as NextResponse;
    throw e;
  }
  const plugin = findPlugin((await ctx.params).id);
  if (plugin?.kind !== "PUSH") return NextResponse.json({ error: "Nicht gefunden." }, { status: 404 });
  return zipResponse(await buildExtensionZip(plugin), plugin.extension.downloadName);
}
