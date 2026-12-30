/** Architekturregeln der Plugins: ein Netzpunkt, kein nachgeladener Code, Geheimnisse nur in der Domain. */
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { RECEIPT_SOURCES } from "@/lib/plugin/registry";

const ROOT = path.resolve(__dirname, "../..");
function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = path.join(dir, name);
    if (name === "generated") return [];
    if (statSync(p).isDirectory()) return walk(p);
    return /\.tsx?$/.test(name) ? [p] : [];
  });
}
const files = walk(path.join(ROOT, "src"));
const rel = (p: string) => path.relative(ROOT, p).split(path.sep).join("/");
const read = (p: string) => readFileSync(p, "utf8");
const pluginFiles = files.filter((f) => /src\/(lib|domain|components)\/plugins?\//.test(rel(f)));

describe("Architektur der Plugins", () => {
  it("nur transport.ts erreicht das Netz", () => {
    expect(pluginFiles.length).toBeGreaterThan(8);
    const net = /\bfetch\s*\(|from\s+["'](?:node:)?(?:https?|net|tls)["']|lib\/http\/external/;
    expect(pluginFiles.filter((f) => net.test(read(f))).map(rel)).toEqual(["src/lib/plugin/transport.ts"]);
  });
  it("laedt keinen Code zur Laufzeit nach", () => {
    for (const f of pluginFiles) expect(read(f), rel(f)).not.toMatch(/\bimport\s*\(|\brequire\s*\(|\beval\s*\(|new Function/);
  });
  it("Plugins kennen weder Datenbank noch Domain", () => {
    for (const f of pluginFiles.filter((f) => rel(f).startsWith("src/lib/plugin/"))) expect(read(f), rel(f)).not.toMatch(/@\/(lib\/db|domain)\b/);
  });
  it("Geheimnisse und Tokens der Plugins werden nur in src/domain/plugin gelesen", () => {
    const users = files.filter((f) => /PLUGIN_SECRET_PURPOSE|readSecrets|readTokens|\.pluginConnection\b/.test(read(f))).map(rel);
    expect(users.filter((f) => !f.startsWith("src/domain/plugin/") && f !== "src/lib/crypto/secrets.ts")).toEqual([]);
  });
  it("Kennungen sind eindeutig, Rechnernamen fest", () => {
    expect(new Set(RECEIPT_SOURCES.map((p) => p.id)).size).toBe(RECEIPT_SOURCES.length);
    for (const p of RECEIPT_SOURCES) {
      expect(p.id).toMatch(/^[a-z0-9-]{1,60}$/);
      expect([...p.allowedHosts].every((h) => /^[a-z0-9.-]+\.[a-z]+$/.test(h))).toBe(true);
      for (const k of p.credentialKeys) expect(p.fields.map((f) => f.key)).toContain(k);
    }
  });
});
