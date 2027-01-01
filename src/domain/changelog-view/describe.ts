/**
 * Übersetzt den gespeicherten Inhalt eines Protokolleintrags in „vorher / nachher“ und einzelne Angaben. Das Protokoll ist über die
 * Jahre gewachsen und kennt mehrere Formen; alle bleiben lesbar, weil alte Einträge nie umgeschrieben werden:
 *  - `{ name, changes: { feld: { from, to } | { changed: true } } }`  (src/domain/audit/record.ts)
 *  - `{ feld: { from, to } }`, `{ from, to }`, `{ before, after }`
 *  - `{ changedFields: [...] }` bei Entwürfen
 *  - einfache Angaben, z. B. Nummer und Betrag beim Festschreiben
 */
import { CHANGE_ACTIONS, STATUS_PREFIX } from "./labels";
import { AUDIT_TABLES, type AuditTable } from "@/domain/audit/logged-fields";
import { AREA_LABELS } from "@/lib/auth/areas";
import { changeFieldLabel, changeValue, docTypeText, isBareCode, type ValueContext } from "./fields";
import { statusLabel } from "@/lib/status-label";

export interface ChangeLine {
  field: string;
  label: string;
  from: string;
  to: string;
  /** Der Inhalt steht bewusst nicht im Protokoll (Geheimnis oder persönliche Angabe). */
  hidden: boolean;
}

export interface ChangeFact {
  label: string;
  value: string;
}

export interface ChangeDescription {
  /** Name zum Zeitpunkt der Änderung, auch wenn es das Ziel nicht mehr gibt. */
  name: string | null;
  changes: ChangeLine[];
  facts: ChangeFact[];
}

const FIELD_ORDER = new Map<string, readonly string[]>(Object.values(AUDIT_TABLES).map((t: AuditTable) => [t.entity, [...t.value, ...(t.changed ?? [])]]));

/** Kalendertage in einem gespeicherten Namen, z. B. „2027-01-04 Musterstadt nach Beispielort“. */
const daysDe = (s: string): string => s.replace(/\b(\d{4})-(\d{2})-(\d{2})\b(?!-)/g, "$3.$2.$1");

type Rec = Record<string, unknown>;
const isRecord = (v: unknown): v is Rec => typeof v === "object" && v !== null && !Array.isArray(v);
const isPair = (v: unknown): v is { from: unknown; to: unknown } => isRecord(v) && "from" in v && "to" in v && Object.keys(v).length === 2;
const isHidden = (v: unknown): boolean => isRecord(v) && v.changed === true && Object.keys(v).length === 1;

/** Feld, um das es bei `{ from, to }` ohne Feldnamen geht. */
const FIELD_OF_ACTION: Readonly<Record<string, string>> = {
  COST_CENTER: "costCenterId",
  PROJECT: "projectId",
  TAXATION: "taxation",
  ZM_PERIOD: "zmPeriod",
  BOOKKEEPING_START: "bookkeepingStart",
  STATUS: "status",
};
const LABEL_OF_FIELD: Readonly<Record<string, string>> = { zmPeriod: "Zusammenfassende Meldung" };

/** Bankverbindungen stehen unter „Einstellungen“; wem sie gehört, sagt `target`. */
const BANK_TARGETS: Readonly<Record<string, string>> = { ORGANIZATION: "Bankverbindung der Firma", PAYMENT_METHOD: "Bankverbindung einer Zahlungsmethode" };

const NAME_KEYS = ["name", "number", "docNumber", "filename", "title", "email"] as const;
/** Steht schon an anderer Stelle oder sagt Menschen nichts; die technische Ansicht zeigt alles. */
const NOT_A_FACT = new Set<string>(["changes", "changed", "changedFields", "fields", "from", "to", "before", "after", "name", "target", "sha256", "requestSha256", "contentSha256", "idempotencyId", "via", "createdBy", "channelId", "lines", "action"]);

const labelOf = (field: string): string => LABEL_OF_FIELD[field] ?? changeFieldLabel(field) ?? field;

function line(field: string, from: unknown, to: unknown, ctx: ValueContext): ChangeLine {
  return { field, label: labelOf(field), from: changeValue(field, from, ctx), to: changeValue(field, to, ctx), hidden: false };
}

const hiddenLine = (field: string): ChangeLine => ({ field, label: labelOf(field), from: "", to: "", hidden: true });

/** Zwei ganze Stände: nur die Felder, die sich unterscheiden. */
function compared(before: unknown, after: unknown, ctx: ValueContext): ChangeLine[] {
  const a = isRecord(before) ? before : {};
  const b = isRecord(after) ? after : {};
  const currency = b.currency ?? a.currency;
  const own: ValueContext = typeof currency === "string" ? { ...ctx, currency } : ctx;
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => JSON.stringify(a[k] ?? null) !== JSON.stringify(b[k] ?? null)).map((k) => line(k, a[k], b[k], own));
}

/** Ein Feld, das selbst aus mehreren Angaben besteht (z. B. von Hand erfasste Kopfdaten): jede Angabe bekommt ihre Zeile. Rechte bleiben zusammen. */
function pairLines(field: string, from: unknown, to: unknown, ctx: ValueContext): ChangeLine[] {
  const parts = [from, to].filter((v) => v !== null && v !== undefined);
  const nested = parts.length > 0 && parts.every(isRecord) && !parts.some((v) => Object.keys(v as Rec).some((k) => k in AREA_LABELS));
  return nested ? compared(from, to, ctx) : [line(field, from, to, ctx)];
}

const NUMBER_RANGE = "NUMBER_RANGE:";
/** Ziele ohne eigenen Datensatz, deren Kennung spricht. */
export const nameFromId = (entityId: string): string | null => (entityId.startsWith(NUMBER_RANGE) ? `Nummernkreis ${docTypeText(entityId.slice(NUMBER_RANGE.length))}` : null);

export function describeChange(entity: string, action: string, diff: unknown, ctx: ValueContext): ChangeDescription {
  if (!isRecord(diff)) return { name: null, changes: [], facts: [] };
  const own: ValueContext = typeof diff.currency === "string" ? { ...ctx, currency: diff.currency } : ctx;
  const changes: ChangeLine[] = [];

  if (isRecord(diff.changes)) for (const [f, v] of Object.entries(diff.changes)) changes.push(...(isPair(v) ? pairLines(f, v.from, v.to, own) : [hiddenLine(f)]));
  if ("before" in diff && "after" in diff) changes.push(...compared(diff.before, diff.after, own));
  if ("from" in diff && "to" in diff) {
    const field = FIELD_OF_ACTION[action];
    if (isRecord(diff.from) || isRecord(diff.to)) changes.push(...compared(diff.from, diff.to, own));
    else changes.push(line(field ?? (action.startsWith(STATUS_PREFIX) ? "status" : "value"), diff.from, diff.to, own));
  }
  for (const [f, v] of Object.entries(diff)) {
    if (f === "changes") continue;
    if (isPair(v)) changes.push(...pairLines(f, v.from, v.to, own));
    else if (isHidden(v)) changes.push(hiddenLine(f));
  }

  // Gespeichert ist alphabetisch; lesbar ist die Reihenfolge der Feldliste (Datum und Ort vor Nebensachen).
  const order = FIELD_ORDER.get(entity) ?? [];
  const rank = (f: string): number => (order.includes(f) ? order.indexOf(f) : order.length);
  changes.sort((a, b) => rank(a.field) - rank(b.field));

  const facts: ChangeFact[] = [];
  const named = diff.changedFields ?? diff.fields;
  if (Array.isArray(named) && named.length > 0) facts.push({ label: "Geänderte Angaben", value: [...new Set(named.map((f) => labelOf(String(f))))].join(", ") });
  // Bei vollständigem „vorher / nachher“ wiederholen die übrigen Angaben nur den neuen Stand.
  const covered = new Set(changes.map((c) => c.field));
  for (const [f, v] of Object.entries(diff)) {
    if (NOT_A_FACT.has(f) || covered.has(f) || isPair(v) || isHidden(v) || v === null || v === "" || isRecord(v) || isBareCode(f, v) || /(Sha256|Hmac|Hash|Id|Ids)$/.test(f)) continue;
    const label = changeFieldLabel(f);
    if (label !== null && (changes.length === 0 || f === "reason" || f === "number")) facts.push({ label, value: changeValue(f, v, own) });
  }

  const bank = typeof diff.target === "string" ? BANK_TARGETS[diff.target] : undefined;
  if (bank) return { name: bank, changes, facts };
  const nameKey = NAME_KEYS.find((k) => (typeof diff[k] === "string" && diff[k] !== "") || (k === "number" && typeof diff[k] === "number"));
  return { name: nameKey ? daysDe(String(diff[nameKey])) : null, changes, facts };
}

export function actionLabel(action: string, entity?: string): string {
  if (entity === "SYSTEM_VERSION") return "neuer Stand";
  const known = CHANGE_ACTIONS[action];
  if (known) return known.label;
  return action.startsWith(STATUS_PREFIX) ? `Status: ${statusLabel(action.slice(STATUS_PREFIX.length))}` : "geändert";
}
