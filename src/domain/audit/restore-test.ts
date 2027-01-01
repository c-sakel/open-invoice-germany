/**
 * Probe der Ruecksicherung (GoBD Rz. 103-106): Ergebnis aus der Statusdatei des Betriebsskripts (`RESTORE_STATUS_FILE`, Zeilen
 * `OK <ISO>` oder `FEHLER <ISO> <Grund>`, geschrieben von scripts/ops/restore-test.sh) oder vom Inhaber von Hand eingetragen.
 * Eintraege von Hand sind unveraenderlich und stehen im Aenderungsprotokoll; es gilt die juengste Probe aus beiden Quellen.
 */
import { promises as fs } from "node:fs";
import { dbInternal } from "@/lib/db";
import { berlinDateKey, berlinMidnight } from "@/lib/berlin-time";
import { withChangeLogRetry } from "@/lib/chain-retry";
import { appendChangeLog } from "@/domain/audit";
import { ValidationError } from "@/domain/errors";
import { restoreTestSchema } from "@/schemas/audit-controls";

export const RESTORE_TEST_ENTITY = "RESTORE_TEST";

export interface RestoreTestStatus {
  at: Date;
  ok: boolean;
  source: "SCRIPT" | "MANUAL";
}

/** Juengste auswertbare Zeile der Statusdatei. */
export async function readRestoreStatus(file: string | undefined = process.env.RESTORE_STATUS_FILE): Promise<{ at: Date; ok: boolean } | null> {
  if (!file) return null;
  try {
    const lines = (await fs.readFile(file, "utf8")).split("\n");
    for (let i = lines.length - 1; i >= 0; i--) {
      const m = /^(OK|FEHLER) (\d{4}-\d{2}-\d{2}T\S+)/.exec(lines[i] ?? "");
      if (m && !Number.isNaN(Date.parse(m[2]))) return { at: new Date(m[2]), ok: m[1] === "OK" };
    }
  } catch {
    /* Datei fehlt/unlesbar -> keine Angabe */
  }
  return null;
}

const dayStart = (iso: string): Date => berlinMidnight(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)), Number(iso.slice(8, 10)));

export async function latestRestoreTest(orgId: string): Promise<RestoreTestStatus | null> {
  const [script, manual] = await Promise.all([
    readRestoreStatus(),
    dbInternal.restoreTestEntry.findFirst({ where: { orgId }, orderBy: [{ testedOn: "desc" }, { createdAt: "desc" }], select: { testedOn: true, ok: true } }),
  ]);
  const byHand = manual ? { at: dayStart(manual.testedOn), ok: manual.ok, source: "MANUAL" as const } : null;
  if (script === null) return byHand;
  // Am selben Tag zaehlt das Skript: es nennt die Uhrzeit.
  return byHand !== null && manual !== null && manual.testedOn > berlinDateKey(script.at) ? byHand : { ...script, source: "SCRIPT" };
}

export async function recordRestoreTest(orgId: string, raw: unknown, actor: string, now: Date = new Date()): Promise<{ id: string }> {
  const input = restoreTestSchema.parse(raw);
  if (input.testedOn > berlinDateKey(now)) throw new ValidationError("Der Tag liegt in der Zukunft.");
  const note = input.note || null;
  return withChangeLogRetry(() =>
    dbInternal.$transaction(async (tx) => {
      const row = await tx.restoreTestEntry.create({ data: { orgId, testedOn: input.testedOn, ok: input.ok, note, actor, createdAt: now }, select: { id: true } });
      await appendChangeLog(tx, { orgId, entity: RESTORE_TEST_ENTITY, entityId: row.id, action: "CREATE", actor, at: now, diff: { testedOn: input.testedOn, ok: input.ok, note } });
      return row;
    }),
  );
}
