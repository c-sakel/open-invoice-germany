/**
 * Stammdaten und Einstellungen ändern und dabei festhalten, was sich geändert hat (GoBD Rz. 107 bis 112): die beobachteten Zeilen
 * werden vor und nach dem Schreiben gelesen, der Unterschied geht in derselben Transaktion ins verkettete Änderungsprotokoll.
 * Welche Felder mit Inhalt erscheinen und welche nur als „geändert“, steht in ./tables.ts.
 *
 * Form des Eintrags: `{ name, changes: { feld: { from, to } } }`; bei Geheimnissen und persönlichen Angaben
 * `{ changed: true }` statt der Werte. Eine neue Zeile hat überall `from: null`, eine gelöschte `to: null`.
 */
import type { Prisma } from "@/generated/prisma/client";
import { withChangeLogRetry } from "@/lib/chain-retry";
import { dbInternal } from "@/lib/db";
import { lockOrganization } from "@/lib/db-lock";
import { appendChangeLogs, type ChangeLogInput } from "@/domain/audit";
import { AUDIT_TABLES, type AuditRow, type AuditTable, type AuditTableKey } from "./logged-fields";

type Tx = Prisma.TransactionClient;

export interface RecordContext {
  orgId: string;
  actor: string;
  at?: Date;
  /** Genauere Bezeichnung als CREATE, UPDATE, DELETE, z. B. ARCHIVE. Gilt für geänderte Zeilen. */
  action?: string;
  /** Weitere Angaben zum Eintrag, z. B. der Grund. Nie Geheimnisse. */
  extra?: Record<string, unknown>;
}

export interface Watch {
  table: AuditTableKey;
  where: Record<string, unknown>;
}

export type FieldChange = { from: unknown; to: unknown } | { changed: true };

interface Snap {
  name: string | null;
  values: AuditRow;
  hidden: AuditRow;
}

/** Datum als ISO-Text, JSON-Spalten gelesen, sonst unverändert. */
function plain(field: string, v: unknown): unknown {
  if (v === undefined || v === null) return null;
  if (v instanceof Date) return v.toISOString();
  if (typeof v === "bigint") return v.toString();
  if (field.endsWith("Json") && typeof v === "string") {
    try {
      return JSON.parse(v);
    } catch {
      return v;
    }
  }
  return v;
}

function snapOf(t: AuditTable, row: AuditRow): Snap {
  const values: AuditRow = {};
  const hidden: AuditRow = {};
  const value = new Set(t.value);
  const skip = new Set(t.skip ?? []);
  const nested = new Set(Object.keys(t.include ?? {}));
  for (const [field, v] of Object.entries(row)) {
    if (skip.has(field) || nested.has(field)) continue;
    (value.has(field) ? values : hidden)[field] = plain(field, v);
  }
  return { name: t.name(row), values: { ...values, ...(t.derive?.(row) ?? {}) }, hidden };
}

async function snapshot(tx: Tx, w: Watch): Promise<Map<string, Snap>> {
  const t: AuditTable = AUDIT_TABLES[w.table];
  const delegate = (tx as unknown as Record<string, { findMany(args: unknown): Promise<AuditRow[]> }>)[t.model]!;
  const rows = await delegate.findMany({ where: w.where, ...(t.include ? { include: t.include } : {}) });
  return new Map(rows.map((r) => [t.key ? t.key(r) : String(r.id), snapOf(t, r)]));
}

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** Unterschied zweier Stände; leer heißt: nichts zu protokollieren. */
export function changesOf(before: Pick<Snap, "values" | "hidden"> | null, after: Pick<Snap, "values" | "hidden"> | null): Record<string, FieldChange> {
  const out: Record<string, FieldChange> = {};
  const fields = (k: "values" | "hidden"): string[] => [...new Set([...Object.keys(before?.[k] ?? {}), ...Object.keys(after?.[k] ?? {})])];
  for (const f of fields("values")) {
    const from = before?.values[f] ?? null;
    const to = after?.values[f] ?? null;
    if (!same(from, to)) out[f] = { from, to };
  }
  for (const f of fields("hidden")) if (!same(before?.hidden[f], after?.hidden[f])) out[f] = { changed: true };
  return out;
}

async function writeDiff(tx: Tx, ctx: RecordContext, w: Watch, before: Map<string, Snap>, after: Map<string, Snap>): Promise<void> {
  const { entity } = AUDIT_TABLES[w.table];
  const at = ctx.at ?? new Date();
  const entries: ChangeLogInput[] = [];
  for (const id of new Set([...before.keys(), ...after.keys()])) {
    const was = before.get(id) ?? null;
    const is = after.get(id) ?? null;
    const changes = changesOf(was, is);
    if (was !== null && is !== null && Object.keys(changes).length === 0) continue;
    const action = was === null ? "CREATE" : is === null ? "DELETE" : (ctx.action ?? "UPDATE");
    entries.push({ orgId: ctx.orgId, entity, entityId: id, action, actor: ctx.actor, at, diff: { name: (is ?? was)!.name, changes, ...ctx.extra } });
  }
  await appendChangeLogs(tx, entries);
}

/** Führt `fn` aus und protokolliert jede Zeile aus `watch`, die danach anders ist, fehlt oder neu ist. */
export async function recordChanges<T>(tx: Tx, ctx: RecordContext, watch: Watch | readonly Watch[], fn: () => Promise<T>): Promise<T> {
  const list = Array.isArray(watch) ? (watch as readonly Watch[]) : [watch as Watch];
  const before: Map<string, Snap>[] = [];
  for (const w of list) before.push(await snapshot(tx, w));
  const result = await fn();
  for (const [i, w] of list.entries()) await writeDiff(tx, ctx, w, before[i]!, await snapshot(tx, w));
  return result;
}

/** Protokolliert gerade angelegte Zeilen. */
export async function recordCreated(tx: Tx, ctx: RecordContext, table: AuditTableKey, ids: string | readonly string[]): Promise<void> {
  const w: Watch = { table, where: { id: typeof ids === "string" ? ids : { in: [...ids] } } };
  await writeDiff(tx, ctx, w, new Map(), await snapshot(tx, w));
}

/**
 * Transaktion mit Protokoll: nacheinander je Firma (Sperre auf der Firma) und bei einem Zusammenstoß in der Kette wiederholt.
 * `fn` darf deshalb nichts außerhalb der Datenbank tun.
 */
export function recordedTx<T>(orgId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return withChangeLogRetry(() =>
    dbInternal.$transaction(async (tx) => {
      await lockOrganization(tx, orgId);
      return fn(tx);
    }),
  );
}

/** Kurzform: eine Transaktion, in der nur die beobachteten Zeilen geschrieben werden. */
export function recordedChange<T>(ctx: RecordContext, watch: Watch | readonly Watch[], fn: (tx: Tx) => Promise<T>): Promise<T> {
  return recordedTx(ctx.orgId, (tx) => recordChanges(tx, ctx, watch, () => fn(tx)));
}
