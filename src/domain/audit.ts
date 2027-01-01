/**
 * Schreibt einen Eintrag ins append-only Änderungsprotokoll und verkettet ihn
 * per Hash mit dem vorherigen Eintrag derselben Organisation (GoBD).
 */
import type { Prisma } from "@/generated/prisma/client";
import { canonicalize, computeEntryHash, type ChangeLogPayload } from "@/domain/changelog";

export interface ChangeLogInput {
  orgId: string;
  entity: string;
  entityId: string;
  action: string;
  actor: string;
  at: Date;
  diff: unknown;
}

export async function appendChangeLog(tx: Prisma.TransactionClient, input: ChangeLogInput) {
  const prev = await tx.changeLog.findFirst({
    where: { orgId: input.orgId },
    orderBy: { id: "desc" }, // streng monotone Einfüge-Reihenfolge
    select: { hash: true },
  });

  const payload: ChangeLogPayload = {
    entity: input.entity,
    entityId: input.entityId,
    action: input.action,
    actor: input.actor,
    at: input.at.toISOString(),
    diff: input.diff,
  };
  const prevHash = prev?.hash ?? "";
  const hash = computeEntryHash(prevHash, payload);

  return tx.changeLog.create({
    data: {
      orgId: input.orgId,
      entity: input.entity,
      entityId: input.entityId,
      action: input.action,
      actor: input.actor,
      at: input.at,
      diffJson: canonicalize(input.diff),
      prevHash,
      hash,
    },
  });
}

/** Zeilen je Anweisung: bleibt unter der Parametergrenze beider Datenbanken. */
const BATCH = 500;

/** Viele Einträge auf einmal (Import, Nummernvergabe): dieselbe Kette wie einzeln, aber mit wenigen Anweisungen. */
export async function appendChangeLogs(tx: Prisma.TransactionClient, inputs: readonly ChangeLogInput[]): Promise<void> {
  if (inputs.length === 0) return;
  const orgId = inputs[0]!.orgId;
  if (inputs.some((i) => i.orgId !== orgId)) throw new Error("appendChangeLogs: nur Einträge einer Firma.");
  const prev = await tx.changeLog.findFirst({ where: { orgId }, orderBy: { id: "desc" }, select: { hash: true } });
  let prevHash = prev?.hash ?? "";
  const rows = inputs.map((i) => {
    const hash = computeEntryHash(prevHash, { entity: i.entity, entityId: i.entityId, action: i.action, actor: i.actor, at: i.at.toISOString(), diff: i.diff });
    const row = { orgId, entity: i.entity, entityId: i.entityId, action: i.action, actor: i.actor, at: i.at, diffJson: canonicalize(i.diff), prevHash, hash };
    prevHash = hash;
    return row;
  });
  for (let i = 0; i < rows.length; i += BATCH) await tx.changeLog.createMany({ data: rows.slice(i, i + BATCH) });
}
