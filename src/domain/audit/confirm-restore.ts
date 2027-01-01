/**
 * Ruecksicherung bestaetigen: Die Datenbank passt nicht zum juengsten Pruefstand im Belegarchiv, weil der Inhaber eine Sicherung
 * zurueckgespielt hat. Die Begruendung steht danach im Aenderungsprotokoll und als eigene Datei im Belegarchiv; die aelteren
 * Pruefstaende bleiben liegen, zaehlen fuer den Vergleich aber nicht mehr.
 */
import { dbInternal } from "@/lib/db";
import { appendChangeLog } from "@/domain/audit";
import { withChangeLogRetry } from "@/lib/chain-retry";
import { listAnchors, writeAnchor } from "./anchor";
import { isConfirmableReason } from "./chain-text";
import { verifyOrgChain, type ChainVerificationResult } from "./verify-chain";

export class RestoreConfirmationError extends Error {
  constructor(
    public readonly code: "NOTHING_TO_CONFIRM" | "NOT_CONFIRMABLE" | "ARCHIVE_FAILED",
    message: string,
  ) {
    super(message);
    this.name = "RestoreConfirmationError";
  }
}

export async function confirmRestoredDatabase(input: { orgId: string; actor: string; reason: string; now?: Date }): Promise<ChainVerificationResult> {
  const { orgId, actor, reason } = input;
  // Frisch pruefen: bestaetigt wird nur der Befund, der jetzt gilt, und nie ein gebrochenes Protokoll.
  const found = await verifyOrgChain(orgId, "UI");
  if (found.valid) throw new RestoreConfirmationError("NOTHING_TO_CONFIRM", "Es gibt nichts zu bestätigen: Die Datenbank passt zum letzten Prüfstand.");
  if (!isConfirmableReason(found.reason) || !found.anchor) {
    throw new RestoreConfirmationError("NOT_CONFIRMABLE", "Das lässt sich nicht bestätigen: Das Protokoll selbst wurde verändert. Hole den letzten guten Stand aus der Sicherung.");
  }
  const { anchor } = found;
  const now = input.now ?? new Date();
  const entry = await withChangeLogRetry(() =>
    dbInternal.$transaction(async (tx) => {
      const row = await appendChangeLog(tx, {
        orgId,
        entity: "SYSTEM",
        entityId: "audit-chain",
        action: "RESTORE_CONFIRMED",
        actor,
        at: now,
        diff: { reason, finding: found.reason, anchorAt: anchor.at.toISOString(), anchorEntries: anchor.entries, anchorHash: anchor.lastHash, databaseEntries: found.entries, databaseHash: found.lastHash },
      });
      return { id: row.id, hash: row.hash };
    }),
  );
  const entries = await dbInternal.changeLog.count({ where: { orgId, id: { lte: entry.id } } });
  try {
    // Die Bestaetigung liegt immer hinter allen bisherigen Pruefstaenden, auch wenn eine Serveruhr einmal vorging.
    const latest = (await listAnchors(orgId)).at(-1)?.at.getTime() ?? 0;
    await writeAnchor({ orgId, entries, lastHash: entry.hash, at: new Date(Math.max(now.getTime(), latest + 1)), confirmation: { reason, confirmedBy: actor, expectedEntries: anchor.entries, expectedHash: anchor.lastHash } });
  } catch (e) {
    console.error("Ruecksicherung bestaetigen: Datei nicht im Belegarchiv abgelegt", e instanceof Error ? e.message : "unbekannt");
    throw new RestoreConfirmationError("ARCHIVE_FAILED", "Die Bestätigung konnte nicht im Belegarchiv abgelegt werden. Prüfe, ob der Ordner des Archivs erreichbar ist, und versuche es noch einmal.");
  }
  return verifyOrgChain(orgId, "UI");
}
