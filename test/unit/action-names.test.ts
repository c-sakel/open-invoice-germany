/** Uebersetzung der Aktionskennung ueber das Manifest von Next.js; ohne Manifest gibt es keinen Namen (also nur Inhaber). */
import { mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { parseActionManifest, resolveActionName } from "@/lib/auth/action-names";

const dir = mkdtempSync(path.join(os.tmpdir(), "oig-manifest-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const manifest = (node: Record<string, unknown>) => JSON.stringify({ node, edge: {}, encryptionKey: "x" });

describe("Aktionsnamen", () => {
  it("liest Datei und Name; unvollstaendige Eintraege zaehlen nicht", () => {
    const names = parseActionManifest(manifest({ a1: { filename: "src/app/actions/invoices.ts", exportedName: "finalizeAction", workers: {} }, a2: { filename: "src/x.ts" }, a3: null }));
    expect([...names]).toEqual([["a1", { file: "src/app/actions/invoices.ts", name: "finalizeAction" }]]);
  });

  it("neue Eintraege werden erkannt, fehlende Datei und kaputter Inhalt ergeben null", () => {
    const file = path.join(dir, "m.json");
    writeFileSync(file, manifest({ a1: { filename: "src/a.ts", exportedName: "eins" } }));
    expect(resolveActionName("a1", file)).toEqual({ file: "src/a.ts", name: "eins" });
    expect(resolveActionName("a2", file)).toBeNull();
    writeFileSync(file, manifest({ a2: { filename: "src/a.ts", exportedName: "zwei" } }));
    utimesSync(file, new Date(), new Date(Date.now() + 5000));
    expect(resolveActionName("a2", file)).toEqual({ file: "src/a.ts", name: "zwei" });
    expect(resolveActionName("a1", file)).toBeNull();
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(resolveActionName("a2", path.join(dir, "fehlt.json"))).toBeNull();
    writeFileSync(path.join(dir, "kaputt.json"), "{");
    expect(resolveActionName("a2", path.join(dir, "kaputt.json"))).toBeNull();
    expect(log).toHaveBeenCalledTimes(2);
    log.mockRestore();
  });
});
