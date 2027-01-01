/**
 * Allgemeine Schicht des Prisma-Guards (src/lib/db.ts), aus derselben Beschreibung wie die Datenbank-Trigger (db-guards/spec.ts):
 *
 * 1. Jedes dort genannte Modell ist ueber den geschuetzten Client nur so aenderbar, wie die Beschreibung es erlaubt.
 * 2. Verschachteltes Schreiben (`organization.update({ data: { invoices: { update } } })`) wird in jeder Tiefe geprueft; die
 *    einzelnen Guards in db.ts sehen nur den obersten Aufruf.
 *
 * Reine Funktionen ueber dem Datenmodell des Clients, kein Datenbankzugriff.
 */
import { CHILD_GUARDS, ROW_GUARDS, type RowGuardSpec } from "./db-guards/spec";

export interface RelationField {
  name: string;
  kind: string;
  type: string;
  relationFromFields?: readonly string[];
}
export type DataModel = Readonly<Record<string, { fields: readonly RelationField[] }>>;

export class ProtectedRecordError extends Error {
  constructor(model: string, detail: string) {
    super(`GoBD: „${model}“ ist ein Nachweis und nicht änderbar (${detail}). Änderungen laufen nur über die Fachdienste.`);
    this.name = "ProtectedRecordError";
  }
}

const ROWS: ReadonlyMap<string, RowGuardSpec> = new Map(ROW_GUARDS.map((g) => [g.table, g]));
const CHILDREN = new Map(CHILD_GUARDS.map((g) => [g.table, g]));

/** Entstehen nur in Fachdiensten (mit Pruefung von Summen, Perioden, Nummern): auch verschachteltes Anlegen ist gesperrt. */
const SERVICE_CREATED: ReadonlySet<string> = new Set([
  "ChangeLog", "ChainVerification", "ArchiveCheckRun", "ArchivedDocument", "JournalEntry", "JournalLine", "JournalExportItem", "IncomingPayment", "AccountingPeriod",
  "BankAssignment", "BankRuleHit", "BankStatementBalance", "CashEntry", "CashCount", "AssetEvent", "FixedAsset", "TaxReportSnapshot", "EuerYearDecision",
  "ExternalIncome", "ExternalIncomeLine", "ExternalIncomePayment", "Payment", "FinalInvoiceDeduction",
]);
/** Direktes Anlegen ueber den geschuetzten Client: nur der Protokollschreiber und die Pruefungen selbst. */
const TOP_LEVEL_CREATE_BLOCKED: ReadonlySet<string> = new Set(["ChainVerification", "ArchiveCheckRun"]);

const UPDATE_OPS: ReadonlySet<string> = new Set(["update", "updateMany", "updateManyAndReturn", "upsert"]);
const DELETE_OPS: ReadonlySet<string> = new Set(["delete", "deleteMany"]);
const CREATE_OPS: ReadonlySet<string> = new Set(["create", "createMany", "createManyAndReturn", "upsert"]);
const LINK_OPS: ReadonlySet<string> = new Set(["connect", "connectOrCreate", "set", "disconnect"]);
const MAX_DEPTH = 12;

type Obj = Record<string, unknown>;
const isObject = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v) && !(v instanceof Date) && !(v instanceof Uint8Array);
const items = (v: unknown): unknown[] => (v === undefined ? [] : Array.isArray(v) ? v : [v]);

/** Direkter Aufruf auf einem geschuetzten Modell. Vom Status abhaengige Modelle prueft db.ts selbst. */
function assertTopLevel(model: string, op: string, args: Obj): void {
  if (TOP_LEVEL_CREATE_BLOCKED.has(model) && CREATE_OPS.has(op)) throw new ProtectedRecordError(model, op);
  const spec = ROWS.get(model);
  if (!spec) return;
  if (DELETE_OPS.has(op) && spec.delete === "never") throw new ProtectedRecordError(model, op);
  if (!UPDATE_OPS.has(op) || spec.update === false || spec.lockedWhen) return;
  const allowed = new Set([...(spec.update.free ?? []), ...(spec.update.once ?? []), ...(spec.update.clearable ?? [])]);
  const data = op === "upsert" ? args.update : args.data;
  const bad = isObject(data) ? Object.keys(data).filter((k) => !allowed.has(k)) : [];
  if (bad.length > 0) throw new ProtectedRecordError(model, bad.join(", "));
}

/** Verschachtelt geaendert oder geloescht werden duerfen nur ungeschuetzte Modelle sowie die Positionen des eigenen Kopfes (den prueft db.ts). */
function nestedChangeBlocked(target: string, op: string, ownHead: boolean): boolean {
  if (CHILDREN.has(target)) return !ownHead;
  const spec = ROWS.get(target);
  if (!spec) return false;
  return DELETE_OPS.has(op) ? spec.delete !== "free" : spec.update !== false;
}

function walk(models: DataModel, model: string, data: unknown, depth: number): void {
  if (depth > MAX_DEPTH) throw new ProtectedRecordError(model, "Verschachtelung zu tief");
  for (const row of items(data)) {
    if (!isObject(row)) continue;
    for (const field of models[model]?.fields ?? []) {
      if (field.kind !== "object" || !isObject(row[field.name])) continue;
      const target = field.type;
      // Liegt der Fremdschluessel beim Ziel, schreibt auch ein Verknuepfen in dessen Zeile.
      const writesTarget = (field.relationFromFields ?? []).length === 0;
      const ownHead = depth === 0 && CHILDREN.get(target)?.parentTable === model;
      for (const [op, value] of Object.entries(row[field.name] as Obj)) {
        if (value === undefined) continue;
        const detail = `${model}.${field.name}.${op}`;
        if ((UPDATE_OPS.has(op) || DELETE_OPS.has(op)) && nestedChangeBlocked(target, op, ownHead)) throw new ProtectedRecordError(target, detail);
        if (LINK_OPS.has(op) && writesTarget && nestedChangeBlocked(target, "update", ownHead)) throw new ProtectedRecordError(target, detail);
        if ((CREATE_OPS.has(op) || op === "connectOrCreate") && SERVICE_CREATED.has(target)) throw new ProtectedRecordError(target, detail);
        for (const v of items(value)) {
          if (!isObject(v)) continue;
          if (op === "create") walk(models, target, v, depth + 1);
          else if (op === "createMany") walk(models, target, v.data, depth + 1);
          else if (op === "connectOrCreate") walk(models, target, v.create, depth + 1);
          else if (op === "upsert") {
            walk(models, target, v.create, depth + 1);
            walk(models, target, v.update, depth + 1);
          } else if (UPDATE_OPS.has(op)) walk(models, target, "data" in v ? v.data : v, depth + 1);
        }
      }
    }
  }
}

/** Prueft einen Aufruf des geschuetzten Clients; wirft `ProtectedRecordError`. */
export function assertProtectedWrite(models: DataModel, model: string, op: string, rawArgs: unknown): void {
  if (!UPDATE_OPS.has(op) && !DELETE_OPS.has(op) && !CREATE_OPS.has(op)) return;
  const args = isObject(rawArgs) ? rawArgs : {};
  assertTopLevel(model, op, args);
  if (op === "upsert") {
    walk(models, model, args.create, 0);
    walk(models, model, args.update, 0);
  } else walk(models, model, args.data, 0);
}
