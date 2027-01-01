import { SettingsTabs } from "@/components/SettingsTabs";
import { UsersBoard } from "@/components/users/UsersBoard";
import { listInvitations } from "@/domain/auth/invitations";
import { listUsers } from "@/domain/auth/users";
import { rightsByEmail } from "@/domain/user-access/rights";
import { NO_RIGHTS } from "@/lib/auth/areas";
import { describeGrant } from "@/lib/auth/roles";
import { getCurrentUserId } from "@/lib/auth/server";
import { berlinDateKey } from "@/lib/berlin-time";
import { dbInternal } from "@/lib/db";
import { getActiveOrg } from "@/lib/org";

export const dynamic = "force-dynamic";

/** Benutzer und Rechte: wer Zugang hat und was die Person darf. Nur fuer Inhaber (src/lib/auth/access-routes.ts). */
export default async function UsersSettingsPage() {
  const org = await getActiveOrg();
  const [users, invitations, ownId, mail] = await Promise.all([
    listUsers(org.id),
    listInvitations(org.id),
    getCurrentUserId(),
    dbInternal.mailSettings.findUnique({ where: { orgId: org.id }, select: { orgId: true } }),
  ]);
  const rights = await rightsByEmail(org.id, users);
  return (
    <div className="space-y-6">
      <SettingsTabs active="benutzer" />
      <h1 className="text-[1.75rem] font-bold leading-tight tracking-[-0.02em]">Benutzer</h1>
      <p className="text-sm text-ink-soft">Lade dein Steuerbüro oder Mitarbeitende ein. Jede Person bekommt ein eigenes Passwort und sieht nur, was sie braucht. Tippe auf eine Person, um Rechte und Verlauf zu sehen.</p>
      <UsersBoard users={users.map((u) => ({ ...u, summary: u.role ? describeGrant({ role: u.role, rights: rights.get(u.email) ?? NO_RIGHTS }) : "" }))} invitations={invitations} ownId={ownId ?? ""} mailReady={mail !== null} today={berlinDateKey(new Date())} />
    </div>
  );
}
