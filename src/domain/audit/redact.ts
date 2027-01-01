/**
 * Interne Notizen gehoeren nicht in die Uebergabe an den Pruefer: im Aenderungsprotokoll wird ihr Text ersetzt, alles andere
 * bleibt unveraendert. Zugangslinks sind schon beim Protokollieren unkenntlich (src/domain/portal/mask.ts).
 */
const PRIVATE_KEYS = new Set(["internalNotes", "internalNote", "internal_notes"]);
const REMOVED = "[interne Notiz entfernt]";

function strip(v: unknown): { value: unknown; changed: boolean } {
  if (Array.isArray(v)) {
    const parts = v.map(strip);
    return { value: parts.map((p) => p.value), changed: parts.some((p) => p.changed) };
  }
  if (typeof v !== "object" || v === null) return { value: v, changed: false };
  let changed = false;
  const out: Record<string, unknown> = {};
  for (const [k, x] of Object.entries(v)) {
    if (PRIVATE_KEYS.has(k) && x !== null && x !== "" && typeof x !== "boolean") {
      out[k] = REMOVED;
      changed = true;
      continue;
    }
    const inner = strip(x);
    out[k] = inner.value;
    changed ||= inner.changed;
  }
  return { value: out, changed };
}

/** Aenderungen eines Protokolleintrags ohne interne Notizen. `changed` = die Zeile laesst sich nicht mehr selbst nachrechnen. */
export function redactDiff(json: string): { json: string; changed: boolean } {
  if (![...PRIVATE_KEYS].some((k) => json.includes(`"${k}"`))) return { json, changed: false };
  try {
    const r = strip(JSON.parse(json));
    return r.changed ? { json: JSON.stringify(r.value), changed: true } : { json, changed: false };
  } catch {
    return { json, changed: false };
  }
}
