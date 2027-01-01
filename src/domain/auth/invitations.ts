/**
 * Einladungen: ein einmaliger Link, mit dem die eingeladene Person ihr Passwort selbst setzt. Gespeichert wird nur der
 * SHA-256 des Tokens (wie beim Passwort-Reset); der Link ist deshalb nur direkt nach dem Erstellen sichtbar. Wer ihn verliert,
 * bekommt einen neuen, der alte gilt dann nicht mehr. Token und Passwort stehen in keinem Protokoll.
 */
import { createHash, randomBytes } from "node:crypto";
import { dbInternal } from "@/lib/db";
import { Prisma } from "@/generated/prisma/client";
import { ROLE_LABELS, parseRole, type Role } from "@/lib/auth/roles";
import { hashPassword } from "@/lib/auth/password";
import { isChangeLogChainConflict, withChangeLogRetry } from "@/lib/chain-retry";
import { rateLimit } from "@/lib/rate-limit";
import { createSmtpProvider } from "@/lib/mail/smtp";
import type { MailProvider } from "@/lib/mail/provider";
import { appendChangeLog } from "@/domain/audit";
import { RESET_IP_LIMIT, RESET_IP_WINDOW_MS } from "@/domain/auth/password-reset";
import { instanceOrgId } from "@/domain/auth/instance";
import { accessUntilOf, assertOwner, lockUsers, resolveAccessEnd, yearsLabel } from "@/domain/auth/users";
import { loadMailSettings } from "@/domain/email/settings";
import { InvalidOperationError, NotFoundError } from "@/domain/errors";
import { DEFAULT_APP_NAME, loadBrand } from "@/domain/settings/brand";
import { acceptInvitationSchema, invitationTokenSchema, inviteUserSchema, type InviteUserInput } from "@/schemas/user";

export const INVITATION_TTL_DAYS = 7;
const TTL_MS = INVITATION_TTL_DAYS * 86_400_000;
const ENTITY = "USER_INVITATION";

export function hashInvitationToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export const invitationPath = (token: string): string => `/login/einladung/${token}`;

const newToken = (): string => randomBytes(32).toString("base64url");

export interface CreatedInvitation {
  id: string;
  email: string;
  token: string;
  expiresAt: Date;
}

export async function inviteUser(orgId: string, raw: InviteUserInput, actor: string, now: Date = new Date()): Promise<CreatedInvitation> {
  const input = inviteUserSchema.parse(raw);
  const accessExpiresAt = resolveAccessEnd(input.role, input.accessUntil, now);
  const token = newToken();
  const expiresAt = new Date(now.getTime() + TTL_MS);
  const row = await withChangeLogRetry(() =>
    dbInternal.$transaction(async (tx) => {
      await lockUsers(tx, orgId);
      await assertOwner(tx, orgId, actor, now);
      if (await tx.user.findUnique({ where: { email: input.email }, select: { id: true } })) throw new InvalidOperationError("Für diese E-Mail-Adresse gibt es schon ein Konto.");
      // Je Adresse gilt nur die neueste Einladung.
      await tx.userInvitation.updateMany({ where: { orgId, email: input.email, usedAt: null, revokedAt: null }, data: { revokedAt: now } });
      const created = await tx.userInvitation.create({
        data: { orgId, email: input.email, role: input.role, totpRequired: input.totpRequired, accessExpiresAt, auditFromYear: input.auditFromYear, auditToYear: input.auditToYear, tokenHash: hashInvitationToken(token), expiresAt, createdBy: actor, createdAt: now },
        select: { id: true },
      });
      await appendChangeLog(tx, {
        orgId,
        entity: ENTITY,
        entityId: created.id,
        action: "CREATE",
        actor,
        at: now,
        diff: { email: input.email, role: input.role, totpRequired: input.totpRequired, accessUntil: input.accessUntil, ...(input.role === "PRUEFUNG" ? { auditYears: yearsLabel(input) } : {}), expiresAt: expiresAt.toISOString() },
      });
      return created;
    }),
  );
  return { id: row.id, email: input.email, token, expiresAt };
}

/** Offen = weder angenommen noch zurueckgezogen (auch wenn abgelaufen: dann hilft ein neuer Link). */
const open = { usedAt: null, revokedAt: null } as const;

/** Rolle einer offenen Einladung; `null`, wenn es sie nicht (mehr) gibt. */
export async function openInvitationRole(orgId: string, id: string): Promise<Role | null> {
  return parseRole((await dbInternal.userInvitation.findFirst({ where: { id, orgId, ...open }, select: { role: true } }))?.role);
}

/** Neuer Link fuer eine offene Einladung; der bisherige gilt sofort nicht mehr. */
export async function renewInvitation(orgId: string, id: string, actor: string, now: Date = new Date()): Promise<CreatedInvitation> {
  const token = newToken();
  const expiresAt = new Date(now.getTime() + TTL_MS);
  const email = await withChangeLogRetry(() =>
    dbInternal.$transaction(async (tx) => {
      await lockUsers(tx, orgId);
      await assertOwner(tx, orgId, actor, now);
      const row = await tx.userInvitation.findFirst({ where: { id, orgId, ...open }, select: { email: true, accessExpiresAt: true } });
      if (!row) throw new NotFoundError("Diese Einladung gibt es nicht mehr.");
      if (row.accessExpiresAt !== null && row.accessExpiresAt.getTime() <= now.getTime()) throw new InvalidOperationError("Das Ende des Zugangs ist schon vorbei. Bitte neu einladen.");
      await tx.userInvitation.update({ where: { id }, data: { tokenHash: hashInvitationToken(token), expiresAt }, select: { id: true } });
      await appendChangeLog(tx, { orgId, entity: ENTITY, entityId: id, action: "RENEW", actor, at: now, diff: { email: row.email, expiresAt: expiresAt.toISOString() } });
      return row.email;
    }),
  );
  return { id, email, token, expiresAt };
}

export async function revokeInvitation(orgId: string, id: string, actor: string, now: Date = new Date()): Promise<void> {
  await withChangeLogRetry(() =>
    dbInternal.$transaction(async (tx) => {
      await lockUsers(tx, orgId);
      await assertOwner(tx, orgId, actor, now);
      const row = await tx.userInvitation.findFirst({ where: { id, orgId, ...open }, select: { email: true } });
      if (!row) throw new NotFoundError("Diese Einladung gibt es nicht mehr.");
      await tx.userInvitation.update({ where: { id }, data: { revokedAt: now }, select: { id: true } });
      await appendChangeLog(tx, { orgId, entity: ENTITY, entityId: id, action: "REVOKE", actor, at: now, diff: { email: row.email } });
    }),
  );
}

export interface InvitationListItem {
  id: string;
  email: string;
  role: Role | null;
  expiresAt: string;
  expired: boolean;
  accessUntil: string | null;
  auditFromYear: number | null;
  auditToYear: number | null;
}

export async function listInvitations(orgId: string, now: Date = new Date()): Promise<InvitationListItem[]> {
  const rows = await dbInternal.userInvitation.findMany({
    where: { orgId, ...open },
    orderBy: { createdAt: "asc" },
    select: { id: true, email: true, role: true, expiresAt: true, accessExpiresAt: true, auditFromYear: true, auditToYear: true },
  });
  return rows.map((r) => ({
    id: r.id,
    email: r.email,
    role: parseRole(r.role),
    expiresAt: r.expiresAt.toISOString(),
    expired: r.expiresAt.getTime() <= now.getTime(),
    accessUntil: accessUntilOf(r.accessExpiresAt),
    auditFromYear: r.auditFromYear,
    auditToYear: r.auditToYear,
  }));
}

const validInvitation = (token: string, now: Date): Prisma.UserInvitationWhereInput => ({ tokenHash: hashInvitationToken(token), ...open, expiresAt: { gt: now } });

/** Fuer die Seite hinter dem Link: gueltig oder nicht, ohne Unterscheidung des Grundes. */
export async function inspectInvitation(token: string, now: Date = new Date()): Promise<{ email: string; role: Role; totpRequired: boolean } | null> {
  if (!invitationTokenSchema.safeParse(token).success) return null;
  const row = await dbInternal.userInvitation.findFirst({ where: validInvitation(token, now), select: { orgId: true, email: true, role: true, totpRequired: true } });
  const role = parseRole(row?.role);
  if (!row || !role || row.orgId !== (await instanceOrgId())) return null;
  return { email: row.email, role, totpRequired: row.totpRequired };
}

/** Einladung annehmen: legt das Konto mit dem selbst gewaehlten Passwort an. Meldet nicht an. */
export async function acceptInvitation(raw: unknown, ctx: { ip?: string; now?: Date } = {}): Promise<{ status: "ok" } | { status: "invalid_token" } | { status: "email_taken" }> {
  const now = ctx.now ?? new Date();
  rateLimit(`invitation:${ctx.ip ?? "unknown"}`, { limit: RESET_IP_LIMIT, windowMs: RESET_IP_WINDOW_MS, now: now.getTime() });
  const input = acceptInvitationSchema.parse(raw);
  if (!(await inspectInvitation(input.token, now))) return { status: "invalid_token" };
  const passwordHash = hashPassword(input.newPassword);
  try {
    return await withChangeLogRetry(() =>
      dbInternal.$transaction(async (tx) => {
        const where = validInvitation(input.token, now);
        const claimed = await tx.userInvitation.updateMany({ where, data: { usedAt: now } });
        if (claimed.count !== 1) return { status: "invalid_token" as const };
        const row = await tx.userInvitation.findUniqueOrThrow({
          where: { tokenHash: hashInvitationToken(input.token) },
          select: { id: true, orgId: true, email: true, role: true, totpRequired: true, accessExpiresAt: true, auditFromYear: true, auditToYear: true, createdBy: true },
        });
        const user = await tx.user.create({
          data: { email: row.email, passwordHash, orgId: row.orgId, role: row.role, totpRequired: row.totpRequired, accessExpiresAt: row.accessExpiresAt, auditFromYear: row.auditFromYear, auditToYear: row.auditToYear },
          select: { id: true },
        });
        await appendChangeLog(tx, {
          orgId: row.orgId,
          entity: "USER",
          entityId: user.id,
          action: "CREATE",
          actor: user.id,
          at: now,
          diff: { email: row.email, role: row.role, totpRequired: row.totpRequired, accessUntil: accessUntilOf(row.accessExpiresAt), ...(row.role === "PRUEFUNG" ? { auditYears: yearsLabel(row) } : {}), invitationId: row.id, invitedBy: row.createdBy },
        });
        return { status: "ok" as const };
      }),
    );
  } catch (e) {
    // Adresse inzwischen vergeben: die Transaktion ist zurueckgerollt, die Einladung bleibt offen.
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002" && !isChangeLogChainConflict(e)) return { status: "email_taken" };
    throw e;
  }
}

/** Schickt den Link ueber das eingerichtete Postausgangsfach. Kein Eintrag im E-Mail-Verlauf: er enthielte den Link. */
export async function sendInvitationMail(orgId: string, input: { email: string; role: Role; link: string }, provider?: MailProvider): Promise<void> {
  const settings = await loadMailSettings(orgId);
  if (!settings) throw new InvalidOperationError("Der E-Mail-Versand ist noch nicht eingerichtet.");
  const appName = (await loadBrand(orgId)).appName || DEFAULT_APP_NAME;
  await (provider ?? createSmtpProvider(settings)).send({
    from: { name: settings.fromName, address: settings.fromEmail },
    to: [input.email],
    cc: [],
    bcc: [],
    subject: `Einladung zu ${appName}`,
    text: [
      "Hallo,",
      "",
      `du bist zu ${appName} eingeladen (Rolle: ${ROLE_LABELS[input.role]}). Über diesen Link legst du dein Passwort fest:`,
      "",
      input.link,
      "",
      `Der Link gilt ${INVITATION_TTL_DAYS} Tage und nur einmal. Gib ihn nicht weiter.`,
      "",
      "Wenn du die Einladung nicht erwartet hast, ignoriere diese E-Mail.",
    ].join("\n"),
    attachments: [],
  });
}
