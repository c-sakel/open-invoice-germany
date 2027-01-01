/**
 * Baut aus der Beschreibung (`spec.ts`) und den Spalten der Datenbank die Trigger fuer SQLite und PostgreSQL.
 *
 * Namen: `oig_guard_<Tabelle>_<Art>`. Jede Meldung beginnt mit `OIG-SCHUTZ [<Triggername>]`. SQLite speichert den Text des Triggers
 * woertlich und laesst sich damit vergleichen; in PostgreSQL steht die Pruefsumme der Definition im Kommentar (`install.ts`).
 */
import { createHash } from "node:crypto";
import { CHILD_GUARDS, GUARDED_TABLES, ROW_GUARDS, type ChildGuardSpec, type LockCondition, type RowGuardSpec } from "./spec";

export type GuardProvider = "sqlite" | "postgres";

export const GUARD_PREFIX = "oig_guard_";
export const GUARD_ERROR_MARKER = "OIG-SCHUTZ";

export interface GuardTrigger {
  name: string;
  table: string;
  sql: string;
  hash: string;
}

export interface GuardFunction {
  name: string;
  body: string;
  sql: string;
}

const id = (name: string): string => `"${name.replace(/"/g, '""')}"`;
const text = (value: string): string => `'${value.replace(/'/g, "''")}'`;
const shortHash = (value: string): string => createHash("sha256").update(value).digest("hex").slice(0, 16);

/** NULL-sicherer Vergleich: ungleich. */
function changed(provider: GuardProvider, column: string): string {
  return provider === "sqlite" ? `NEW.${id(column)} IS NOT OLD.${id(column)}` : `NEW.${id(column)} IS DISTINCT FROM OLD.${id(column)}`;
}

function condition(provider: GuardProvider, row: string, c: LockCondition): string {
  if ("filled" in c) return `${row}.${id(c.column)} IS NOT NULL`;
  if ("is" in c) return `${row}.${id(c.column)} = ${text(c.is)}`;
  return provider === "sqlite" ? `${row}.${id(c.column)} IS NOT ${text(c.not)}` : `${row}.${id(c.column)} IS DISTINCT FROM ${text(c.not)}`;
}

function message(name: string, label: string, what: string): string {
  return `${GUARD_ERROR_MARKER} [${name}] ${label}: ${what} ist gesperrt (GoBD).`;
}

interface TriggerInput {
  provider: GuardProvider;
  table: string;
  kind: string;
  event: "INSERT" | "UPDATE" | "DELETE" | "TRUNCATE";
  when: string | null;
  label: string;
  what: string;
}

function rowTrigger(t: TriggerInput): GuardTrigger {
  const name = `${GUARD_PREFIX}${t.table}_${t.kind}`;
  const msg = text(message(name, t.label, t.what));
  const when = t.when === null ? "" : `\nWHEN (${t.when})`;
  const scope = t.event === "TRUNCATE" ? "FOR EACH STATEMENT" : "FOR EACH ROW";
  const head = `CREATE TRIGGER ${id(name)} BEFORE ${t.event} ON ${id(t.table)}\n${scope}${when}`;
  const sql = t.provider === "sqlite" ? `${head}\nBEGIN SELECT RAISE(ABORT, ${msg}); END` : `${head}\nEXECUTE FUNCTION ${GUARD_PREFIX}block(${msg})`;
  return { name, table: t.table, sql, hash: shortHash(sql) };
}

/** Bedingung „eine gesperrte Spalte aendert sich“; null, wenn keine Spalte gesperrt ist. */
function lockedChange(provider: GuardProvider, spec: RowGuardSpec, columns: readonly string[]): string | null {
  const rule = spec.update;
  if (rule === false) return null;
  const free = new Set(rule.free ?? []);
  const once = new Set(rule.once ?? []);
  const clearable = new Set(rule.clearable ?? []);
  const parts: string[] = [];
  for (const c of columns) {
    if (free.has(c)) continue;
    if (once.has(c)) parts.push(`(OLD.${id(c)} IS NOT NULL AND ${changed(provider, c)})`);
    else if (clearable.has(c)) parts.push(`(NEW.${id(c)} IS NOT NULL AND ${changed(provider, c)})`);
    else parts.push(changed(provider, c));
  }
  for (const [c, values] of Object.entries(rule.forbiddenValues ?? {})) for (const v of values) parts.push(`NEW.${id(c)} = ${text(v)}`);
  for (const [c, values] of Object.entries(rule.finalValues ?? {})) for (const v of values) parts.push(`(OLD.${id(c)} = ${text(v)} AND ${changed(provider, c)})`);
  return parts.length === 0 ? null : parts.join("\n  OR ");
}

function rowGuardTriggers(provider: GuardProvider, spec: RowGuardSpec, columns: readonly string[]): GuardTrigger[] {
  const base = { provider, table: spec.table, label: spec.label };
  const locked = (row: string): string | null => (spec.lockedWhen ? spec.lockedWhen.map((c) => condition(provider, row, c)).join(" OR ") : null);
  const out: GuardTrigger[] = [];

  const change = lockedChange(provider, spec, columns);
  if (change !== null) {
    const lock = locked("OLD");
    out.push(rowTrigger({ ...base, kind: "update", event: "UPDATE", what: "Ändern", when: lock === null ? change : `(${lock}) AND (${change})` }));
  }
  if (spec.delete !== "free") {
    const when = spec.delete === "never" ? null : locked("OLD");
    out.push(rowTrigger({ ...base, kind: "delete", event: "DELETE", what: "Löschen", when }));
    if (provider === "postgres") out.push(rowTrigger({ ...base, kind: "truncate", event: "TRUNCATE", what: "Leeren", when: null }));
  }
  // SQLite: INSERT OR REPLACE ersetzt eine Zeile, ohne den Loesch-Trigger auszuloesen.
  if (provider === "sqlite" && spec.update !== false) {
    const lock = locked("x");
    const exists = `EXISTS (SELECT 1 FROM ${id(spec.table)} AS x WHERE x."id" = NEW."id"${lock === null ? "" : ` AND (${lock})`})`;
    out.push(rowTrigger({ ...base, kind: "replace", event: "INSERT", what: "Ersetzen", when: exists }));
  }
  return out;
}

function childGuardTriggers(provider: GuardProvider, spec: ChildGuardSpec, columns: readonly string[]): GuardTrigger[] {
  const free = new Set(spec.free ?? []);
  const change = columns.filter((c) => !free.has(c)).map((c) => changed(provider, c)).join("\n  OR ");
  const kinds = [
    { kind: "insert", event: "INSERT", what: "Anlegen", rows: ["NEW"], when: null },
    { kind: "update", event: "UPDATE", what: "Ändern", rows: ["OLD", "NEW"], when: change },
    { kind: "delete", event: "DELETE", what: "Löschen", rows: ["OLD"], when: null },
  ] as const;
  const out = kinds.map((k): GuardTrigger => {
    if (provider === "sqlite") {
      const parents = k.rows.map((r) => `${r}.${id(spec.parentKey)}`);
      // INSERT OR REPLACE: auch der Beleg der ersetzten Zeile zaehlt.
      if (k.event === "INSERT") parents.push(`(SELECT x.${id(spec.parentKey)} FROM ${id(spec.table)} AS x WHERE x."id" = NEW."id")`);
      const parent = `EXISTS (SELECT 1 FROM ${id(spec.parentTable)} AS p WHERE p."id" IN (${parents.join(", ")}) AND ${condition(provider, "p", spec.lockedWhen)})`;
      return rowTrigger({ provider, table: spec.table, label: spec.label, kind: k.kind, event: k.event, what: k.what, when: k.when === null ? parent : `(${k.when}) AND ${parent}` });
    }
    const name = `${GUARD_PREFIX}${spec.table}_${k.kind}`;
    const c = spec.lockedWhen;
    const [mode, value] = "filled" in c ? ["filled", ""] : "is" in c ? ["is", c.is] : ["not", c.not];
    const args = [spec.parentTable, spec.parentKey, c.column, mode, value, message(name, spec.label, k.what)].map(text).join(", ");
    const sql = `CREATE TRIGGER ${id(name)} BEFORE ${k.event} ON ${id(spec.table)}\nFOR EACH ROW${k.when === null ? "" : `\nWHEN (${k.when})`}\nEXECUTE FUNCTION ${GUARD_PREFIX}parent(${args})`;
    return { name, table: spec.table, sql, hash: shortHash(sql) };
  });
  if (provider === "postgres") out.push(rowTrigger({ provider, table: spec.table, label: spec.label, kind: "truncate", event: "TRUNCATE", what: "Leeren", when: null }));
  return out;
}

/** Tabellen, deren Trigger auf die genannte Tabelle zugreifen (SQLite prueft das beim Umbenennen). */
export function dependentTables(table: string): string[] {
  return CHILD_GUARDS.filter((g) => g.parentTable === table).map((g) => g.table);
}

export type ColumnsByTable = ReadonlyMap<string, readonly string[]>;

/** Alle Trigger fuer die vorhandenen Tabellen; eine fehlende Tabelle (aelterer Stand) bekommt keine. */
export function buildGuardTriggers(provider: GuardProvider, columns: ColumnsByTable): GuardTrigger[] {
  const cols = (table: string): string[] | null => {
    const c = columns.get(table);
    return c && c.length > 0 ? [...c].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)) : null;
  };
  const out: GuardTrigger[] = [];
  for (const g of ROW_GUARDS) {
    const c = cols(g.table);
    if (c) out.push(...rowGuardTriggers(provider, g, c));
  }
  for (const g of CHILD_GUARDS) {
    const c = cols(g.table);
    if (c && cols(g.parentTable)) out.push(...childGuardTriggers(provider, g, c));
  }
  return out;
}

function pgFunction(name: string, body: string): GuardFunction {
  return { name, body, sql: `CREATE OR REPLACE FUNCTION ${name}() RETURNS trigger LANGUAGE plpgsql AS $oig$${body}$oig$` };
}

/** PostgreSQL: zwei gemeinsame Trigger-Funktionen. Der Elternbeleg wird im Schema der Tabelle gesucht, nicht im Suchpfad. */
export const PG_GUARD_FUNCTIONS: readonly GuardFunction[] = [
  pgFunction(
    `${GUARD_PREFIX}block`,
    `
BEGIN
  RAISE EXCEPTION '%', TG_ARGV[0];
END
`,
  ),
  pgFunction(
    `${GUARD_PREFIX}parent`,
    `
DECLARE
  parents text[] := '{}';
  test text;
  hit boolean;
BEGIN
  IF TG_OP <> 'INSERT' THEN parents := parents || (to_jsonb(OLD) ->> TG_ARGV[1]); END IF;
  IF TG_OP <> 'DELETE' THEN parents := parents || (to_jsonb(NEW) ->> TG_ARGV[1]); END IF;
  test := CASE TG_ARGV[3]
    WHEN 'filled' THEN format('%I IS NOT NULL', TG_ARGV[2])
    WHEN 'is' THEN format('%I = %L', TG_ARGV[2], TG_ARGV[4])
    ELSE format('%I IS DISTINCT FROM %L', TG_ARGV[2], TG_ARGV[4])
  END;
  EXECUTE format('SELECT EXISTS (SELECT 1 FROM %I.%I WHERE "id" = ANY ($1) AND %s)', TG_TABLE_SCHEMA, TG_ARGV[0], test) INTO hit USING parents;
  IF hit THEN RAISE EXCEPTION '%', TG_ARGV[5]; END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END
`,
  ),
];

/** Kopf fuer eine Migration, die geschuetzte Tabellen umbaut oder Bestand aendert (`npm run db:guards -- kopf <Tabellen>`). */
export function migrationHeader(provider: GuardProvider, tables: readonly string[]): string {
  const affected = new Set(tables);
  // SQLite prueft beim Umbenennen auch Trigger anderer Tabellen, die auf die umgebaute zugreifen.
  if (provider === "sqlite") for (const t of tables) for (const d of dependentTables(t)) affected.add(d);
  // Die Namen haengen nicht von den Spalten ab.
  const columns: ColumnsByTable = new Map(GUARDED_TABLES.map((t) => [t, ["id"]]));
  const lines = buildGuardTriggers(provider, columns)
    .filter((t) => affected.has(t.table))
    .map((t) => (provider === "sqlite" ? `DROP TRIGGER IF EXISTS ${id(t.name)};` : `DROP TRIGGER IF EXISTS ${id(t.name)} ON ${id(t.table)};`));
  return [`-- oig-schutz: aus fuer ${[...affected].sort().join(", ")} (der Programmstart richtet ihn wieder ein)`, ...lines, ""].join("\n");
}
