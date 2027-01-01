/**
 * Benutzerverwaltung: Rolle, Sperre, Ablaufdatum, 2FA-Pflicht und Entfernen. Nur der Inhaber darf das; die Rolle des
 * Ausfuehrenden wird INNERHALB der Transaktion noch einmal geprueft.
 *
 * Es bleibt immer mindestens ein aktiver Inhaber: jede Aenderung holt zuerst eine Sperre (`lockUsers`), damit zwei
 * gleichzeitige Anfragen sich nicht gegenseitig den letzten Inhaber wegnehmen. Rollenwechsel, Sperre und kuerzerer Zugang
 * zaehlen `sessionVersion` hoch und beenden damit alle Sitzungen des Kontos.
 */
import type { Prisma } from "@/generated/prisma/client";
import { dbInternal, isPostgresUrl } from "@/lib/db";
import { accessEnded } from "@/lib/auth/access-ended";
import { parseRole, type Role } from "@/lib/auth/roles";
import { berlinDateKey, berlinMidnight } from "@/lib/berlin-time";
import { withChangeLogRetry } from "@/lib/chain-retry";
import { appendChangeLog } from "@/domain/audit";
import { voidResetTokens } from "@/domain/auth/attempts";
import { instanceOrgId } from "@/domain/auth/instance";
import { endAllSessions } from "@/domain/auth/sessions";
import { InvalidOperationError, NotFoundError } from "@/domain/errors";
import { updateUserSchema, type UpdateUserInput } from "@/schemas/user";

type Tx = Prisma.TransactionClient;
const DAY_MS = 86_400_000;

export const LAST_OWNER_MESSAGE = "Es muss immer mindestens einen aktiven Inhaber geben. Mach zuerst eine andere Person zum Inhaber.";
const SELF_MESSAGE = "Das eigene Konto kannst du hier nicht einschränken, sperren oder entfernen. Das kann nur ein anderer Inhaber.";

/** Konten des Unternehmens. Ein Konto ohne Zuordnung stammt aus der Einrichtung und gehoert zum eingerichteten Unternehmen. */
async function memberWhere(tx: Tx, orgId: string): Promise<Prisma.UserWhereInput> {
  const instance = await tx.organization.findFirst({ orderBy: { createdAt: "asc" }, select: { id: true } });
  return instance?.id === orgId ? { OR: [{ orgId }, { orgId: null }] } : { orgId };
}

/** Erste Anweisung jeder Aenderung: serialisiert die Benutzerverwaltung eines Unternehmens. */
export async function lockUsers(tx: Tx, orgId: string): Promise<void> {
  if (isPostgresUrl(process.env.DATABASE_URL)) await tx.$queryRaw`SELECT 1 FROM "Organization" WHERE "id" = ${orgId} FOR NO KEY UPDATE`;
  // SQLite kennt keine Zeilensperre: ein Schreibzugriff zu Beginn reiht die Transaktionen ein.
  else await tx.userInvitation.updateMany({ where: { orgId, id: "" }, data: { revokedAt: null } });
}

async function countActiveOwners(tx: Tx, member: Prisma.UserWhereInput, now: Date): Promise<number> {
  return tx.user.count({ where: { AND: [member, { role: "INHABER", blockedAt: null }, { OR: [{ accessExpiresAt: null }, { accessExpiresAt: { gt: now } }] }] } });
}

/** Bricht ab, wenn der Ausfuehrende (inzwischen) kein aktiver Inhaber dieses Unternehmens mehr ist. */
export async function assertOwner(tx: Tx, orgId: string, actor: string, now: Date): Promise<void> {
  const row = await tx.user.findFirst({ where: { AND: [{ id: actor }, await memberWhere(tx, orgId)] }, select: { role: true, blockedAt: true, accessExpiresAt: true } });
  if (!row || row.role !== "INHABER" || accessEnded(row, now)) throw new InvalidOperationError("Nur der Inhaber darf Benutzer verwalten.");
}

/** Letzter Tag mit Zugang -> Zeitpunkt, ab dem er endet (Mitternacht danach, Berlin). */
export function accessEndFrom(until: string | null): Date | null {
  if (!until) return null;
  const [y, m, d] = until.split("-").map(Number) as [number, number, number];
  return berlinMidnight(y, m, d + 1);
}

/** Umkehrung fuer Anzeige und Formular. */
export function accessUntilOf(expiresAt: Date | null): string | null {
  return expiresAt ? berlinDateKey(new Date(expiresAt.getTime() - DAY_MS / 2)) : null;
}

export function resolveAccessEnd(role: Role, until: string | null, now: Date): Date | null {
  const end = accessEndFrom(until);
  if (!end) return null;
  if (role === "INHABER") throw new InvalidOperationError("Der Zugang eines Inhabers lässt sich nicht befristen.");
  if (end.getTime() <= now.getTime()) throw new InvalidOperationError("Das Ende des Zugangs muss heute oder später sein.");
  return end;
}

const targetSelect = { id: true, email: true, role: true, blockedAt: true, accessExpiresAt: true, totpRequired: true, auditFromYear: true, auditToYear: true } as const;
type Target = Prisma.UserGetPayload<{ select: typeof targetSelect }>;

interface Change {
  action: string;
  diff: Record<string, unknown>;
  /** null = Konto entfernen. */
  data: Prisma.UserUncheckedUpdateInput | null;
}

/**
 * Rahmen jeder Aenderung an einem Konto: sperren, Ausfuehrenden und Ziel laden, aendern, Inhaber zaehlen, protokollieren.
 * Der Inhaber wird NACH der Aenderung gezaehlt; fehlt einer, macht der Fehler die ganze Transaktion rueckgaengig.
 */
async function changeUser(orgId: string, userId: string, actor: string, now: Date, plan: (u: Target) => Change | null): Promise<void> {
  await withChangeLogRetry(() =>
    dbInternal.$transaction(async (tx) => {
      await lockUsers(tx, orgId);
      await assertOwner(tx, orgId, actor, now);
      const member = await memberWhere(tx, orgId);
      const user = await tx.user.findFirst({ where: { AND: [{ id: userId }, member] }, select: targetSelect });
      if (!user) throw new NotFoundError("Benutzer nicht gefunden.");
      const change = plan(user);
      if (!change) return;
      if (change.data === null) await tx.user.delete({ where: { id: user.id }, select: { id: true } });
      else {
        await tx.user.update({ where: { id: user.id }, data: change.data, select: { id: true } });
        await voidResetTokens(tx, user.id, now);
        if (change.data.sessionVersion !== undefined) await endAllSessions(tx, user.id);
      }
      // Wer kein aktiver Inhaber mehr ist, soll auch ueber frueher verschickte Einladungen niemanden mehr hereinlassen.
      if (user.role === "INHABER" && (change.data === null || change.data.blockedAt || (change.data.role ?? "INHABER") !== "INHABER")) {
        await tx.userInvitation.updateMany({ where: { orgId, createdBy: user.id, usedAt: null, revokedAt: null }, data: { revokedAt: now } });
      }
      if ((await countActiveOwners(tx, member, now)) === 0) throw new InvalidOperationError(LAST_OWNER_MESSAGE);
      if (user.id === actor && change.action !== "UPDATE_LOGIN") throw new InvalidOperationError(SELF_MESSAGE);
      await appendChangeLog(tx, { orgId, entity: "USER", entityId: user.id, action: change.action, actor, at: now, diff: { email: user.email, ...change.diff } });
    }),
  );
}

/** Jahre eines Pruefzugangs fuer das Protokoll, z. B. "2024-2026". */
export const yearsLabel = (v: { auditFromYear: number | null; auditToYear: number | null }): string | null => (v.auditFromYear === null ? null : `${v.auditFromYear}-${v.auditToYear}`);

export async function updateUser(orgId: string, userId: string, raw: UpdateUserInput, actor: string, now: Date = new Date()): Promise<void> {
  const input = updateUserSchema.parse(raw);
  await changeUser(orgId, userId, actor, now, (user) => {
    const roleChanged = user.role !== input.role;
    const sameEnd = accessUntilOf(user.accessExpiresAt) === input.accessUntil;
    // Ein bereits abgelaufener, unveraenderter Zugang darf stehen bleiben (z. B. nur 2FA umstellen).
    const end = sameEnd && !roleChanged ? user.accessExpiresAt : resolveAccessEnd(input.role, input.accessUntil, now);
    const sameYears = user.auditFromYear === input.auditFromYear && user.auditToYear === input.auditToYear;
    if (!roleChanged && sameEnd && sameYears && user.totpRequired === input.totpRequired) return null;
    return {
      // Die eigene 2FA-Pflicht darf man setzen; Rolle und Ablauf des eigenen Kontos nicht.
      action: roleChanged ? "UPDATE_ROLE" : sameEnd && sameYears ? "UPDATE_LOGIN" : "UPDATE_ACCESS",
      diff: {
        role: { from: user.role, to: input.role },
        accessUntil: { from: accessUntilOf(user.accessExpiresAt), to: input.accessUntil },
        totpRequired: { from: user.totpRequired, to: input.totpRequired },
        ...(sameYears ? {} : { auditYears: { from: yearsLabel(user), to: yearsLabel(input) } }),
      },
      data: {
        role: input.role,
        accessExpiresAt: end,
        totpRequired: input.totpRequired,
        auditFromYear: input.auditFromYear,
        auditToYear: input.auditToYear,
        ...(roleChanged || !sameEnd || !sameYears ? { sessionVersion: { increment: 1 } } : {}),
      },
    };
  });
}

/** Ist das Konto (schon) Inhaber, und ist es gesperrt? Ein Konto ohne Zuordnung stammt aus der Einrichtung. */
export async function ownerState(orgId: string, userId: string): Promise<{ owner: boolean; blocked: boolean }> {
  const user = await dbInternal.user.findFirst({ where: { id: userId, OR: [{ orgId }, { orgId: null }] }, select: { role: true, blockedAt: true } });
  return { owner: user?.role === "INHABER", blocked: user?.blockedAt != null };
}

export async function setUserBlocked(orgId: string, userId: string, blocked: boolean, actor: string, now: Date = new Date()): Promise<void> {
  await changeUser(orgId, userId, actor, now, (user) => {
    if ((user.blockedAt !== null) === blocked) return null;
    return {
      action: blocked ? "BLOCK" : "UNBLOCK",
      diff: { role: user.role },
      // Hochzaehlen auch beim Entsperren: eine Sitzung von vor der Sperre lebt nicht wieder auf.
      data: { blockedAt: blocked ? now : null, sessionVersion: { increment: 1 } },
    };
  });
}

/** Entfernt das Konto. Was die Person gebucht oder geaendert hat, bleibt; das Protokoll nennt E-Mail und Kennung. */
export async function removeUser(orgId: string, userId: string, actor: string, now: Date = new Date()): Promise<void> {
  await changeUser(orgId, userId, actor, now, (user) => ({ action: "DELETE", diff: { role: user.role }, data: null }));
}

export interface UserListItem {
  id: string;
  email: string;
  role: Role | null;
  blocked: boolean;
  expired: boolean;
  accessUntil: string | null;
  totpRequired: boolean;
  totpEnabled: boolean;
  lastLoginAt: string | null;
  auditFromYear: number | null;
  auditToYear: number | null;
}

export async function listUsers(orgId: string, now: Date = new Date()): Promise<UserListItem[]> {
  const rows = await dbInternal.user.findMany({
    where: (await instanceOrgId()) === orgId ? { OR: [{ orgId }, { orgId: null }] } : { orgId },
    orderBy: { createdAt: "asc" },
    select: { ...targetSelect, totpEnabledAt: true, lastLoginAt: true },
  });
  return rows.map((u) => ({
    id: u.id,
    email: u.email,
    role: parseRole(u.role),
    blocked: u.blockedAt !== null,
    expired: accessEnded({ blockedAt: null, accessExpiresAt: u.accessExpiresAt }, now),
    accessUntil: accessUntilOf(u.accessExpiresAt),
    totpRequired: u.totpRequired,
    totpEnabled: u.totpEnabledAt !== null,
    lastLoginAt: u.lastLoginAt?.toISOString() ?? null,
    auditFromYear: u.auditFromYear,
    auditToYear: u.auditToYear,
  }));
}
