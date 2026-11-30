/**
 * Statische Regel: Journal-Kopf, -Zeilen und Exportvermerke entstehen nur im Journal-Dienst (src/domain/accounting/journal/write.ts),
 * und nirgends (auch dort nicht) werden sie geaendert oder geloescht, weder ueber den Client noch per Roh-SQL.
 * Der ungeschuetzte Client `dbInternal` umgeht den Guard in src/lib/db.ts; diese Regel ist dafuer die Sperre.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(__dirname, "../..");
const ALLOWED = path.join("src", "domain", "accounting", "journal", "write.ts");
const CREATE_CALL = /\bjournal(Entry|Line|ExportItem)\s*\.\s*(create|createMany|createManyAndReturn|upsert)\s*\(/;
const CHANGE_CALL = /\bjournal(Entry|Line|ExportItem)\s*\.\s*(update|updateMany|updateManyAndReturn|upsert|delete|deleteMany)\s*\(/;
const RAW_CALL = /\$(executeRaw|queryRaw)\w*\s*(`|\()/g;
const JOURNAL_TABLE = /Journal(Entry|Line|ExportItem)/;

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

/** Roh-SQL-Aufrufe, deren Text (bis zum Ende der Anweisung, hoechstens 600 Zeichen) eine Journal-Tabelle nennt. */
function rawJournalAccess(src: string): boolean {
  for (const m of src.matchAll(RAW_CALL)) {
    const start = m.index ?? 0;
    const rest = src.slice(start, start + 600);
    const end = rest.indexOf(";");
    if (JOURNAL_TABLE.test(end === -1 ? rest : rest.slice(0, end))) return true;
  }
  return false;
}

describe("Journal-Schreibpfad", () => {
  const files = walk(path.join(ROOT, "src"));
  const read = (rel: string) => readFileSync(path.join(ROOT, rel), "utf8");
  const rels = files.map((f) => path.relative(ROOT, f));

  it("journalEntry/journalLine/journalExportItem.create* nur in journal/write.ts", () => {
    expect(files.length).toBeGreaterThan(200);
    const offenders = rels.filter((rel) => rel !== ALLOWED && CREATE_CALL.test(read(rel)));
    expect(offenders).toEqual([]);
  });

  it("update/delete/upsert auf Journal-Tabellen nirgends, auch nicht in journal/write.ts", () => {
    const offenders = rels.filter((rel) => CHANGE_CALL.test(read(rel)));
    expect(offenders).toEqual([]);
  });

  it("Roh-SQL ($executeRaw*/$queryRaw*) auf Journal-Tabellen nirgends", () => {
    const offenders = rels.filter((rel) => rawJournalAccess(read(rel)));
    expect(offenders).toEqual([]);
  });

  it("Regeln greifen (Positiv- und Negativbeispiele)", () => {
    expect(CHANGE_CALL.test("await dbInternal.journalLine.deleteMany({ where })")).toBe(true);
    expect(CHANGE_CALL.test("tx.journalEntry . update({")).toBe(true);
    expect(CHANGE_CALL.test("journalLine: { update: journalBlocked(\"update\") }")).toBe(false);
    expect(rawJournalAccess('await tx.$executeRawUnsafe(`DELETE FROM "JournalLine" WHERE "orgId" = $1`, id);')).toBe(true);
    expect(rawJournalAccess('await tx.$queryRaw`SELECT 1 FROM "JournalEntry"`;')).toBe(true);
    expect(rawJournalAccess('await tx.$executeRaw`SELECT pg_advisory_xact_lock(${key})`; const x = "JournalEntry";')).toBe(false);
    const src = read(ALLOWED);
    expect(src).toMatch(/journalEntry\.create\(/);
    expect(src).toMatch(/journalLine\.createMany\(/);
    expect(src).toMatch(/journalExportItem\.createMany\(/);
  });
});
