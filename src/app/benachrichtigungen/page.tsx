import { PageHeader } from "@/components/PageHeader";
import { getActiveOrg } from "@/lib/org";
import { listNotifications } from "@/domain/notifications/create";
import { notificationWhere } from "@/domain/user-access/visible";
import { pageRights } from "@/lib/auth/viewer-access";
import { NotificationsList } from "@/components/NotificationsList";

export const dynamic = "force-dynamic";

const LIMIT = 100;

/** Task 4: `/benachrichtigungen` — vollstaendige Liste (nicht nur die letzten 10 der Glocke). */
export default async function BenachrichtigungenPage() {
  const org = await getActiveOrg();
  const notifications = await listNotifications(org.id, { limit: LIMIT, visible: await notificationWhere(org.id, await pageRights()) });

  return (
    <div className="space-y-6">
      <PageHeader title="Benachrichtigungen" />
      <NotificationsList
        initial={notifications.map((n) => ({
          id: n.id,
          type: n.type,
          title: n.title,
          body: n.body,
          link: n.link,
          createdAt: n.createdAt.toISOString(),
          readAt: n.readAt ? n.readAt.toISOString() : null,
        }))}
      />
      {notifications.length === LIMIT && <p className="text-xs text-ink-muted">Es werden die neuesten {LIMIT} Benachrichtigungen angezeigt.</p>}
    </div>
  );
}
