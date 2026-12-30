/**
 * Migration "Steuersatz dezimal" (SQLite) auf einem Bestand, den der Programmstand davor erzeugt hat: Der Tabellenumbau
 * aendert keinen Wert, keinen Verweis und keinen Index, und die Hash-Kette bleibt gueltig.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { PrismaClient } from "@/generated/prisma/client";

const NEW = "20261231100000_steuersatz_dezimal";
const TABLES = ["DeliveryNoteLine", "FinalInvoiceDeduction", "InvoiceLine", "Product", "QuoteLine", "RecurringInvoiceLine"];
const dir = mkdtempSync(path.join(os.tmpdir(), "oig-satz-mig-"));
const url = `file:${path.join(dir, "bestand.db")}`;
const oldUrl = process.env.DATABASE_URL;
const cli = (...args: string[]) => execFileSync("npx", ["prisma", ...args], { env: { ...process.env, DATABASE_URL: url }, stdio: "pipe" });

let db: PrismaClient;
type Row = Record<string, unknown>;
const q = (sql: string) => db.$queryRawUnsafe<Row[]>(sql);
const rows = async () => {
  const names = (await q("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name <> '_prisma_migrations' ORDER BY name")).map((r) => String(r.name));
  const out: Record<string, string[]> = {};
  // quote() gibt den gespeicherten Wert samt Typ aus; der Satz wird als Zahl verglichen (19 und 19.0 sind derselbe Wert).
  for (const t of names) {
    const cols = (await q(`PRAGMA table_info("${t}")`)).map((c) => String(c.name)).sort();
    const expr = cols.map((c) => (c === "taxRate" ? `quote(CAST("${c}" AS REAL))` : `quote("${c}")`)).join(` || '|' || `);
    out[t] = (await q(`SELECT ${expr} AS v FROM "${t}" ORDER BY 1`)).map((r) => String(r.v));
  }
  return out;
};
const indexes = async () => (await q("SELECT name, tbl_name, sql FROM sqlite_master WHERE type IN ('index','trigger','view') AND sql IS NOT NULL ORDER BY name")).map((r) => `${r.name}/${r.tbl_name}/${r.sql}`);
const storage = async () =>
  Object.fromEntries(await Promise.all(TABLES.map(async (t) => [t, (await q(`SELECT DISTINCT typeof("taxRate") AS t FROM "${t}" WHERE "taxRate" IS NOT NULL`)).map((r) => r.t)])));

beforeAll(async () => {
  // Alle Migrationen vor der neuen, dann der Bestand.
  cpSync("prisma/migrations", path.join(dir, "migrations"), { recursive: true, filter: (src) => !/^\d{14}_/.test(path.basename(src)) || path.basename(src) < NEW });
  const config = path.join(dir, "prisma.config.mjs");
  writeFileSync(config, `export default ${JSON.stringify({ schema: path.resolve("prisma/schema.prisma"), engine: "classic", migrations: { path: path.join(dir, "migrations") }, datasource: { url } })};\n`);
  cli("migrate", "deploy", "--config", config);
  cli("db", "execute", "--url", url, "--file", "test/fixtures/steuersatz-dezimal-bestand.sql");
  const { PrismaClient } = await import("@/generated/prisma/client");
  db = new PrismaClient({ datasourceUrl: url });
  await db.$executeRawUnsafe(
    `INSERT INTO "RecurringUsage" ("id","orgId","recurringInvoiceId","recurringLineId","usageDate","periodStart","periodEnd","quantityMilli","source","createdBy") SELECT 'usage-1','bestand-org',"recurringInvoiceId","id",0,0,0,1000,'UI','test' FROM "RecurringInvoiceLine" LIMIT 1`,
  );
}, 120_000);
afterAll(async () => {
  await db?.$disconnect();
  process.env.DATABASE_URL = oldUrl;
  rmSync(dir, { recursive: true, force: true });
});

describe("Migration Steuersatz dezimal", () => {
  it("laesst Werte, Verweise, Indizes und Hash-Kette unveraendert; Satz danach als REAL, in JSON weiter 19", async () => {
    const before = { rows: await rows(), indexes: await indexes(), storage: await storage() };
    expect(Object.keys(before.rows)).toEqual(expect.arrayContaining([...TABLES, "ChangeLog", "Invoice"]));
    for (const t of TABLES) {
      expect(before.rows[t].length, t).toBeGreaterThan(0);
      expect(before.storage[t], t).toEqual(["integer"]);
    }

    const sql = readFileSync(`prisma/migrations/${NEW}/migration.sql`, "utf8");
    const only = path.join(dir, "neu.sql");
    writeFileSync(only, sql);
    cli("db", "execute", "--url", url, "--file", only);

    expect(await rows()).toEqual(before.rows);
    expect(await indexes()).toEqual(before.indexes);
    expect(await storage()).toEqual(Object.fromEntries(TABLES.map((t) => [t, ["real"]])));
    expect(await q("PRAGMA foreign_key_check")).toEqual([]);
    expect(await q("PRAGMA integrity_check")).toEqual([{ integrity_check: "ok" }]);
    expect(await q(`SELECT count("recurringLineId") AS n FROM "RecurringUsage"`)).toEqual([{ n: BigInt(1) }]);

    // Lesen ueber den Client: ganze Saetze bleiben in JSON ganz, dezimale sind speicherbar.
    const line = await db.invoiceLine.findFirstOrThrow({ where: { description: "Beratung" }, select: { taxRate: true } });
    expect(JSON.stringify(line)).toBe('{"taxRate":19}');
    await db.$executeRawUnsafe(`INSERT INTO "Product" ("id","orgId","name","netPriceCents","taxRate","updatedAt") VALUES ('neu-1','bestand-org','Neu',1,25.5,0)`);
    await db.$executeRawUnsafe(`INSERT INTO "Product" ("id","orgId","name","netPriceCents","updatedAt") VALUES ('neu-2','bestand-org','Vorgabe',1,0)`);
    const added = await db.product.findMany({ where: { id: { in: ["neu-1", "neu-2"] } }, orderBy: { id: "asc" }, select: { taxRate: true } });
    expect(added.map((p) => p.taxRate)).toEqual([25.5, 19]);
  });
  it("Hash-Kette, Snapshots und Belege sind mit dem aktuellen Programm lesbar und gueltig", async () => {
    // Spaetere Migrationen nachziehen, damit das aktuelle Programm die Datenbank lesen kann.
    cli("migrate", "resolve", "--applied", NEW);
    cli("migrate", "deploy");
    process.env.DATABASE_URL = url;
    delete (globalThis as { __oigBase?: unknown }).__oigBase;
    const { verifyOrgChain } = await import("@/domain/audit/verify-chain");
    const res = await verifyOrgChain("bestand-org", "UI");
    expect(res).toMatchObject({ valid: true });
    const { loadEInvoiceData } = await import("@/lib/einvoice/load");
    const { buildXRechnungUBL } = await import("@/lib/einvoice/xrechnung");
    const inv = await db.invoice.findFirstOrThrow({ where: { number: "BST-2395-0001" } });
    expect(inv.taxBreakdownJson).toContain('"taxRate":19,');
    const xml = buildXRechnungUBL((await loadEInvoiceData(inv.id, "bestand-org"))!.data);
    expect(xml.match(/<cbc:Percent>[^<]*</g)?.sort()).toEqual(["<cbc:Percent>19<", "<cbc:Percent>19<", "<cbc:Percent>7<", "<cbc:Percent>7<"]);
  });
});
