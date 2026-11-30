/** Statische Regel: Journal-Kopf, -Zeilen und Exportvermerke entstehen nur im Journal-Dienst (src/domain/accounting/journal/write.ts). */
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(__dirname, "../..");
const ALLOWED = path.join("src", "domain", "accounting", "journal", "write.ts");
const WRITE_CALL = /\bjournal(Entry|Line|ExportItem)\s*\.\s*(create|createMany|createManyAndReturn|upsert)\s*\(/;

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = path.join(dir, name);
    if (name === "generated") continue;
    if (statSync(p).isDirectory()) out.push(...walk(p));
    else if (/\.(ts|tsx)$/.test(name)) out.push(p);
  }
  return out;
}

describe("Journal-Schreibpfad", () => {
  const files = walk(path.join(ROOT, "src"));

  it("journalEntry/journalLine/journalExportItem.create* nur in journal/write.ts", () => {
    expect(files.length).toBeGreaterThan(200);
    const offenders = files.map((f) => path.relative(ROOT, f)).filter((rel) => rel !== ALLOWED && WRITE_CALL.test(readFileSync(path.join(ROOT, rel), "utf8")));
    expect(offenders).toEqual([]);
  });

  it("write.ts legt Kopf und Zeilen tatsaechlich an (Regel greift)", () => {
    const src = readFileSync(path.join(ROOT, ALLOWED), "utf8");
    expect(src).toMatch(/journalEntry\.create\(/);
    expect(src).toMatch(/journalLine\.createMany\(/);
    expect(src).toMatch(/journalExportItem\.createMany\(/);
  });
});
