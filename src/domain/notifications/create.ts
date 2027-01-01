/**
 * Anlage/Abruf von In-App-Benachrichtigungen (Phase 8b, Task 3). `createNotification`
 * ist "upsert-ignore": `(orgId, dedupeKey)` ist `@@unique` (Fix-Welle: vorher `dedupeKey`
 * global `@unique` — Cross-Tenant-Kopplung in einem sonst strikt org-gescopten Modell) —
 * ein zweiter Versuch mit demselben Schluessel INNERHALB derselben Org (z. B. der
 * naechste Job-Lauf fuer dieselbe ueberfaellige Rechnung) erzeugt KEINEN zweiten Eintrag
 * und wirft auch keinen Fehler (analog dem Dedup-Muster in `src/domain/attachment/
 * manage.ts`, addAttachment). Der bekannte Schluessel wird vorher gelesen: die wiederkehrenden Laeufe legen
 * sonst jede alte Meldung erneut an, und jede Ablehnung steht als Fehler im PostgreSQL-Log. Die Eindeutigkeit
 * in der Datenbank entscheidet weiterhin, wenn zwei Laeufe gleichzeitig anlegen.
 */
import { Prisma } from "@/generated/prisma/client";
import { dbInternal } from "@/lib/db";
import type { NotificationType } from "@/domain/notifications/settings";

export interface CreateNotificationInput {
  orgId: string;
  type: NotificationType;
  title: string;
  body?: string;
  link?: string;
  entityType?: string;
  entityId?: string;
  dedupeKey: string;
  at?: Date;
}

/** Legt eine Benachrichtigung an; liefert `null`, wenn `dedupeKey` bereits existiert. */
export async function createNotification(input: CreateNotificationInput): Promise<{ id: string } | null> {
  const known = await dbInternal.notification.findUnique({
    where: { orgId_dedupeKey: { orgId: input.orgId, dedupeKey: input.dedupeKey } },
    select: { id: true },
  });
  if (known) return null;
  try {
    const row = await dbInternal.notification.create({
      data: {
        orgId: input.orgId,
        type: input.type,
        title: input.title,
        body: input.body ?? null,
        link: input.link ?? null,
        entityType: input.entityType ?? null,
        entityId: input.entityId ?? null,
        createdAt: input.at ?? new Date(),
        dedupeKey: input.dedupeKey,
      },
      select: { id: true },
    });
    return row;
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") {
      return null; // gleichzeitig angelegt (Dedupe) — kein Fehler, kein zweiter Eintrag.
    }
    throw e;
  }
}

export interface ListNotificationsOptions {
  unreadOnly?: boolean;
  limit?: number;
  /** Nur Meldungen aus Bereichen, die das Konto ansehen darf (notificationWhere). */
  visible?: Prisma.NotificationWhereInput;
}

export interface NotificationRow {
  id: string;
  type: string;
  title: string;
  body: string | null;
  link: string | null;
  entityType: string | null;
  entityId: string | null;
  createdAt: Date;
  readAt: Date | null;
}

/** Listet Benachrichtigungen einer Organisation, neueste zuerst. */
export async function listNotifications(orgId: string, opts: ListNotificationsOptions = {}): Promise<NotificationRow[]> {
  return dbInternal.notification.findMany({
    where: { AND: [{ orgId, ...(opts.unreadOnly ? { readAt: null } : {}) }, opts.visible ?? {}] },
    orderBy: { createdAt: "desc" },
    take: opts.limit ?? 50,
  });
}

/** Anzahl ungelesener Benachrichtigungen einer Organisation. */
export async function unreadCount(orgId: string, visible: Prisma.NotificationWhereInput = {}): Promise<number> {
  return dbInternal.notification.count({ where: { AND: [{ orgId, readAt: null }, visible] } });
}

export interface MarkReadInput {
  ids?: string[];
  all?: boolean;
}

/** Markiert einzelne (`ids`) oder alle (`all: true`) Benachrichtigungen einer Organisation als gelesen. */
export async function markRead(orgId: string, input: MarkReadInput, visible: Prisma.NotificationWhereInput = {}): Promise<number> {
  const now = new Date();
  if (input.all) {
    const res = await dbInternal.notification.updateMany({ where: { AND: [{ orgId, readAt: null }, visible] }, data: { readAt: now } });
    return res.count;
  }
  const ids = input.ids ?? [];
  if (ids.length === 0) return 0;
  const res = await dbInternal.notification.updateMany({ where: { AND: [{ orgId, id: { in: ids }, readAt: null }, visible] }, data: { readAt: now } });
  return res.count;
}
