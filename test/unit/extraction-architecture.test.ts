/** Architekturregeln der KI-Auslesung: ein Netzpunkt, keine Notizen, keine Antwortinhalte im Log. */
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(__dirname, "../..");
const TRANSPORT = path.join("src", "lib", "extraction", "transport.ts");

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = path.join(dir, name);
    if (name === "generated" || name === "node_modules") continue;
    if (statSync(p).isDirectory()) out.push(...walk(p));
    else if (/\.(ts|tsx|mjs)$/.test(name)) out.push(p);
  }
  return out;
}
const rel = (p: string) => path.relative(ROOT, p);
const read = (p: string) => readFileSync(p, "utf8");

describe("Architektur der KI-Auslesung", () => {
  it("nur transport.ts nutzt http(s).request oder fetch fuer die Auslesung", () => {
    const files = walk(path.join(ROOT, "src")).filter((f) => /extraction/.test(rel(f)) || /incoming[\\/]extract/.test(rel(f)));
    expect(files.length).toBeGreaterThan(3);
    const offenders = files
      .filter((f) => rel(f) !== TRANSPORT)
      .filter((f) => /\bhttps?\.request\s*\(|\bhttps?\.get\s*\(|\bfetch\s*\(|from\s+["']node:https?["']|from\s+["']undici["']|externalFetch|externalRequest|\bnet\.connect|\btls\.connect/.test(read(f)))
      .map(rel);
    expect(offenders).toEqual([]);
    const t = read(path.join(ROOT, TRANSPORT));
    expect(t).toMatch(/https\.request/);
    expect(t).toMatch(/extractionNetworkBlocked\(env\)\) throw new ExtractionError\("NETWORK_BLOCKED"\)/);
  });

  it("Adapter und Standard-Transport werden nur von einer festen Dateiliste verwendet", () => {
    const allowed = new Set([
      path.join("src", "lib", "extraction", "chat-completions.ts"),
      path.join("src", "lib", "extraction", "transport.ts"),
      path.join("src", "domain", "extraction", "settings.ts"),
      path.join("src", "domain", "incoming", "extract", "run.ts"),
    ]);
    const users = walk(path.join(ROOT, "src"))
      .filter((f) => /createChatCompletionsProvider|defaultExtractionTransport/.test(read(f)))
      .map(rel)
      .filter((f) => !allowed.has(f));
    // Neue Verwender (z. B. der Auslesedienst) muessen hier bewusst ergaenzt werden.
    expect(users).toEqual([]);
  });

  it("Auslesung kennt weder internalNote noch gibt sie Antwortinhalte per console aus", () => {
    const files = walk(path.join(ROOT, "src")).filter((f) => /extraction/.test(rel(f)) || /incoming[\\/]extract/.test(rel(f)));
    for (const f of files) {
      const src = read(f);
      expect(src, rel(f)).not.toMatch(/internalNote/);
      expect(src, rel(f)).not.toMatch(/console\.(log|info|debug)\s*\(/);
      // Fehler nur ueber describeError, nie das rohe Objekt oder die Antwort.
      for (const m of src.matchAll(/console\.(?:error|warn)\s*\(([^)]*)\)/g)) expect(m[1], rel(f)).toMatch(/describeError/);
    }
  });
});
