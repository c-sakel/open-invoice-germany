/**
 * Vorschau der Originaldatei eines Belegs zur Anzeige auf der Detailseite: die einzige Stelle, die eine fremde Datei
 * `inline` ausgibt. Nur PDF, PNG und JPEG; der Typ kommt aus den Magic Bytes und muss zum gespeicherten Typ passen.
 * XML, HTML, SVG und alles andere wird abgelehnt (Download bleibt ueber `download-headers.ts` moeglich).
 *
 * `sandbox` steht nur bei Bildern in der CSP: Der Test-Chromium zeigt ein PDF zwar auch mit `sandbox`, aeltere Browser
 * koennen den eingebauten PDF-Betrachter darin aber sperren. Der Verzicht oeffnet nichts: Der Typ steht fest (`nosniff`),
 * HTML entsteht hier nie, und ein PDF laeuft nur im abgeschotteten Betrachter des Browsers.
 */
import { NextResponse } from "next/server";
import { getActiveOrg } from "@/lib/org";
import { sniffMime } from "@/lib/attachments/mime";
import { ArchiveTamperedError, NotFoundError } from "@/domain/errors";
import type { IncomingFile } from "@/domain/incoming/files";
import { contentDispositionInline } from "./content-disposition";

export const PREVIEW_MIMES: ReadonlySet<string> = new Set(["application/pdf", "image/png", "image/jpeg"]);

/** Anzeigbarer Typ der Datei; null, wenn der Inhalt nicht passt. */
export function previewMime(file: Pick<IncomingFile, "bytes" | "mime">): string | null {
  const sniffed = sniffMime(file.bytes);
  return sniffed !== null && PREVIEW_MIMES.has(sniffed) && sniffed === file.mime ? sniffed : null;
}

export function previewHeaders(fileName: string, mime: string, byteLength: number): Record<string, string> {
  return {
    "content-type": mime,
    "content-length": String(byteLength),
    "content-disposition": contentDispositionInline(fileName),
    "x-content-type-options": "nosniff",
    "content-security-policy": `default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'${mime === "application/pdf" ? "" : "; sandbox"}`,
    "x-frame-options": "SAMEORIGIN",
    "cache-control": "private, no-store",
  };
}

/** Fehler als kurzer Text: Er erscheint im Anzeigerahmen bzw. im neuen Tab. */
function plain(text: string, status: number): NextResponse {
  return new NextResponse(text, { status, headers: { "content-type": "text/plain; charset=utf-8", "x-content-type-options": "nosniff", "cache-control": "private, no-store" } });
}

export async function incomingPreview(load: (orgId: string) => Promise<IncomingFile>): Promise<NextResponse> {
  try {
    const org = await getActiveOrg();
    const file = await load(org.id);
    const mime = previewMime(file);
    if (mime === null) return plain("Dieser Dateityp kann nicht angezeigt werden. Bitte die Originaldatei herunterladen.", 415);
    return new NextResponse(new Uint8Array(file.bytes), { headers: previewHeaders(file.fileName, mime, file.bytes.length) });
  } catch (e) {
    if (e instanceof NotFoundError) return plain("Nicht gefunden.", 404);
    if (e instanceof ArchiveTamperedError) return plain("Die Datei kann nicht angezeigt werden: Sie fehlt oder stimmt nicht mit ihrer Prüfsumme überein.", 500);
    console.error("GET incoming-invoices Vorschau:", e instanceof Error ? e.name : "unbekannt");
    return plain("Interner Fehler", 500);
  }
}
