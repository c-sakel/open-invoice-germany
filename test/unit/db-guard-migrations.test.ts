/**
 * Migrationen und Manipulationsschutz: Nach der Einfuehrung der Sperren muss jede Migration, die geschuetzte Tabellen umbaut oder
 * deren Bestand aendert, sie zuerst ausschalten (Kopf aus `npm run db:guards -- kopf <Tabellen>`), sonst scheitert das Update.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { GUARDED_TABLES } from "@/lib/db-guards/spec";
import { migrationHeader, type GuardProvider } from "@/lib/db-guards/sql";

const SINCE = "20270102100000";

/** Geschuetzte Tabellen, deren Zeilen oder Aufbau die Migration aendert. Spalten ergaenzen ist frei. */
function touchedTables(sql: string): string[] {
  const code = sql.replace(/--[^\n]*/g, "");
  const change = /\b(?:UPDATE|DELETE\s+FROM|DROP\s+TABLE(?:\s+IF\s+EXISTS)?|TRUNCATE(?:\s+TABLE)?|RENAME\s+TO|REPLACE\s+INTO)\s+"([A-Za-z]+)"/gi;
  return [...new Set([...code.matchAll(change)].map((m) => m[1]!))].filter((t) => GUARDED_TABLES.includes(t));
}

function missingDrops(provider: GuardProvider, sql: string): string[] {
  const tables = touchedTables(sql);
  if (tables.length === 0) return [];
  return migrationHeader(provider, tables).split("\n").filter((l) => l.startsWith("DROP TRIGGER") && !sql.includes(l));
}

describe("Kopf fuer Migrationen", () => {
  it.each([["prisma/migrations", "sqlite"], ["prisma/migrations-postgres", "postgres"]] as const)("%s: spaetere Migrationen schalten betroffene Sperren aus", (dir, provider) => {
    const later = fs.readdirSync(dir).filter((n) => /^\d{14}_/.test(n) && n.slice(0, 14) > SINCE);
    const bad = later.flatMap((n) => missingDrops(provider, fs.readFileSync(path.join(dir, n, "migration.sql"), "utf8")).map((l) => `${n}: ${l}`));
    expect(bad, "Kopf fehlt, erzeugen mit: npm run db:guards -- kopf <Tabellen>").toEqual([]);
  });

  it("die Pruefung erkennt Bestandsaenderung und Tabellenumbau und laesst Ergaenzungen zu", () => {
    expect(missingDrops("postgres", 'ALTER TABLE "Invoice" ADD COLUMN "x" TEXT;')).toEqual([]);
    expect(missingDrops("postgres", 'UPDATE "Customer" SET "name" = 1;')).toEqual([]);
    expect(missingDrops("postgres", 'UPDATE "Invoice" SET "x" = 1;')).toContain('DROP TRIGGER IF EXISTS "oig_guard_Invoice_update" ON "Invoice";');
    const rebuild = 'DROP TABLE "Invoice";\nALTER TABLE "new_Invoice" RENAME TO "Invoice";';
    expect(missingDrops("sqlite", rebuild).some((l) => l.includes("InvoiceLine"))).toBe(true);
    expect(missingDrops("sqlite", migrationHeader("sqlite", ["Invoice"]) + rebuild)).toEqual([]);
  });
});

/** Echter Ablauf mit Prisma: ein Update mit Tabellenumbau auf einer geschuetzten SQLite-Datenbank. */
describe("Migration auf einer geschuetzten Datenbank", () => {
  const run = (args: string[], env: Record<string, string>): { ok: boolean; out: string } => {
    try {
      return { ok: true, out: execFileSync("npx", args, { env: { ...process.env, ...env }, encoding: "utf8", stdio: "pipe" }) };
    } catch (e) {
      const err = e as { stdout?: string; stderr?: string };
      return { ok: false, out: `${err.stdout ?? ""}${err.stderr ?? ""}` };
    }
  };
  // Umbau in der Reihenfolge, in der ihn Prisma fuer SQLite schreibt.
  const rebuild = [
    "PRAGMA foreign_keys=OFF;",
    'CREATE TABLE "new_Payment" AS SELECT * FROM "Payment";',
    'DROP TABLE "Payment";',
    'ALTER TABLE "new_Payment" RENAME TO "Payment";',
    'UPDATE "Payment" SET "note" = \'neu\';',
    "PRAGMA foreign_keys=ON;",
    "",
  ].join("\n");

  it("mit Kopf laeuft der Umbau durch, danach fehlen genau diese Sperren und der Programmstart ergaenzt sie", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "oig-guard-mig-"));
    try {
      const db = path.join(dir, "t.db");
      const env = { DATABASE_URL: `file:${db}` };
      // Die Testvorlage traegt alle Migrationen und Sperren.
      fs.copyFileSync(path.resolve("prisma/test.db"), db);
      expect(run(["tsx", "scripts/db-guards.ts", "status"], env)).toMatchObject({ ok: true });
      const file = path.join(dir, "m.sql");
      fs.writeFileSync(file, migrationHeader("sqlite", ["Payment"]) + rebuild);
      const exec = run(["prisma", "db", "execute", "--url", `file:${db}`, "--file", file], env);
      expect(exec.out).toContain("executed successfully");
      const status = run(["tsx", "scripts/db-guards.ts", "status"], env);
      expect(status.ok).toBe(false);
      expect(status.out.split("\n").filter((l) => l.startsWith("fehlt:")).every((l) => l.includes("oig_guard_Payment_"))).toBe(true);
      expect(run(["tsx", "scripts/db-guards.ts", "ein"], env)).toMatchObject({ ok: true });
      expect(run(["tsx", "scripts/db-guards.ts", "status"], env)).toMatchObject({ ok: true });
      // `rund` (npm run db:push, db:migrate): aus, Befehl, wieder ein; der Exit-Code des Befehls bleibt.
      expect(run(["tsx", "scripts/db-guards.ts", "rund", "--", "npx", "tsx", "scripts/db-guards.ts", "status"], env)).toMatchObject({ ok: false });
      expect(run(["tsx", "scripts/db-guards.ts", "status"], env)).toMatchObject({ ok: true });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 120_000);
});
