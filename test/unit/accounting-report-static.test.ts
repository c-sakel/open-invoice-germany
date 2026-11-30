/**
 * Statische Regel: Anlagegueter, Anlageereignisse, Meldungs-Snapshots und EUeR-Jahreszuordnungen werden nur in den Diensten unter
 * src/domain/accounting/{asset,report}/ geschrieben (ueber `dbInternal`; der geschuetzte Client sperrt jede Schreiboperation).
 * Ereignisse, Snapshots und Zuordnungen werden nirgends geaendert, geloescht oder per upsert geschrieben, Anlagegueter nirgends
 * geloescht oder per upsert geschrieben. Kein Roh-SQL auf diese Tabellen.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(__dirname, "../..");
const ALLOWED_DIRS = [path.join("src", "domain", "accounting", "asset") + path.sep, path.join("src", "domain", "accounting", "report") + path.sep];
const WRITE_CALL = /\b(fixedAsset|assetEvent|taxReportSnapshot|euerYearDecision)\s*\.\s*(create|createMany|createManyAndReturn|update|updateMany|updateManyAndReturn|upsert|delete|deleteMany)\s*\(/;
const EVIDENCE_CHANGE = /\b(assetEvent|taxReportSnapshot|euerYearDecision)\s*\.\s*(update|updateMany|updateManyAndReturn|upsert|delete|deleteMany)\s*\(/;
const ASSET_FORBIDDEN = /\bfixedAsset\s*\.\s*(upsert|delete|deleteMany)\s*\(/;
const RAW_CALL = /\$(executeRaw|queryRaw)\w*\s*(`|\()/g;
const REPORT_TABLE = /\b(FixedAsset|AssetEvent|TaxReportSnapshot|EuerYearDecision)\b/;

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

/** Roh-SQL-Aufrufe, deren Text (bis zum Ende der Anweisung, hoechstens 600 Zeichen) eine dieser Tabellen nennt. */
function rawReportAccess(src: string): boolean {
  for (const m of src.matchAll(RAW_CALL)) {
    const start = m.index ?? 0;
    const rest = src.slice(start, start + 600);
    const end = rest.indexOf(";");
    if (REPORT_TABLE.test(end === -1 ? rest : rest.slice(0, end))) return true;
  }
  return false;
}

describe("Schreibpfad der Auswertungs-Tabellen", () => {
  const files = walk(path.join(ROOT, "src"));
  const rels = files.map((f) => path.relative(ROOT, f));
  const read = (rel: string) => readFileSync(path.join(ROOT, rel), "utf8");
  const inAllowed = (rel: string) => ALLOWED_DIRS.some((d) => rel.startsWith(d));

  it("Schreibzugriffe nur unter src/domain/accounting/{asset,report}/", () => {
    expect(files.length).toBeGreaterThan(200);
    const offenders = rels.filter((rel) => !inAllowed(rel) && WRITE_CALL.test(read(rel)));
    expect(offenders).toEqual([]);
  });

  it("assetEvent, taxReportSnapshot, euerYearDecision: nie update, delete oder upsert (auch nicht per dbInternal)", () => {
    const offenders = rels.filter((rel) => EVIDENCE_CHANGE.test(read(rel)));
    expect(offenders).toEqual([]);
  });

  it("fixedAsset: nie delete oder upsert", () => {
    const offenders = rels.filter((rel) => ASSET_FORBIDDEN.test(read(rel)));
    expect(offenders).toEqual([]);
  });

  it("kein Roh-SQL ($executeRaw*/$queryRaw*) auf diese Tabellen", () => {
    const offenders = rels.filter((rel) => rawReportAccess(read(rel)));
    expect(offenders).toEqual([]);
  });

  it("Regeln greifen (Positiv- und Negativbeispiele)", () => {
    expect(WRITE_CALL.test("await dbInternal.assetEvent.create({ data })")).toBe(true);
    expect(WRITE_CALL.test("tx.fixedAsset . updateMany({")).toBe(true);
    expect(WRITE_CALL.test("assetEvent: { create: reportEvidenceBlocked(\"create\") }")).toBe(false);
    expect(WRITE_CALL.test("await tx.fixedAsset.findMany({ where })")).toBe(false);
    expect(EVIDENCE_CHANGE.test("await dbInternal.taxReportSnapshot.update({ where })")).toBe(true);
    expect(EVIDENCE_CHANGE.test("await dbInternal.euerYearDecision.deleteMany({ where })")).toBe(true);
    expect(EVIDENCE_CHANGE.test("await dbInternal.assetEvent.create({ data })")).toBe(false);
    expect(ASSET_FORBIDDEN.test("await dbInternal.fixedAsset.upsert({ })")).toBe(true);
    expect(ASSET_FORBIDDEN.test("await dbInternal.fixedAsset.update({ })")).toBe(false);
    expect(rawReportAccess('await tx.$executeRawUnsafe(`DELETE FROM "AssetEvent" WHERE "orgId" = $1`, id);')).toBe(true);
    expect(rawReportAccess('await tx.$queryRaw`SELECT 1 FROM "FixedAsset"`;')).toBe(true);
    expect(rawReportAccess('await tx.$executeRaw`SELECT pg_advisory_xact_lock(${key})`; const x = "FixedAsset";')).toBe(false);
  });

  it("die Verbote greifen auch in den erlaubten Verzeichnissen", () => {
    expect(inAllowed(path.join("src", "domain", "accounting", "asset", "create.ts"))).toBe(true);
    expect(inAllowed(path.join("src", "domain", "accounting", "report", "snapshot", "mark.ts"))).toBe(true);
    expect(inAllowed(path.join("src", "domain", "accounting", "journal", "write.ts"))).toBe(false);
    expect(inAllowed(path.join("src", "app", "api", "x.ts"))).toBe(false);
  });
});
