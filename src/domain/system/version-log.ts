/**
 * Programmversionen im Änderungsprotokoll jeder Firma (GoBD Rz. 153 f.: nachvollziehbar, wann welcher Stand gearbeitet hat).
 * Beim Start und bei jedem Lauf des Schedulers wird mit dem letzten Eintrag verglichen; geschrieben wird nur bei einem anderen
 * Stand. Laufen zwei Instanzen gleichzeitig an, entscheidet die Sperre auf der Firma bzw. die Kette: es bleibt ein Eintrag.
 */
import { z } from "zod";
import pkg from "@/../package.json";
import { dbInternal } from "@/lib/db";
import { describeError } from "@/lib/safe-error";
import { appendChangeLog } from "@/domain/audit";
import { recordedTx } from "@/domain/audit/record";
import { appCommit } from "./update-check";

export const SYSTEM_VERSION_ENTITY = "SYSTEM_VERSION";
const ENTITY_ID = "programm";

export interface ProgramState {
  version: string;
  /** Nur bei Abbildern vom Hauptzweig gesetzt. */
  commit: string | null;
  /** Angewendete Datenbankänderungen, älteste zuerst; leer, wenn die Datenbank keine Liste führt. */
  migrations: readonly string[];
}

const diffSchema = z.object({
  version: z.object({ from: z.string().nullable(), to: z.string() }),
  commit: z.string().nullable(),
  schema: z.string().nullable(),
  migrations: z.array(z.string()),
});

async function appliedMigrations(): Promise<string[]> {
  try {
    const rows = await dbInternal.$queryRaw<{ name: string }[]>`SELECT "migration_name" AS "name" FROM "_prisma_migrations" WHERE "finished_at" IS NOT NULL AND "rolled_back_at" IS NULL ORDER BY "migration_name"`;
    return rows.map((r) => r.name);
  } catch {
    return [];
  }
}

const currentState = async (): Promise<ProgramState> => ({ version: pkg.version, commit: appCommit(), migrations: await appliedMigrations() });

function parseDiff(json: string): z.infer<typeof diffSchema> | null {
  try {
    return diffSchema.parse(JSON.parse(json));
  } catch {
    return null;
  }
}

async function recordFor(orgId: string, state: ProgramState, at: Date): Promise<boolean> {
  const schema = state.migrations.at(-1) ?? null;
  const last = async (db: Pick<typeof dbInternal, "changeLog">) => {
    const row = await db.changeLog.findFirst({ where: { orgId, entity: SYSTEM_VERSION_ENTITY }, orderBy: { id: "desc" }, select: { diffJson: true } });
    return row === null ? null : parseDiff(row.diffJson);
  };
  const same = (p: z.infer<typeof diffSchema> | null): boolean => p !== null && p.version.to === state.version && p.commit === state.commit && p.schema === schema;
  // Der Normalfall ohne Sperre: nichts Neues.
  if (same(await last(dbInternal))) return false;
  return recordedTx(orgId, async (tx) => {
    const prev = await last(tx);
    if (same(prev)) return false;
    const known = prev?.schema ?? null;
    await appendChangeLog(tx, {
      orgId,
      entity: SYSTEM_VERSION_ENTITY,
      entityId: ENTITY_ID,
      action: prev === null ? "CREATE" : "UPDATE",
      actor: "system",
      at,
      diff: {
        version: { from: prev?.version.to ?? null, to: state.version },
        commit: state.commit,
        schema,
        // Beim ersten Eintrag reicht der Stand; die ganze Liste steht im Programm selbst.
        migrations: known === null ? [] : state.migrations.filter((m) => m > known),
      },
    });
    return true;
  });
}

/** Schreibt je Firma einen Eintrag, wenn jetzt eine andere Version oder Datenbank läuft als zuletzt. Wirft nie. */
export async function recordProgramVersion(opts: { state?: ProgramState; now?: Date; orgIds?: readonly string[] } = {}): Promise<number> {
  let written = 0;
  try {
    const state = opts.state ?? (await currentState());
    const orgIds = opts.orgIds ?? (await dbInternal.organization.findMany({ select: { id: true } })).map((o) => o.id);
    for (const orgId of orgIds) if (await recordFor(orgId, state, opts.now ?? new Date())) written += 1;
  } catch (e) {
    console.error("Programmversion nicht protokolliert:", describeError(e));
  }
  return written;
}

/** Welche Programmversion ab wann lief, älteste zuerst; für die Verfahrensdokumentation. */
export async function listProgramVersions(orgId: string): Promise<{ version: string; since: Date }[]> {
  const rows = await dbInternal.changeLog.findMany({ where: { orgId, entity: SYSTEM_VERSION_ENTITY }, orderBy: { id: "asc" }, select: { at: true, diffJson: true } });
  const out: { version: string; since: Date }[] = [];
  for (const r of rows) {
    const version = parseDiff(r.diffJson)?.version.to;
    // Nur neuer Datenbankstand bei gleicher Version: keine eigene Zeile.
    if (version !== undefined && out.at(-1)?.version !== version) out.push({ version, since: r.at });
  }
  return out;
}
