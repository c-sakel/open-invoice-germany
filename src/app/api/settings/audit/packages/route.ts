/** GET /api/settings/audit/packages: Stand der Prüfpakete, fuer die Fortschrittsanzeige (nur Inhaber). */
import { NextResponse } from "next/server";
import { getActiveOrg } from "@/lib/org";
import { listAuditPackages } from "@/domain/audit/packages";
import { describeError } from "@/lib/safe-error";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const org = await getActiveOrg();
    return NextResponse.json({ packages: await listAuditPackages(org.id) }, { headers: { "cache-control": "private, no-store" } });
  } catch (e) {
    console.error("GET /api/settings/audit/packages:", describeError(e));
    return NextResponse.json({ error: "Der Stand ließ sich nicht laden." }, { status: 500 });
  }
}
