/**
 * Eigene Rechte je Bereich (Rolle "Eigene Auswahl"). Gespeichert wird je Unternehmen und E-Mail-Adresse, damit die Auswahl schon
 * bei der Einladung feststeht und nach dem Annehmen von selbst gilt. Gelesen wird sie nur, wenn die Rolle `INDIVIDUELL` ist:
 * eine uebrig gebliebene Zeile gibt niemandem Rechte, eine fehlende Zeile heisst "kein Zugriff".
 *
 * Reihenfolge beim Speichern: erst die Rechte, dann die Rolle (updateMember); bei einer Einladung kennt
 * den Link noch niemand, bis beides gespeichert ist (inviteMember). So gilt nie kurz mehr, als
 * der Inhaber ausgewaehlt hat.
 */
import { dbInternal } from "@/lib/db";
import { NO_RIGHTS, parseRights, type AreaRights } from "@/lib/auth/areas";
import { ROLE_RIGHTS, type Role } from "@/lib/auth/roles";
import { withChangeLogRetry } from "@/lib/chain-retry";
import { appendChangeLog } from "@/domain/audit";
import { inviteUser, revokeInvitation, type CreatedInvitation } from "@/domain/auth/invitations";
import { accessUntilOf, assertOwner, lockUsers, resolveAccessEnd, updateUser } from "@/domain/auth/users";
import { InvalidOperationError, NotFoundError } from "@/domain/errors";
import { inviteUserSchema, memberRightsSchema, type InviteMemberInput, type UpdateMemberInput } from "@/schemas/user";

/** Rechte eines Kontos mit der Rolle "Eigene Auswahl"; ohne Zeile keine. */
export async function loadStoredRights(userId: string): Promise<AreaRights> {
  const user = await dbInternal.user.findUnique({ where: { id: userId }, select: { email: true, orgId: true } });
  if (!user) return NO_RIGHTS;
  // Ein Konto ohne Zuordnung stammt aus der Einrichtung und gehoert zum eingerichteten Unternehmen.
  const orgId = user.orgId ?? (await dbInternal.organization.findFirst({ orderBy: { createdAt: "asc" }, select: { id: true } }))?.id;
  if (!orgId) return NO_RIGHTS;
  const row = await dbInternal.userAccess.findUnique({ where: { orgId_email: { orgId, email: user.email } }, select: { rightsJson: true } });
  return row ? parseRights(row.rightsJson) : NO_RIGHTS;
}

/** Rechte zu einer Adresse schreiben und protokollieren. Nur ein aktiver Inhaber darf das; geprueft in derselben Transaktion. */
async function writeRights(orgId: string, email: string, target: { entity: "USER" | "USER_INVITATION"; entityId: string }, rights: AreaRights, actor: string, now: Date): Promise<void> {
  const rightsJson = JSON.stringify(rights);
  await withChangeLogRetry(() =>
    dbInternal.$transaction(async (tx) => {
      await lockUsers(tx, orgId);
      await assertOwner(tx, orgId, actor, now);
      const key = { orgId_email: { orgId, email } };
      const old = await tx.userAccess.findUnique({ where: key, select: { rightsJson: true } });
      if (old?.rightsJson === rightsJson) return;
      await tx.userAccess.upsert({ where: key, create: { orgId, email, rightsJson, updatedBy: actor }, update: { rightsJson, updatedBy: actor }, select: { id: true } });
      await appendChangeLog(tx, { orgId, ...target, action: "UPDATE_RIGHTS", actor, at: now, diff: { email, rights: { from: old ? parseRights(old.rightsJson) : null, to: rights } } });
    }),
  );
}

/** Rolle, Rechte, Ablauf und 2FA-Pflicht eines Kontos speichern. */
export async function updateMember(orgId: string, userId: string, raw: UpdateMemberInput, actor: string, now: Date = new Date()): Promise<void> {
  const { rights, ...input } = memberRightsSchema.parse(raw);
  if (input.role === "INDIVIDUELL") {
    const user = await dbInternal.user.findFirst({ where: { id: userId, OR: [{ orgId }, { orgId: null }] }, select: { email: true, accessExpiresAt: true } });
    if (!user) throw new NotFoundError("Benutzer nicht gefunden.");
    if (userId === actor) throw new InvalidOperationError("Die eigenen Rechte kann nur ein anderer Inhaber ändern.");
    resolveAccessEnd(input.role, input.accessUntil === accessUntilOf(user.accessExpiresAt) ? null : input.accessUntil, now);
    await writeRights(orgId, user.email, { entity: "USER", entityId: userId }, rights!, actor, now);
  }
  await updateUser(orgId, userId, input, actor, now);
}

/** Einladen mit Rechten. Scheitert das Speichern der Rechte, wird die Einladung zurueckgezogen: sie haette sonst keine. */
export async function inviteMember(orgId: string, raw: InviteMemberInput, actor: string, now: Date = new Date()): Promise<CreatedInvitation> {
  const { rights, ...member } = memberRightsSchema.parse(raw);
  const { email } = inviteUserSchema.pick({ email: true }).parse(raw);
  const invitation = await inviteUser(orgId, { email, ...member }, actor, now);
  if (member.role !== "INDIVIDUELL") return invitation;
  try {
    await writeRights(orgId, email, { entity: "USER_INVITATION", entityId: invitation.id }, rights!, actor, now);
  } catch (e) {
    await revokeInvitation(orgId, invitation.id, actor, now);
    throw e;
  }
  return invitation;
}

/** Rechte je Adresse fuer die Benutzerliste; bei festen Rollen die Vorlage. */
export async function rightsByEmail(orgId: string, members: readonly { email: string; role: Role | null }[]): Promise<Map<string, AreaRights>> {
  const rows = await dbInternal.userAccess.findMany({ where: { orgId, email: { in: members.filter((m) => m.role === "INDIVIDUELL").map((m) => m.email) } }, select: { email: true, rightsJson: true } });
  const stored = new Map(rows.map((r) => [r.email, parseRights(r.rightsJson)]));
  return new Map(members.map((m) => [m.email, m.role === null ? NO_RIGHTS : m.role === "INDIVIDUELL" ? (stored.get(m.email) ?? NO_RIGHTS) : ROLE_RIGHTS[m.role]]));
}
