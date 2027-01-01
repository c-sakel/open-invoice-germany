import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { OutputDirError, resolveOutputDir, writeOutputFile } from "@/mcp/tools/output-dir";

const dir = mkdtempSync(path.join(os.tmpdir(), "oig-ausgabe-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("Dateiausgabe der MCP-Werkzeuge", () => {
  it("ersetzt in einem angegebenen Ordner nichts, gleicher Inhalt ist kein Fehler", () => {
    expect(writeOutputFile(dir, "RE-1.pdf", "eins", dir)).toBe(path.join(dir, "RE-1.pdf"));
    expect(() => writeOutputFile(dir, "RE-1.pdf", "eins", dir)).not.toThrow();
    expect(() => writeOutputFile(dir, "RE-1.pdf", "zwei", dir)).toThrow(OutputDirError);
    expect(readFileSync(path.join(dir, "RE-1.pdf"), "utf8")).toBe("eins");
    // Ohne Angabe (eigener Ordner exports/) ersetzt ein neuer Export den alten.
    writeOutputFile(dir, "RE-1.pdf", "zwei", undefined);
    expect(readFileSync(path.join(dir, "RE-1.pdf"), "utf8")).toBe("zwei");
  });

  it("folgt keiner Verknuepfung und nimmt nur vorhandene, absolute Ordner ohne ..", () => {
    writeFileSync(path.join(dir, "ziel"), "x");
    symlinkSync(path.join(dir, "ziel"), path.join(dir, "link.pdf"));
    expect(() => writeOutputFile(dir, "link.pdf", "x", dir)).toThrow(OutputDirError);
    for (const bad of ["exports", "../x", `${dir}/../x`, `${dir}/fehlt`]) expect(() => resolveOutputDir(bad), bad).toThrow(OutputDirError);
  });
});
