import Link from "next/link";
import { notFound } from "next/navigation";
import { SettingsTabs } from "@/components/SettingsTabs";
import { MemberPanel } from "@/components/users/MemberPanel";
import { StateChip, TotpChip, dateTime } from "@/components/users/user-ui";
import { Card } from "@/components/ui/Card";
import { listUsers } from "@/domain/auth/users";
import { userHistory } from "@/domain/user-access/history";
import { rightsByEmail } from "@/domain/user-access/rights";
import { NO_RIGHTS } from "@/lib/auth/areas";
import { getCurrentUserId } from "@/lib/auth/server";
import { berlinDateKey } from "@/lib/berlin-time";
import { getActiveOrg } from "@/lib/org";

export const dynamic = "force-dynamic";

/** Eine Person: Rechte, Zugang und was sie getan hat. Nur fuer Inhaber (src/lib/auth/access-routes.ts). */
export default async function UserDetailPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ vor?: string }> }) {
  const { id } = await params;
  const { vor } = await searchParams;
  const org = await getActiveOrg();
  const user = (await listUsers(org.id)).find((u) => u.id === id);
  if (!user) notFound();
  const before = vor && !Number.isNaN(Date.parse(vor)) ? new Date(vor) : null;
  const [ownId, rights, history] = await Promise.all([getCurrentUserId(), rightsByEmail(org.id, [user]), userHistory(org.id, id, { before })]);

  return (
    <div className="space-y-5">
      <SettingsTabs active="benutzer" />
      <div className="space-y-2">
        <Link href="/einstellungen/benutzer" className="text-sm text-ink-muted hover:text-ink">
          ← Benutzer
        </Link>
        <h1 className="break-all text-[1.75rem] font-bold leading-tight tracking-[-0.02em]">{user.email}</h1>
        <p className="flex flex-wrap items-center gap-2 text-sm text-ink-muted">
          <StateChip user={user} />
          <TotpChip user={user} />
          {user.lastLoginAt ? `Zuletzt angemeldet: ${dateTime(user.lastLoginAt)}` : "Noch nie angemeldet"}
        </p>
      </div>

      <MemberPanel
        id={user.id}
        email={user.email}
        own={user.id === ownId}
        blocked={user.blocked}
        initial={{ role: user.role ?? "INDIVIDUELL", rights: rights.get(user.email) ?? NO_RIGHTS, accessUntil: user.accessUntil ?? "", totpRequired: user.totpRequired, auditFromYear: user.auditFromYear, auditToYear: user.auditToYear }}
        today={berlinDateKey(new Date())}
      />

      <Card title="Was die Person getan hat">
        {history.events.length === 0 ? (
          <p className="text-sm text-ink-muted">{before ? "Keine älteren Einträge." : "Noch nichts."}</p>
        ) : (
          <ul className="-my-1 divide-y divide-rule text-sm">
            {history.events.map((e) => (
              <li key={e.id} className="flex flex-col gap-x-4 py-2.5 sm:flex-row sm:items-baseline">
                <time dateTime={e.at} className="shrink-0 text-[0.8125rem] text-ink-muted tabular-nums sm:w-44">
                  {dateTime(e.at)}
                </time>
                <span className="min-w-0 flex-1 break-words text-ink">
                  {e.what}
                  {e.target && (
                    <>
                      {" "}
                      {e.href ? (
                        <Link href={e.href} className="font-medium text-pen hover:underline">
                          {e.target}
                        </Link>
                      ) : (
                        <span className="font-medium">{e.target}</span>
                      )}
                    </>
                  )}
                  {e.what ? `: ${e.did}` : e.did}
                </span>
              </li>
            ))}
          </ul>
        )}
        {(history.before || before) && (
          <p className="mt-4 flex gap-5 text-sm">
            {before && (
              <Link href={`/einstellungen/benutzer/${id}`} className="font-medium text-pen hover:underline">
                Neueste
              </Link>
            )}
            {history.before && (
              <Link href={`/einstellungen/benutzer/${id}?vor=${encodeURIComponent(history.before)}`} className="font-medium text-pen hover:underline">
                Ältere anzeigen
              </Link>
            )}
          </p>
        )}
      </Card>
    </div>
  );
}
