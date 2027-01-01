import type { NextConfig } from "next";

// Die Typpruefung beim Bauen braucht rund 3 GB, Node gibt ihr auf Rechnern mit wenig Speicher nur 2 GB. Der Bau startet sie als
// eigenen Prozess, der NODE_OPTIONS erbt; eine eigene Vorgabe bleibt.
if (process.argv.includes("build") && !process.env.NODE_OPTIONS?.includes("max-old-space-size")) {
  process.env.NODE_OPTIONS = `${process.env.NODE_OPTIONS ?? ""} --max-old-space-size=6144`.trim();
}

const nextConfig: NextConfig = {
  poweredByHeader: false,
  // Der Bau prueft nur src/; Tests und Skripte prueft `npm run typecheck`. Spart beim Bauen rund 1,5 GB Arbeitsspeicher.
  typescript: { tsconfigPath: "tsconfig.build.json" },
  // Der Entwicklungsserver schreibt sonst die Angaben jeder Server-Aktion ins Protokoll, auch ein Passwort zur Bestaetigung.
  logging: { serverFunctions: false },
  // Nur im Container-Build (Dockerfile setzt NEXT_OUTPUT_STANDALONE=1): .next/standalone
  // enthaelt den Server und die per Tracing ermittelten Laufzeit-Abhaengigkeiten statt
  // des kompletten node_modules. Der native Betrieb (`npm run build && npm start`)
  // bleibt unveraendert — `next start` warnt sonst bei output: "standalone".
  output: process.env.NEXT_OUTPUT_STANDALONE === "1" ? "standalone" : undefined,
  // next/image wird nicht genutzt: keine Bildoptimierung, das Image braucht kein sharp/libvips.
  images: { unoptimized: true },
  // imapflow (Postfach-Abruf) und lib-fints (Kontoabruf) werden nicht gebuendelt: imapflow laedt Teile dynamisch nach, beide
  // bringen eigene Abhaengigkeiten mit; lib-fints bleibt so ein austauschbares Paket in node_modules.
  // pdfkit lädt .afm-Schriftdaten zur Laufzeit -> nicht ins Server-Bundle ziehen.
  serverExternalPackages: ["pdfkit", "imapflow", "lib-fints"],
  // Dateien, die zur Laufzeit relativ zu process.cwd() gelesen werden (Worker-Skript fuer fremde PDF-Anlagen,
  // Hinweise/Lizenztexte der Pruefartefakte): das Tracing erkennt sie nicht, auch nicht deren relative Importe.
  // Das Worker-Skript fuer fremde Mails importiert die MIME-Bibliothek selbst (kein Tracing ueber new Worker).
  outputFileTracingIncludes: {
    "/*": [
      "./src/workers/**/*",
      "./assets/einvoice-validation/**/*",
      "./node_modules/postal-mime/**/*",
      // Der Worker fuer Bank-Antworten importiert die FinTS-Bibliothek selbst (samt Abhaengigkeiten).
      "./node_modules/lib-fints/**/*",
      "./node_modules/fast-xml-parser/**/*",
      "./node_modules/fast-xml-builder/**/*",
      "./node_modules/@nodable/entities/**/*",
      "./node_modules/anynum/**/*",
      "./node_modules/is-unsafe/**/*",
      "./node_modules/path-expression-matcher/**/*",
      "./node_modules/strnum/**/*",
      "./node_modules/xml-naming/**/*",
      // Der Worker fuer die PDF-Textebene importiert die Bibliothek selbst (Legacy-Build fuer Node, ohne Canvas).
      "./node_modules/pdfjs-dist/legacy/**/*",
      "./node_modules/pdfjs-dist/package.json",
      // Seitenbilder am Handy: Bilder aus Scannern ohne WebAssembly (src/app/api/pdf-assets).
      "./node_modules/pdfjs-dist/wasm/*_nowasm_fallback.js",
      "./node_modules/pdfjs-dist/wasm/LICENSE_*",
    ],
  },
  // Sicherheitsheader fuer alle Antworten; die CSP setzt src/proxy.ts (zur Laufzeit per SECURITY_CSP schaltbar).
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "X-Frame-Options", value: "SAMEORIGIN" },
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
          { key: "Strict-Transport-Security", value: "max-age=31536000" },
        ],
      },
    ];
  },
  // Eindeutige Workspace-Wurzel (verhindert Fehl-Inferenz bei mehreren Lockfiles).
  turbopack: { root: import.meta.dirname },
};

export default nextConfig;
