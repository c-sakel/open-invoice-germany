/**
 * Kanonische Werte der Meldungen (rein): Grundlage des Werte-Hashes aller Berichte (EÜR, USt-VA, Sondervorauszahlung,
 * ZM) und der festgehaltenen Meldungen (`TaxReportSnapshot`, Plan 24d D13).
 *
 * - Werte sind eine flache Zuordnung Schlüssel → ganze Cent (sicherer Ganzzahlbereich) oder Text. Schlüssel nach Zeile
 *   und Spalte bzw. Kennzahl (Kennzahlen sind im Vordruck nicht immer eindeutig) oder nach USt-IdNr. und Art (ZM).
 * - Text: JSON-Objekt mit nach Code-Einheiten sortierten Schlüsseln (unabhängig von Einfügereihenfolge und
 *   Gebietsschema; ganzzahlige Schlüssel werden nicht wie bei `JSON.stringify` vorgezogen). SHA-256 über diesen Text.
 * - Quell-Hash: über die nach Id sortierten Paare (Journal-Id, `contentSha256`) und die sortierten Entscheidungs-Ids.
 *
 * Ungültige Werte sind Programmierfehler (Error), keine Bedienfehler.
 */
import { createHash } from "node:crypto";
import { z } from "zod";

export type CanonicalScalar = number | string;
export type CanonicalValues = Record<string, CanonicalScalar>;

function byCodeUnit(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function assertScalar(key: string, v: unknown): asserts v is CanonicalScalar {
  if (key.length === 0) throw new Error("Kanonische Werte: leerer Schlüssel");
  if (typeof v === "string") return;
  if (typeof v === "number" && Number.isSafeInteger(v)) return;
  throw new Error(`Kanonische Werte: ${key} ist weder ganze Cent noch Text`);
}

/** Kanonischer JSON-Text (sortierte Schlüssel, nur ganze Cent und Texte). */
export function canonicalJson(values: Readonly<CanonicalValues>): string {
  const keys = Object.keys(values).sort(byCodeUnit);
  const parts = keys.map((k) => {
    const v = values[k];
    assertScalar(k, v);
    return `${JSON.stringify(k)}:${JSON.stringify(v)}`;
  });
  return `{${parts.join(",")}}`;
}

export function sha256Hex(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

/** SHA-256 der kanonischen Werte. */
export function valuesSha256(values: Readonly<CanonicalValues>): string {
  return sha256Hex(canonicalJson(values));
}

const scalarSchema = z.union([z.number().int().refine((n) => Number.isSafeInteger(n)), z.string()]);
const valuesSchema = z.record(z.string().min(1), scalarSchema);

/** Liest gespeicherte kanonische Werte (z. B. `TaxReportSnapshot.valuesJson`); ungültig → Error. */
export function parseCanonicalValues(json: string): CanonicalValues {
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    throw new Error("Kanonische Werte: kein JSON");
  }
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) throw new Error("Kanonische Werte: kein Objekt");
  const parsed = valuesSchema.safeParse(raw);
  if (!parsed.success) throw new Error("Kanonische Werte: ungültiger Wert");
  return parsed.data;
}

export interface SourceEntry {
  id: string;
  contentSha256: string;
}

/** Quell-Hash: sortierte (Journal-Id, contentSha256) und sortierte Entscheidungs-Ids; Dubletten zählen einmal. */
export function sourceHash(entries: readonly SourceEntry[], decisions: readonly string[]): string {
  const byId = new Map<string, string>();
  for (const e of entries) {
    const known = byId.get(e.id);
    if (known !== undefined && known !== e.contentSha256) throw new Error("Quell-Hash: Buchung mit zwei Inhalts-Hashes");
    byId.set(e.id, e.contentSha256);
  }
  const sortedEntries = [...byId.entries()].sort((a, b) => byCodeUnit(a[0], b[0]));
  const sortedDecisions = [...new Set(decisions)].sort(byCodeUnit);
  return sha256Hex(JSON.stringify({ decisions: sortedDecisions, entries: sortedEntries }));
}

export interface ValueDifference {
  key: string;
  /** Wert im festgehaltenen Stand (null: Schlüssel fehlt). */
  snapshotCents: number | null;
  /** Wert der Neuberechnung (null: Schlüssel fehlt). */
  currentCents: number | null;
  /** Neuberechnung − festgehaltener Stand (fehlend = 0). */
  diffCents: number;
}

function centsOf(key: string, v: CanonicalScalar | undefined): number | null {
  if (v === undefined) return null;
  if (typeof v !== "number") throw new Error(`Abweichung: ${key} ist kein Betrag`);
  return v;
}

/**
 * Differenz je Schlüssel zwischen festgehaltenem Stand und Neuberechnung, nach Schlüssel sortiert. Fehlende Schlüssel
 * gelten als 0; gleiche Werte und ignorierte Schlüssel (z. B. Kennzeichen „Berichtigte Anmeldung“) entfallen.
 */
export function diffValues(snapshot: Readonly<CanonicalValues>, current: Readonly<CanonicalValues>, ignore: ReadonlySet<string> = new Set()): ValueDifference[] {
  const keys = [...new Set([...Object.keys(snapshot), ...Object.keys(current)])].filter((k) => !ignore.has(k)).sort(byCodeUnit);
  const out: ValueDifference[] = [];
  for (const key of keys) {
    const s = centsOf(key, snapshot[key]);
    const c = centsOf(key, current[key]);
    const diff = (c ?? 0) - (s ?? 0);
    if (diff === 0) continue;
    out.push({ key, snapshotCents: s, currentCents: c, diffCents: diff });
  }
  return out;
}
