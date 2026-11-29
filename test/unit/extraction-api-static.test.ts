/** Statische Regel: REST und MCP lesen nie Schluessel/Geheimnisse der KI-Auslesung und schreiben keine Einstellungen. */
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(__dirname, "../..");

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = path.join(dir, name);
    if (statSync(p).isDirectory()) out.push(...walk(p));
    else if (/\.(ts|tsx)$/.test(name)) out.push(p);
  }
  return out;
}

describe("REST/MCP der Auslesung", () => {
  const files = [...walk(path.join(ROOT, "src", "app", "api")), ...walk(path.join(ROOT, "src", "mcp")), ...walk(path.join(ROOT, "src", "api"))];

  it("kein Route-/MCP-/Serializer-Code liest apiKeyEnc oder ruft die Schreibfunktionen der Einstellungen", () => {
    expect(files.length).toBeGreaterThan(50);
    const offenders = files
      .filter((f) => /apiKeyEnc|saveExtractionSettings|enableExtraction|disableExtraction|testExtractionConnection|loadExtractionConfig/.test(readFileSync(f, "utf8")))
      .map((f) => path.relative(ROOT, f));
    expect(offenders).toEqual([]);
  });

  it("der Status-Serializer gibt weder Schluessel noch volle Adresse aus", () => {
    const src = readFileSync(path.join(ROOT, "src", "api", "serializers", "extraction.ts"), "utf8");
    const fn = /export function serializeExtractionStatus[\s\S]*?\n}\n/.exec(src)?.[0] ?? "";
    expect(fn).not.toBe("");
    expect(fn).not.toMatch(/endpointUrl|apiKey/);
  });
});
