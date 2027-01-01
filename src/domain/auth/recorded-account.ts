/**
 * Aenderungen am eigenen Zugang (Passwort, Zwei-Faktor-Anmeldung) mit Eintrag im Aenderungsprotokoll der Firma. Im Eintrag steht
 * nur, dass es eine Aenderung gab: nie das Passwort, ein Code oder deren Pruefwerte. Solange noch keine Firma eingerichtet ist,
 * gibt es auch kein Protokoll; dann laeuft nur die Aenderung.
 */
import type { Prisma } from "@/generated/prisma/client";
import { dbInternal } from "@/lib/db";
import { recordedChange } from "@/domain/audit/record";
import { instanceOrgId } from "./instance";

export async function recordedAccountChange<T>(userId: string, action: string, at: Date, fn: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
  const user = await dbInternal.user.findUnique({ where: { id: userId }, select: { orgId: true } });
  const orgId = user?.orgId ?? (await instanceOrgId());
  if (orgId === null) return dbInternal.$transaction(fn);
  return recordedChange({ orgId, actor: userId, at, action }, { table: "USER", where: { id: userId } }, fn);
}
