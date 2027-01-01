/**
 * Manipulationsschutz der Datenbank (src/lib/db-guards) fuer Entwicklung und Betrieb ohne Docker:
 *
 *   npm run db:guards -- status                 Stand anzeigen (Exit 1, wenn etwas fehlt)
 *   npm run db:guards -- ein                    fehlende Sperren einrichten (macht sonst der Programmstart)
 *   npm run db:guards -- kopf Invoice Payment   Kopf fuer eine Migration, die diese Tabellen umbaut oder Bestand aendert
 *   tsx scripts/db-guards.ts rund -- <Befehl>   Schutz fuer einen Schemaumbau aus- und danach wieder einschalten
 *
 * `rund` steckt in `npm run db:migrate` und `npm run db:push`: Prisma baut dabei SQLite-Tabellen neu auf.
 */
import "dotenv/config";
import { spawnSync } from "node:child_process";
import { migrationHeader } from "../src/lib/db-guards/sql";
import { GUARDED_TABLES } from "../src/lib/db-guards/spec";

async function withDb<T>(work: (m: { db: typeof import("../src/lib/db").dbInternal; install: typeof import("../src/lib/db-guards/install") }) => Promise<T>): Promise<T> {
  const { dbInternal } = await import("../src/lib/db");
  const install = await import("../src/lib/db-guards/install");
  try {
    return await work({ db: dbInternal, install });
  } finally {
    await dbInternal.$disconnect();
  }
}

async function turnOn(): Promise<number> {
  return withDb(async ({ db, install }) => {
    const r = await install.installDbGuards(db);
    for (const f of r.failed) console.error(`FEHLER ${f.table}: ${f.error}`);
    console.log(`Manipulationsschutz: ${r.installed.length} Sperren eingerichtet${r.failed.length > 0 ? `, ${r.failed.length} Tabellen offen` : ""}.`);
    return r.failed.length > 0 ? 1 : 0;
  });
}

async function main(): Promise<number> {
  const [command, ...args] = process.argv.slice(2);
  if (command === "status") {
    return withDb(async ({ db, install }) => {
      const s = await install.inspectDbGuards(db);
      console.log(`${s.expected.length - s.missing.length} von ${s.expected.length} Sperren aktiv`);
      for (const m of s.missing) console.log(`fehlt: ${m}`);
      return s.missing.length > 0 || s.expected.length === 0 ? 1 : 0;
    });
  }
  if (command === "ein") return turnOn();
  if (command === "kopf") {
    const unknown = args.filter((t) => !GUARDED_TABLES.includes(t));
    if (args.length === 0 || unknown.length > 0) {
      console.error(unknown.length > 0 ? `Nicht geschützt: ${unknown.join(", ")}` : "Tabellen angeben, zum Beispiel: kopf Invoice InvoiceLine");
      return 2;
    }
    console.log(`==> prisma/migrations (SQLite)\n${migrationHeader("sqlite", args)}\n==> prisma/migrations-postgres\n${migrationHeader("postgres", args)}`);
    return 0;
  }
  if (command === "rund") {
    const [cmd, ...rest] = args[0] === "--" ? args.slice(1) : args;
    if (!cmd) return 2;
    // Noch keine Datenbank: nichts auszuschalten.
    await withDb(({ db, install }) => install.removeDbGuards(db)).catch(() => []);
    const run = spawnSync(cmd, rest, { stdio: "inherit", shell: process.platform === "win32" });
    const on = await turnOn().catch((e: unknown) => {
      console.error("Manipulationsschutz nicht eingerichtet (der Programmstart holt es nach):", e instanceof Error ? e.message : e);
      return 0;
    });
    return run.status ?? (on || 1);
  }
  console.error("Aufruf: status | ein | kopf <Tabellen> | rund -- <Befehl>");
  return 2;
}

main().then(
  (code) => (process.exitCode = code),
  (e: unknown) => {
    console.error(e instanceof Error ? e.message : e);
    process.exitCode = 1;
  },
);
