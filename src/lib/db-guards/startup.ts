/**
 * Manipulationsschutz der Datenbank beim Programmstart und im laufenden Betrieb.
 *
 * Der Start richtet fehlende Sperren ein und wartet darauf hoechstens kurz; ein Fehler haelt das Programm nie auf, er wird
 * gemeldet und spaeter erneut versucht. Die Hintergrundaufgabe `audit` ruft dieselbe Funktion bei jedem Lauf auf.
 *
 * Nachweis: War der Schutz in genau dieser Fassung schon vollstaendig und fehlt etwas, ohne dass seither ein Update der
 * Datenbank lief, hat jemand die Sperren von aussen entfernt. Das steht dann im Aenderungsprotokoll jeder Firma.
 */
import type { PrismaClient } from "@/generated/prisma/client";
import { createHash } from "node:crypto";
import { dbInternal } from "@/lib/db";
import { appendChangeLog } from "@/domain/audit";
import { onDbGuardsMissing } from "@/domain/notifications/hooks";
import { withChangeLogRetry } from "@/lib/chain-retry";
import { guardProvider, inspectDbGuards, installDbGuards } from "./install";
import type { GuardTrigger } from "./sql";

/** So lange wartet der Programmstart hoechstens auf das Einrichten. */
export const GUARD_STARTUP_WAIT_MS = 15_000;
const RETRY_DELAYS_MS = [60_000, 300_000] as const;
const MARKER_PREFIX = "db-guards:";
/** Im Aenderungsprotokoll genannte Namen; die Anzahl steht immer vollstaendig dabei. */
const MAX_NAMED = 50;

export interface EnsureGuardsResult {
  ok: boolean;
  /** Neu eingerichtete Sperren. */
  installed: number;
  /** Tabellen, deren Sperren sich nicht einrichten liessen. */
  failed: { table: string; error: string }[];
  /** true, wenn Sperren ohne Update der Datenbank verschwunden waren. */
  removedOutside: boolean;
}

const markerKey = (expected: readonly GuardTrigger[]): string =>
  MARKER_PREFIX + createHash("sha256").update(expected.map((t) => `${t.name}=${t.hash}`).sort().join("\n")).digest("hex").slice(0, 16);

/** Zeitpunkt des juengsten Datenbank-Updates; `null`, wenn die Datenbank keine Migrationsliste fuehrt (`db:push`). */
async function lastMigrationAt(db: PrismaClient): Promise<Date | null> {
  try {
    const rows = await db.$queryRawUnsafe<{ at: unknown }[]>(`SELECT MAX("finished_at") AS at FROM "_prisma_migrations"`);
    const at = rows[0]?.at;
    if (at === null || at === undefined) return null;
    const date = at instanceof Date ? at : new Date(typeof at === "bigint" ? Number(at) : (at as string | number));
    return Number.isNaN(date.getTime()) ? null : date;
  } catch {
    return null;
  }
}

async function recordRemoval(db: PrismaClient, missing: readonly string[], completeAt: Date, now: Date): Promise<void> {
  const orgs = await db.organization.findMany({ select: { id: true } });
  for (const org of orgs) {
    await withChangeLogRetry(() =>
      db.$transaction((tx) =>
        appendChangeLog(tx, {
          orgId: org.id,
          entity: "SYSTEM",
          entityId: "db-guards",
          action: "GUARDS_RESTORED",
          actor: "system",
          at: now,
          diff: { count: missing.length, missing: missing.slice(0, MAX_NAMED), lastComplete: completeAt.toISOString() },
        }),
      ),
    );
  }
}

/** Prueft und ergaenzt die Sperren. Wirft nie. */
export async function ensureDbGuards(now: Date = new Date(), db: PrismaClient = dbInternal as unknown as PrismaClient): Promise<EnsureGuardsResult> {
  const result: EnsureGuardsResult = { ok: false, installed: 0, failed: [], removedOutside: false };
  try {
    const provider = guardProvider();
    const before = await inspectDbGuards(db, provider);
    const key = markerKey(before.expected);
    const [marker, migratedAt] = [await db.systemMarker.findUnique({ where: { key } }), await lastMigrationAt(db)];
    const updatedSince = marker !== null && migratedAt !== null && migratedAt > marker.at;

    if (before.missing.length > 0 || before.obsolete.length > 0) {
      const done = await installDbGuards(db, provider);
      result.installed = done.installed.length;
      result.failed = done.failed;
      if (marker && migratedAt && !updatedSince && done.installed.length > 0) {
        result.removedOutside = true;
        await recordRemoval(db, done.installed, marker.at, now);
      }
    }
    result.ok = result.failed.length === 0;
    if (result.ok && (!marker || updatedSince || result.installed > 0)) {
      await db.systemMarker.upsert({ where: { key }, create: { key, at: now }, update: { at: now } });
    }
  } catch (e) {
    result.ok = false;
    result.failed.push({ table: "(Datenbank)", error: e instanceof Error ? (e.message.split("\n").filter(Boolean).at(-1) ?? e.name) : "unbekannt" });
  }
  if (!result.ok) await reportFailure(result, now, db);
  return result;
}

async function reportFailure(result: EnsureGuardsResult, now: Date, db: PrismaClient): Promise<void> {
  console.error("Manipulationsschutz der Datenbank unvollständig:", result.failed.map((f) => `${f.table}: ${f.error}`).join("; "));
  try {
    const orgs = await db.organization.findMany({ select: { id: true } });
    for (const org of orgs) await onDbGuardsMissing(org.id, { at: now });
  } catch {
    // Datenbank nicht erreichbar: Der Eintrag im Serverprotokoll bleibt, der naechste Lauf meldet erneut.
  }
}

/** Fuer `instrumentation.ts`: kehrt nach spaetestens `waitMs` zurueck, arbeitet im Hintergrund weiter und versucht es nach einem Fehler erneut. */
export async function startDbGuards(waitMs: number = GUARD_STARTUP_WAIT_MS, ensure: () => Promise<EnsureGuardsResult> = ensureDbGuards): Promise<void> {
  const attempt = async (n: number): Promise<void> => {
    const r = await ensure();
    if (r.ok) {
      if (r.installed > 0) console.log(`Manipulationsschutz der Datenbank: ${r.installed} Sperren eingerichtet.`);
      return;
    }
    const delay = RETRY_DELAYS_MS[n];
    if (delay !== undefined) setTimeout(() => void attempt(n + 1), delay).unref();
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    attempt(0),
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, waitMs);
    }),
  ]);
  clearTimeout(timer);
}
