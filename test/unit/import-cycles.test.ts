/**
 * Importkreise: Laufen zwei Module im Kreis, haengt es von der Reihenfolge ab, ob eine Konstante schon da ist. Der Produktionsbau
 * laedt anders als die Tests und scheitert dann erst dort. Neue Kreise deshalb hier melden; die Liste darf nur kuerzer werden.
 */
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";

const SRC = path.resolve(__dirname, "../../src");
const KNOWN = [
  "domain/accounting/bank/money-accounts.ts domain/bank/recorded.ts domain/bank/suggest.ts",
  "domain/accounting/bank/targets/category.ts domain/accounting/cash/book.ts domain/accounting/cash/entry.ts",
  "domain/dunning/base-rate.ts domain/dunning/settings.ts",
  "domain/notifications/job.ts domain/scheduler/cleanup.ts domain/scheduler/jobs.ts domain/scheduler/loop.ts domain/scheduler/runner.ts domain/system/health.ts domain/system/watchdog.ts",
  "domain/recurring/auto-send.ts domain/recurring/run-parts.ts",
];

function resolve(from: string, spec: string): string | null {
  const base = spec.startsWith("@/") ? path.join(SRC, spec.slice(2)) : spec.startsWith(".") ? path.join(path.dirname(from), spec) : null;
  if (base === null) return null;
  return [`${base}.ts`, `${base}.tsx`, path.join(base, "index.ts"), base].find((f) => existsSync(f) && statSync(f).isFile()) ?? null;
}

function imports(file: string): string[] {
  const out: string[] = [];
  for (const m of readFileSync(file, "utf8").matchAll(/^(?:import|export)(?!\s+type)\s([^;]*?)from\s+"([^"]+)"/gm)) {
    const names = /^\{([^}]*)\}\s*$/.exec(m[1]!.trim())?.[1];
    if (names?.split(",").every((n) => n.trim() === "" || n.trim().startsWith("type "))) continue;
    const target = resolve(file, m[2]!);
    if (target) out.push(target);
  }
  return out;
}

it("es gibt keine neuen Importkreise", () => {
  const files = readdirSync(SRC, { recursive: true, encoding: "utf8" }).filter((f) => /\.tsx?$/.test(f) && !f.startsWith("generated")).map((f) => path.join(SRC, f));
  const graph = new Map(files.map((f) => [f, imports(f)]));
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const stack: string[] = [];
  const open = new Set<string>();
  const cycles: string[] = [];
  const visit = (v: string): void => {
    index.set(v, index.size);
    low.set(v, index.get(v)!);
    stack.push(v);
    open.add(v);
    for (const w of graph.get(v) ?? []) {
      if (!graph.has(w)) continue;
      if (!index.has(w)) {
        visit(w);
        low.set(v, Math.min(low.get(v)!, low.get(w)!));
      } else if (open.has(w)) low.set(v, Math.min(low.get(v)!, index.get(w)!));
    }
    if (low.get(v) !== index.get(v)) return;
    const part: string[] = [];
    for (let w = ""; w !== v; ) {
      w = stack.pop()!;
      open.delete(w);
      part.push(path.relative(SRC, w).split(path.sep).join("/"));
    }
    if (part.length > 1) cycles.push(part.sort().join(" "));
  };
  for (const f of files) if (!index.has(f)) visit(f);
  expect(cycles.sort()).toEqual(KNOWN);
});
