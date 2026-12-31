/**
 * GET /api/pdf-assets/{version}/{file}: Teile von pdfjs-dist fuer die Seitenbilder eines Belegs am Handy (kein CDN). Nur die
 * feste Liste; Anmeldung verlangt der Proxy. `version` haelt den Zwischenspeicher des Browsers je Bibliotheksstand getrennt.
 * Die Policy gilt fuer den Worker selbst: Er liest fremde PDFs und darf nur Skripte dieser Adresse nachladen, sonst nichts.
 */
import { readFile } from "node:fs/promises";
import path from "node:path";
import { NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ROOT = path.join(process.cwd(), "node_modules", "pdfjs-dist");
const FILES = new Map([
  ["pdf.worker.min.mjs", path.join(ROOT, "legacy", "build", "pdf.worker.min.mjs")],
  // Bilder aus Scannern (JBIG2, JPEG 2000) ohne WebAssembly, das die Policy der Seiten sperrt.
  ["jbig2_nowasm_fallback.js", path.join(ROOT, "wasm", "jbig2_nowasm_fallback.js")],
  ["openjpeg_nowasm_fallback.js", path.join(ROOT, "wasm", "openjpeg_nowasm_fallback.js")],
]);

export async function GET(_req: Request, ctx: { params: Promise<{ version: string; file: string }> }): Promise<NextResponse> {
  const file = FILES.get((await ctx.params).file);
  if (file === undefined) return NextResponse.json({ error: "Datei nicht gefunden." }, { status: 404 });
  return new NextResponse(new Uint8Array(await readFile(file)), {
    headers: {
      "content-type": "text/javascript; charset=utf-8",
      "content-security-policy": "default-src 'none'; script-src 'self'",
      "x-content-type-options": "nosniff",
      "cache-control": "private, max-age=31536000, immutable",
    },
  });
}
