import { NextResponse } from "next/server";
import { issuesText, type IssueLike } from "@/lib/forms/issue-text";

/**
 * Einzige Antwort der internen Routen (`/api/...`, nicht `/api/v1`) auf eine ungueltige Eingabe: `error` nennt Feld und Grund
 * und wird von jeder Oberflaeche angezeigt, `issues` bleibt der rohe Zod-Befund (Code und Pfad).
 */
export function validationResponse(e: { issues: readonly IssueLike[] }, headers?: HeadersInit): NextResponse {
  return NextResponse.json({ error: issuesText(e.issues), issues: e.issues }, { status: 400, headers });
}
