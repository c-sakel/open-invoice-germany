/**
 * Gemeinsamer Ablauf der CSV-Routen der Auswertungen: Sitzung und Organisation prüfen, Parameter mit Zod lesen, Bericht
 * rechnen (Freigabe der Buchhaltung prüft der Dienst) und als Datei ausliefern. Feste Fehlertexte; Dateinamen nur aus
 * validierten Zahlen und Zeitraumschlüsseln. Nichts wird geschrieben.
 */
import { NextResponse } from "next/server";
import { AuthRequiredError, authRequiredResponse, requireSessionActor } from "@/lib/auth/require-session";
import { getActiveOrg } from "@/lib/org";
import { describeError } from "@/lib/safe-error";
import { csvResponse } from "@/lib/http/csv-response";
import { AccountingError } from "@/domain/accounting/errors";
import { assertReportsEnabled, reportErrorMessage } from "./report-core";

const NO_STORE = { "cache-control": "no-store" } as const;

export function badRequest(): NextResponse {
  return NextResponse.json({ error: "Ungültige Anfrage." }, { status: 400, headers: NO_STORE });
}

/** Ablauf mit Sitzung und Organisation; `build` liefert die Antwort oder wirft. */
export async function withReportCsv(build: (orgId: string) => Promise<NextResponse>): Promise<NextResponse> {
  try {
    await requireSessionActor();
  } catch (e) {
    if (e instanceof AuthRequiredError) return authRequiredResponse() as NextResponse;
    throw e;
  }
  try {
    const org = await getActiveOrg();
    await assertReportsEnabled(org.id);
    return await build(org.id);
  } catch (e) {
    if (e instanceof AccountingError) {
      return NextResponse.json({ error: reportErrorMessage(e.code, e.details) }, { status: e.code === "VALIDATION" ? 400 : 409, headers: NO_STORE });
    }
    console.error("Auswertung CSV:", describeError(e));
    return NextResponse.json({ error: "Die Datei konnte nicht erstellt werden. Details stehen im Serverprotokoll." }, { status: 500, headers: NO_STORE });
  }
}

export { csvResponse };

/** ZM-Datei für das Portal: UTF-8 ohne BOM, Zeilenende laut Importformat, als Anhang. */
export function zmPortalResponse(bytes: Uint8Array, filename: string): NextResponse {
  if (!/^[A-Za-z0-9._-]+$/.test(filename)) throw new Error("Ungueltiger Dateiname");
  return new NextResponse(Buffer.from(bytes), {
    status: 200,
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "x-content-type-options": "nosniff",
      "content-disposition": `attachment; filename="${filename}"`,
      "cache-control": "no-store",
    },
  });
}

/** ZIP als Anhang (Journal-Export). */
export function zipResponse(bytes: Uint8Array, filename: string): NextResponse {
  if (!/^[A-Za-z0-9._-]+$/.test(filename)) throw new Error("Ungueltiger Dateiname");
  return new NextResponse(Buffer.from(bytes), {
    status: 200,
    headers: {
      "content-type": "application/zip",
      "x-content-type-options": "nosniff",
      "content-disposition": `attachment; filename="${filename}"`,
      "cache-control": "no-store",
    },
  });
}
