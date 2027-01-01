/**
 * Liest das Änderungsprotokoll (ChangeLog) gefiltert und in Alltagsdeutsch: für die Seite, die Tabelle zum Herunterladen, die
 * Schnittstelle und den KI-Assistenten. Nur lesend und ohne Annahme, wer fragt: Rechte prüft der Aufrufer.
 */
import type { Prisma } from "@/generated/prisma/client";
import { col, csvTable } from "@/domain/export/csv-writer";
import { redactDiff } from "@/domain/audit/redact";
import { dbInternal } from "@/lib/db";
import { changeLogFilterSchema, type ChangeLogFilter } from "@/schemas/changelog";
import { actionLabel, describeChange, nameFromId, type ChangeFact, type ChangeLine } from "./describe";
import { dateTimeTextDe, REFERENCE_FIELDS } from "./fields";
import { actionsOf, CHANGE_ACTIONS, CHANGE_AREAS, CHANGE_TARGETS, entitiesOf, STATUS_PREFIX } from "./labels";
import { actorNames, findChangeTargets, refKey, targetNames, type ChangeRef } from "./names";

export interface ChangeLogView {
  id: number;
  at: Date;
  /** Roh, wie gespeichert. */
  actor: string;
  who: string;
  entity: string;
  entityId: string;
  action: string;
  /** Bereich und Art des Ziels, z. B. „Rechnung“. */
  area: string;
  what: string;
  /** Nummer oder Name; bei Gelöschtem der Name aus dem Eintrag. */
  target: string | null;
  href: string | null;
  did: string;
  changes: ChangeLine[];
  facts: ChangeFact[];
  /** Gespeicherter Inhalt und Kettenglieder, für die technische Ansicht. */
  diff: unknown;
  prevHash: string;
  hash: string;
}

export interface ChangeLogPage {
  rows: ChangeLogView[];
  total: number;
  limit: number;
  offset: number;
}

const SELECT = { id: true, at: true, actor: true, entity: true, entityId: true, action: true, diffJson: true, prevHash: true, hash: true } as const;
type Row = Prisma.ChangeLogGetPayload<{ select: typeof SELECT }>;

/** Alle bekannten Aktionen außer denen aus „Alles andere“: was künftig dazukommt, fällt so von selbst dorthin. */
const GROUPED = Object.keys(CHANGE_ACTIONS).filter((a) => CHANGE_ACTIONS[a]!.kind !== "sonst");

function kindWhere(kind: ChangeLogFilter["kind"]): Prisma.ChangeLogWhereInput {
  if (!kind) return {};
  const status = { action: { startsWith: STATUS_PREFIX } };
  if (kind === "sonst") return { action: { notIn: GROUPED }, NOT: status };
  return kind === "geaendert" ? { OR: [{ action: { in: actionsOf(kind) } }, status] } : { action: { in: actionsOf(kind) } };
}

export async function changeLogWhere(orgId: string, f: ChangeLogFilter): Promise<Prisma.ChangeLogWhereInput> {
  const and: Prisma.ChangeLogWhereInput[] = [kindWhere(f.kind)];
  // Gelöschtes hat keinen Datensatz mehr; sein Name steht nur noch im Eintrag.
  if (f.q) and.push({ OR: [{ entityId: { in: await findChangeTargets(orgId, f.q) } }, { action: { in: ["DELETE", "DELETE_PRE_FINALIZE", "PURGE"] }, diffJson: { contains: JSON.stringify(f.q).slice(1, -1) } }] });
  const entities = f.entity ? [f.entity] : f.area ? entitiesOf(f.area) : null;
  return {
    orgId,
    ...(entities ? { entity: { in: entities } } : {}),
    ...(f.entityId ? { entityId: f.entityId } : {}),
    ...(f.actor ? { actor: f.actor } : {}),
    ...(f.from || f.to ? { at: { ...(f.from ? { gte: f.from } : {}), ...(f.to ? { lte: f.to } : {}) } } : {}),
    AND: and.filter((w) => Object.keys(w).length > 0),
  };
}

function parsed(json: string): unknown {
  try {
    return JSON.parse(json);
  } catch {
    return null;
  }
}

/** Kennungen anderer Einträge irgendwo im Inhalt, damit statt der Kennung ein Name erscheint. */
function referencesIn(v: unknown, field: string | null, out: ChangeRef[]): void {
  if (typeof v === "string") {
    const entity = field === null ? undefined : REFERENCE_FIELDS[field];
    if (entity && v !== "") out.push({ entity, id: v });
  } else if (Array.isArray(v)) for (const x of v) referencesIn(x, field, out);
  else if (typeof v === "object" && v !== null) for (const [k, x] of Object.entries(v)) referencesIn(x, k === "from" || k === "to" ? field : k, out);
}

const FIELD_OF_ACTION: Readonly<Record<string, string>> = { COST_CENTER: "costCenterId", PROJECT: "projectId" };

/** `internal: false` = ohne interne Notizen (Prüfzugang). */
export interface ChangeLogReader {
  internal: boolean;
}
const EVERYTHING: ChangeLogReader = { internal: true };

async function toViews(orgId: string, rows: readonly Row[], reader: ChangeLogReader): Promise<ChangeLogView[]> {
  const diffs = rows.map((r) => parsed(reader.internal ? r.diffJson : redactDiff(r.diffJson).json));
  const refs: ChangeRef[] = rows.map((r) => ({ entity: r.entity, id: r.entityId }));
  for (const [i, d] of diffs.entries()) referencesIn(d, FIELD_OF_ACTION[rows[i]!.action] ?? null, refs);
  const [names, actors] = await Promise.all([targetNames(orgId, refs), actorNames(orgId, rows.map((r) => r.actor))]);
  const nameOf = (entity: string, id: string) => names.get(refKey(entity, id));
  return rows.map((r, i) => {
    const target = CHANGE_TARGETS[r.entity];
    const text = describeChange(r.entity, r.action, diffs[i], { nameOf });
    const current = nameOf(r.entity, r.entityId);
    return {
      id: r.id,
      at: r.at,
      actor: r.actor,
      who: actors.get(r.actor) ?? r.actor,
      entity: r.entity,
      entityId: r.entityId,
      action: r.action,
      area: target ? CHANGE_AREAS[target.area] : "Weitere",
      what: target?.label ?? "Daten",
      target: current ?? nameFromId(r.entityId) ?? text.name,
      // Nur was es noch gibt, bekommt einen Link.
      href: target?.path ? (current ? target.path + r.entityId : null) : r.action === "DELETE" ? null : (target?.page ?? null),
      did: actionLabel(r.action, r.entity),
      changes: text.changes,
      facts: text.facts,
      diff: diffs[i],
      prevHash: r.prevHash,
      hash: r.hash,
    };
  });
}

/** Neueste zuerst; die laufende Nummer ist zugleich die Reihenfolge der Kette. */
export async function listChangeLog(orgId: string, rawFilter: unknown, reader: ChangeLogReader = EVERYTHING): Promise<ChangeLogPage> {
  const f = changeLogFilterSchema.parse(rawFilter);
  const where = await changeLogWhere(orgId, f);
  const [rows, total] = await Promise.all([dbInternal.changeLog.findMany({ where, orderBy: { id: "desc" }, take: f.limit, skip: f.offset, select: SELECT }), dbInternal.changeLog.count({ where })]);
  return { rows: await toViews(orgId, rows, reader), total, limit: f.limit, offset: f.offset };
}

/** Alle, die im Protokoll vorkommen, für den Filter „Wer“. */
export async function changeLogActors(orgId: string): Promise<{ actor: string; who: string }[]> {
  const rows = await dbInternal.changeLog.groupBy({ by: ["actor"], where: { orgId } });
  const names = await actorNames(orgId, rows.map((r) => r.actor));
  return rows.map((r) => ({ actor: r.actor, who: names.get(r.actor) ?? r.actor })).sort((a, b) => a.who.localeCompare(b.who, "de"));
}

/** Mehr Zeilen passen nicht sinnvoll in eine Tabelle; die Seite bittet dann um einen kürzeren Zeitraum. */
export const CHANGE_LOG_CSV_MAX = 50_000;
const CSV_BATCH = 2_000;

export class ChangeLogCsvTooLargeError extends Error {
  constructor() {
    super(`Die Auswahl hat mehr als ${CHANGE_LOG_CSV_MAX.toLocaleString("de-DE")} Einträge. Bitte wähle einen kürzeren Zeitraum.`);
    this.name = "ChangeLogCsvTooLargeError";
  }
}

const changeText = (c: ChangeLine, side: "from" | "to"): string => `${c.label}: ${c.hidden ? "nicht festgehalten" : c[side].replaceAll("\n", "; ")}`;

/** Dieselbe Auswahl als Tabelle. Nie stillschweigend gekürzt: eine zu große Auswahl wird abgelehnt. */
export async function changeLogCsv(orgId: string, rawFilter: unknown, reader: ChangeLogReader = EVERYTHING): Promise<string> {
  const f = changeLogFilterSchema.parse(rawFilter);
  const where = await changeLogWhere(orgId, f);
  if ((await dbInternal.changeLog.count({ where })) > CHANGE_LOG_CSV_MAX) throw new ChangeLogCsvTooLargeError();
  const views: ChangeLogView[] = [];
  for (let before: number | null = null; ; ) {
    const rows: Row[] = await dbInternal.changeLog.findMany({ where: before === null ? where : { AND: [where, { id: { lt: before } }] }, orderBy: { id: "desc" }, take: CSV_BATCH, select: SELECT });
    views.push(...(await toViews(orgId, rows, reader)));
    if (rows.length < CSV_BATCH) break;
    before = rows.at(-1)!.id;
  }
  return csvTable<ChangeLogView>(
    [
      col("Nummer", "int", (r) => r.id),
      col("Zeit", "text", (r) => dateTimeTextDe(r.at)),
      col("Wer", "text", (r) => r.who),
      col("Bereich", "text", (r) => r.area),
      col("Was", "text", (r) => r.what),
      col("Nummer oder Name", "text", (r) => r.target),
      col("Aktion", "text", (r) => r.did),
      col("Vorher", "text", (r) => r.changes.map((c) => changeText(c, "from")).join(" | ") || null),
      col("Nachher", "text", (r) => r.changes.map((c) => (c.hidden ? `${c.label}: geändert` : changeText(c, "to"))).join(" | ") || null),
      col("Weitere Angaben", "text", (r) => r.facts.map((x) => `${x.label}: ${x.value.replaceAll("\n", "; ")}`).join(" | ") || null),
      col("Kennung", "text", (r) => `${r.entity} ${r.entityId}`),
      col("Prüfwert", "text", (r) => r.hash),
    ],
    views,
  );
}
