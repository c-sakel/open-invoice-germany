/**
 * Einrichten und Pruefen der Datenbank-Trigger (`spec.ts`, `sql.ts`).
 *
 * Geaendert wird nur, was fehlt oder abweicht, je Tabelle in einer eigenen kurzen Transaktion: im Normalfall liest der Start
 * nur den Katalog und sperrt nichts. Mehrere Instanzen stoeren sich nicht (PostgreSQL: Advisory-Sperre und erneuter Blick in
 * den Katalog; SQLite: ein gleichzeitig angelegter Trigger zaehlt als eingerichtet).
 */
import type { Prisma, PrismaClient } from "@/generated/prisma/client";
import { createHash } from "node:crypto";
import { buildGuardTriggers, GUARD_PREFIX, PG_GUARD_FUNCTIONS, type ColumnsByTable, type GuardProvider, type GuardTrigger } from "./sql";
import { GUARDED_TABLES } from "./spec";

type Raw = Pick<Prisma.TransactionClient, "$queryRawUnsafe" | "$executeRawUnsafe">;

/** Name der PostgreSQL-Sperre, mit der sich gleichzeitig startende Instanzen abstimmen. */
const ADVISORY_KEY = 7_142_031;
const LOCK_TIMEOUT = "4s";

export function guardProvider(url: string | undefined = process.env.DATABASE_URL): GuardProvider {
  return (url ?? "").startsWith("postgres") ? "postgres" : "sqlite";
}

const literal = (values: readonly string[]): string => values.map((v) => `'${v.replace(/'/g, "''")}'`).join(", ");

/** Spalten der geschuetzten Tabellen, wie sie in der Datenbank stehen. */
export async function readGuardColumns(db: Raw, provider: GuardProvider): Promise<ColumnsByTable> {
  const rows =
    provider === "sqlite"
      ? await db.$queryRawUnsafe<{ tbl: string; col: string }[]>(
          `SELECT m.name AS tbl, c.name AS col FROM sqlite_master AS m JOIN pragma_table_info(m.name) AS c WHERE m.type = 'table' AND m.name IN (${literal(GUARDED_TABLES)})`,
        )
      : await db.$queryRawUnsafe<{ tbl: string; col: string }[]>(
          `SELECT table_name::text AS tbl, column_name::text AS col FROM information_schema.columns WHERE table_schema = current_schema() AND table_name IN (${literal(GUARDED_TABLES)})`,
        );
  const out = new Map<string, string[]>();
  for (const r of rows) out.set(r.tbl, [...(out.get(r.tbl) ?? []), r.col]);
  return out;
}

interface InstalledTrigger {
  name: string;
  table: string;
  /** true, wenn aktiv und genau in der erwarteten Fassung. */
  matches: (t: GuardTrigger) => boolean;
}

const md5 = (s: string): string => createHash("md5").update(s).digest("hex");
const comment = (t: GuardTrigger, definition: string): string => `${t.hash}:${md5(definition)}`;

async function readInstalled(db: Raw, provider: GuardProvider, table?: string): Promise<InstalledTrigger[]> {
  const like = `LIKE '${GUARD_PREFIX.replace(/_/g, "\\_")}%' ESCAPE '\\'`;
  if (provider === "sqlite") {
    const rows = await db.$queryRawUnsafe<{ name: string; tbl: string; sql: string }[]>(
      `SELECT name, tbl_name AS tbl, sql FROM sqlite_master WHERE type = 'trigger' AND name ${like}${table ? ` AND tbl_name = '${table}'` : ""}`,
    );
    return rows.map((r) => ({ name: r.name, table: r.tbl, matches: (t) => r.sql === t.sql }));
  }
  const rows = await db.$queryRawUnsafe<{ name: string; tbl: string; enabled: string; note: string | null; def: string }[]>(
    `SELECT t.tgname::text AS name, c.relname::text AS tbl, t.tgenabled::text AS enabled, obj_description(t.oid, 'pg_trigger') AS note, pg_get_triggerdef(t.oid) AS def
       FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = current_schema() AND NOT t.tgisinternal AND t.tgname ${like}${table ? ` AND c.relname = '${table}'` : ""}`,
  );
  return rows.map((r) => ({ name: r.name, table: r.tbl, matches: (t) => (r.enabled === "O" || r.enabled === "A") && r.note === comment(t, r.def) }));
}

/** PostgreSQL: Trigger-Funktionen, die fehlen oder einen anderen Rumpf haben. */
async function missingFunctions(db: Raw, provider: GuardProvider): Promise<string[]> {
  if (provider === "sqlite") return [];
  const rows = await db.$queryRawUnsafe<{ name: string; src: string }[]>(
    `SELECT p.proname::text AS name, p.prosrc AS src FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = current_schema() AND p.proname IN (${literal(PG_GUARD_FUNCTIONS.map((f) => f.name))})`,
  );
  const have = new Map(rows.map((r) => [r.name, r.src]));
  return PG_GUARD_FUNCTIONS.filter((f) => have.get(f.name) !== f.body).map((f) => f.name);
}

export interface GuardInspection {
  expected: GuardTrigger[];
  /** Fehlende, abgeschaltete oder abweichende Trigger. */
  missing: string[];
  /** Trigger frueherer Fassungen, die es nicht mehr gibt. */
  obsolete: { name: string; table: string }[];
  /** Geschuetzte Tabellen, die es in dieser Datenbank (noch) nicht gibt. */
  absentTables: string[];
}

export async function inspectDbGuards(db: Raw, provider: GuardProvider = guardProvider()): Promise<GuardInspection> {
  const columns = await readGuardColumns(db, provider);
  const expected = buildGuardTriggers(provider, columns);
  const [installed, functions] = [await readInstalled(db, provider), await missingFunctions(db, provider)];
  const have = new Map(installed.map((i) => [i.name, i]));
  const wanted = new Set(expected.map((t) => t.name));
  const missing = expected.filter((t) => {
    if (!have.get(t.name)?.matches(t)) return true;
    // Ohne die passende Funktion schuetzt der Trigger nicht.
    return functions.some((f) => t.sql.includes(`EXECUTE FUNCTION ${f}(`));
  });
  return {
    expected,
    missing: missing.map((t) => t.name),
    obsolete: installed.filter((i) => !wanted.has(i.name)).map(({ name, table }) => ({ name, table })),
    absentTables: GUARDED_TABLES.filter((t) => !columns.has(t)),
  };
}

const quote = (name: string): string => `"${name.replace(/"/g, '""')}"`;

async function dropTrigger(db: Raw, provider: GuardProvider, name: string, table: string): Promise<void> {
  await db.$executeRawUnsafe(`DROP TRIGGER IF EXISTS ${quote(name)}${provider === "postgres" ? ` ON ${quote(table)}` : ""}`);
}

async function createTrigger(db: Raw, provider: GuardProvider, t: GuardTrigger): Promise<void> {
  await db.$executeRawUnsafe(t.sql);
  if (provider === "sqlite") return;
  const [row] = await db.$queryRawUnsafe<{ def: string }[]>(
    `SELECT pg_get_triggerdef(t.oid) AS def FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = current_schema() AND c.relname = '${t.table}' AND t.tgname = '${t.name}'`,
  );
  await db.$executeRawUnsafe(`COMMENT ON TRIGGER ${quote(t.name)} ON ${quote(t.table)} IS '${comment(t, row.def)}'`);
}

export interface GuardInstallResult {
  /** Neu eingerichtete oder ersetzte Trigger. */
  installed: string[];
  /** Tabellen, bei denen das Einrichten scheiterte. */
  failed: { table: string; error: string }[];
}

async function lockForInstall(tx: Raw, provider: GuardProvider): Promise<void> {
  if (provider === "sqlite") return;
  await tx.$executeRawUnsafe(`SET LOCAL lock_timeout = '${LOCK_TIMEOUT}'`);
  await tx.$executeRawUnsafe(`SELECT pg_advisory_xact_lock(${ADVISORY_KEY})`);
}

/** Richtet fehlende und abweichende Trigger ein; wirft nur, wenn schon das Lesen des Katalogs scheitert. */
export async function installDbGuards(db: PrismaClient, provider: GuardProvider = guardProvider()): Promise<GuardInstallResult> {
  const state = await inspectDbGuards(db, provider);
  const result: GuardInstallResult = { installed: [], failed: [] };
  if (state.missing.length === 0 && state.obsolete.length === 0) return result;

  const attempt = async (table: string, work: (tx: Raw) => Promise<string[]>): Promise<void> => {
    try {
      result.installed.push(
        ...(await db.$transaction(
          async (tx) => {
            await lockForInstall(tx, provider);
            return work(tx);
          },
          { timeout: 20_000, maxWait: 10_000 },
        )),
      );
    } catch (e) {
      result.failed.push({ table, error: e instanceof Error ? (e.message.split("\n").filter(Boolean).at(-1) ?? e.name) : "unbekannt" });
    }
  };

  if (provider === "postgres") {
    await attempt("(Funktionen)", async (tx) => {
      for (const name of await missingFunctions(tx, provider)) await tx.$executeRawUnsafe(PG_GUARD_FUNCTIONS.find((f) => f.name === name)!.sql);
      return [];
    });
    if (result.failed.length > 0) return result;
  }

  const missing = new Set(state.missing);
  const tables = new Set([...state.expected.filter((t) => missing.has(t.name)).map((t) => t.table), ...state.obsolete.map((t) => t.table)]);
  for (const table of tables) {
    await attempt(table, async (tx) => {
      // Unter der Sperre neu lesen: vielleicht war eine andere Instanz schneller.
      const have = new Map((await readInstalled(tx, provider, table)).map((i) => [i.name, i]));
      for (const o of state.obsolete) if (o.table === table && have.has(o.name)) await dropTrigger(tx, provider, o.name, table);
      const done: string[] = [];
      for (const t of state.expected) {
        if (t.table !== table) continue;
        const present = have.get(t.name);
        if (present?.matches(t)) continue;
        if (present) await dropTrigger(tx, provider, t.name, table);
        await createTrigger(tx, provider, t);
        done.push(t.name);
      }
      return done;
    });
  }
  // Gleichzeitiger Start mit SQLite: hat eine andere Instanz denselben Trigger angelegt, ist nichts offen.
  if (result.failed.length > 0) {
    const after = new Set((await inspectDbGuards(db, provider)).missing);
    const open = new Set(state.expected.filter((t) => after.has(t.name)).map((t) => t.table));
    result.failed = result.failed.filter((f) => open.has(f.table));
  }
  return result;
}

/** Entfernt alle Trigger (nur fuer Schemaumbau in der Entwicklung, `scripts/db-guards.ts`); der naechste Start richtet sie wieder ein. */
export async function removeDbGuards(db: Raw, provider: GuardProvider = guardProvider()): Promise<string[]> {
  const installed = await readInstalled(db, provider);
  for (const t of installed) await dropTrigger(db, provider, t.name, t.table);
  return installed.map((t) => t.name);
}
