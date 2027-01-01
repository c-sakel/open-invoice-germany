/**
 * Lesbare Sicht auf die eingecheckte OpenAPI-Datei (openapi/openapi.json) fuer die Dokumentation im Programm. Nur lesen und
 * kuerzen: die Datei selbst entsteht aus den `spec`-Exporten der Routen (src/api/openapi.ts).
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { AREA_LABELS, type Area } from "@/lib/auth/areas";
import { apiScopeOf, scopeLabel } from "@/lib/auth/api-areas";

type Json = Record<string, unknown>;

export interface DocOp {
  /** `GET /api/v1/Invoice`, zugleich Angabe in der Adresse der Doku. */
  id: string;
  method: string;
  path: string;
  /** Kurzer Titel; Einzelheiten der Zusammenfassung stehen in `more`. */
  summary: string;
  more: string | null;
  /** read | write | send | admin */
  scope: string;
  /** Erster Teil der Adresse (`Invoice`). */
  tag: string;
}

export interface DocGroup {
  label: string;
  ops: DocOp[];
}

export interface DocField {
  name: string;
  type: string;
  required: boolean;
  description: string | null;
}

export interface DocDetail extends DocOp {
  areas: string | null;
  pathParams: DocField[];
  queryParams: DocField[];
  body: DocField[];
  bodyExample: string | null;
  responseExample: string | null;
  errors: { status: string; description: string }[];
}

interface Operation {
  summary?: string;
  description?: string;
  tags?: string[];
  parameters?: Json[];
  requestBody?: { content?: Record<string, { schema?: Json; example?: unknown }> };
  responses?: Record<string, { description?: string; content?: Record<string, { schema?: Json; examples?: Record<string, Json> }> }>;
}

interface Spec {
  paths: Record<string, Record<string, Operation>>;
  components: { examples: Record<string, { value: unknown }>; schemas: Record<string, Json> };
}

let cached: Spec | null = null;
function spec(): Spec {
  return (cached ??= JSON.parse(readFileSync(path.join(process.cwd(), "openapi", "openapi.json"), "utf8")) as Spec);
}

const scopeOf = (op: Operation): string => /Scope: `(\w+)`/.exec(op.description ?? "")?.[1] ?? "read";

function toOp(method: string, p: string, op: Operation): DocOp {
  const m = method.toUpperCase();
  const text = op.summary ?? "";
  // "Rechnung anlegen (Entwurf) oder mit finalize: ... — Idempotency-Key Pflicht" -> Titel "Rechnung anlegen".
  const cut = text.length > 70 ? text.search(/ \(| — |: |; /) : -1;
  const [summary, more] = cut > 8 ? [text.slice(0, cut), text] : [text, null];
  return { id: `${m} ${p}`, method: m, path: p, summary, more, scope: scopeOf(op), tag: op.tags?.[0] ?? "" };
}

const COMMON = "Übergreifend";

/** Alle Adressen, sortiert nach Arbeitsbereich wie bei Benutzern und Schluesseln. */
export function docGroups(): DocGroup[] {
  const groups = new Map<string, DocOp[]>([...Object.values(AREA_LABELS), COMMON].map((l) => [l, []]));
  for (const [p, methods] of Object.entries(spec().paths)) {
    for (const [method, op] of Object.entries(methods)) {
      const scope = apiScopeOf(p);
      const first = scope?.length === 1 || (scope && scope.length < 8) ? scope[0] : null;
      const area: Area | null = typeof first === "string" ? (first as Area) : first && first.length < 8 ? first[0]! : null;
      groups.get(area ? AREA_LABELS[area] : COMMON)!.push(toOp(method, p, op));
    }
  }
  return [...groups].map(([label, ops]) => ({ label, ops })).filter((g) => g.ops.length > 0);
}

const deref = (s: Json | undefined): Json => {
  const ref = typeof s?.$ref === "string" ? s.$ref.split("/").pop()! : null;
  return ref ? (spec().components.schemas[ref] ?? {}) : (s ?? {});
};

const TYPES: Record<string, string> = { string: "Text", integer: "ganze Zahl", number: "Zahl", boolean: "ja/nein", array: "Liste", object: "Objekt", null: "leer" };

function typeLabel(raw: Json): string {
  const s = deref(raw);
  const variants = (s.anyOf ?? s.oneOf) as Json[] | undefined;
  if (variants) return [...new Set(variants.map(typeLabel))].join(" oder ");
  if (s.const !== undefined) return JSON.stringify(s.const);
  if (Array.isArray(s.enum)) return s.enum.map(String).join(" | ");
  const types = (Array.isArray(s.type) ? s.type : [s.type]).filter((t): t is string => typeof t === "string");
  if (types.includes("array") && s.items) return `Liste aus ${typeLabel(s.items as Json)}`;
  if (s.format === "date-time") return "Zeitpunkt (ISO 8601)";
  if (s.format === "date") return "Datum (JJJJ-MM-TT)";
  return types.filter((t) => t !== "null").map((t) => TYPES[t] ?? t).join(" oder ") || "beliebig";
}

/** Felder eines Objekts; verschachtelte Objekte und Listen von Objekten eine Ebene tiefer (`lines[].description`). */
function fieldsOf(raw: Json | undefined, prefix = "", depth = 0): DocField[] {
  const s = deref(raw);
  const parts = (s.allOf ?? s.anyOf ?? s.oneOf) as Json[] | undefined;
  if (!s.properties && parts) {
    const seen = new Set<string>();
    // Bei Alternativen ist kein Feld immer Pflicht.
    return parts.flatMap((p) => fieldsOf(p, prefix, depth)).filter((f) => !seen.has(f.name) && seen.add(f.name)).map((f) => (s.allOf ? f : { ...f, required: false }));
  }
  const required = new Set((s.required as string[] | undefined) ?? []);
  return Object.entries((s.properties as Record<string, Json> | undefined) ?? {}).flatMap(([name, value]) => {
    const v = deref(value);
    const own: DocField = { name: prefix + name, type: typeLabel(value), required: required.has(name), description: (value.description ?? v.description ?? null) as string | null };
    if (depth >= 1) return [own];
    const item = deref(v.items as Json | undefined);
    const nested = v.properties ? fieldsOf(v, `${prefix}${name}.`, depth + 1) : item.properties ? fieldsOf(item, `${prefix}${name}[].`, depth + 1) : [];
    return [own, ...nested];
  });
}

/** Beispiel auf die Pflichtfelder gekuerzt: so laesst es sich ausfuellen, statt erst dreissig erfundene Werte zu loeschen. */
function requiredOnly(raw: Json | undefined, value: unknown): unknown {
  const s = deref(raw);
  if (Array.isArray(value)) return value.map((v) => requiredOnly(s.items as Json | undefined, v));
  const required = (s.required as string[] | undefined) ?? [];
  if (value === null || typeof value !== "object" || !s.properties || required.length === 0) return value;
  const props = s.properties as Record<string, Json>;
  return Object.fromEntries(Object.entries(value).filter(([k]) => required.includes(k)).map(([k, v]) => [k, requiredOnly(props[k], v)]));
}

const toField = (p: Json): DocField => {
  const s = (p.schema as Json | undefined) ?? {};
  return { name: String(p.name), type: typeLabel(s), required: p.required === true, description: (p.description ?? s.description ?? null) as string | null };
};

export function docDetail(id: string): DocDetail | null {
  const space = id.indexOf(" ");
  const [method, p] = [id.slice(0, space).toLowerCase(), id.slice(space + 1)];
  const methods = Object.hasOwn(spec().paths, p) ? spec().paths[p]! : null;
  const op = methods && Object.hasOwn(methods, method) ? methods[method]! : null;
  if (!op) return null;
  const params = (op.parameters ?? []).filter((x) => typeof x.name === "string");
  const json = op.requestBody?.content?.["application/json"];
  const responses = Object.entries(op.responses ?? {});
  const ok = responses.find(([status]) => status.startsWith("2"))?.[1].content?.["application/json"];
  const example = Object.values(ok?.examples ?? {})[0];
  const ref = typeof example?.$ref === "string" ? example.$ref.split("/").pop()! : null;
  const value = ref ? spec().components.examples[ref]?.value : example?.value;
  const scope = apiScopeOf(p);
  return {
    ...toOp(method, p, op),
    areas: scope && scope.length < 8 && !(Array.isArray(scope[0]) && scope[0].length === 8) ? scopeLabel(scope) : null,
    pathParams: params.filter((x) => x.in === "path").map(toField),
    queryParams: params.filter((x) => x.in === "query").map(toField),
    // Pflichtfelder zuerst; die Sortierung ist stabil, verschachtelte Felder bleiben unter sich in Reihenfolge.
    body: fieldsOf(json?.schema).sort((a, b) => Number(b.required) - Number(a.required)),
    bodyExample: json?.example === undefined ? null : JSON.stringify(requiredOnly(json.schema, json.example), null, 2),
    responseExample: value === undefined ? null : JSON.stringify(value, null, 2),
    errors: responses.filter(([status]) => !status.startsWith("2")).map(([status, r]) => ({ status, description: r.description ?? "" })),
  };
}
