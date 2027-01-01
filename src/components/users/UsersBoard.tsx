"use client";

/** Benutzer: einladen in einem Schritt, Uebersicht, offene Einladungen. Rechte aendern und sperren steht je Person (MemberPanel). */
import Link from "next/link";
import { useRef, useState } from "react";
import { inviteUserAction, renewInvitationAction, revokeInvitationAction, type InvitationResult } from "@/app/actions/users";
import { useConfirmed } from "@/components/auth/use-confirmed";
import { inputCls } from "@/components/forms/fields";
import { ActionNote } from "@/components/ui/ActionNote";
import { Avatar } from "@/components/ui/Avatar";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { DataTable } from "@/components/ui/DataTable";
import { useAction } from "@/components/ui/use-action";
import type { InvitationListItem } from "@/domain/auth/invitations";
import type { UserListItem } from "@/domain/auth/users";
import { ROLE_LABELS, ROLE_RIGHTS } from "@/lib/auth/roles";
import { formatIsoDayDe } from "@/lib/iso-day";
import { RightsFields, type Rights } from "./RightsFields";
import { StateChip, TotpChip, dateTime } from "./user-ui";

const NEW_RIGHTS: Rights = { role: "MITARBEIT", rights: ROLE_RIGHTS.MITARBEIT, accessUntil: "", totpRequired: false };

interface Props {
  users: (UserListItem & { summary: string })[];
  invitations: InvitationListItem[];
  ownId: string;
  mailReady: boolean;
  today: string;
}

export function UsersBoard({ users, invitations, ownId, mailReady, today }: Props) {
  const { run, pending, note, setNote } = useAction();
  const { confirmed, confirmDialog } = useConfirmed();
  const [inviting, setInviting] = useState(false);
  const [email, setEmail] = useState("");
  const [rights, setRights] = useState<Rights>(NEW_RIGHTS);
  const [link, setLink] = useState<{ url: string; email: string; mailed: boolean } | null>(null);
  const [copied, setCopied] = useState(false);
  const linkRef = useRef<HTMLInputElement>(null);

  async function copy(url: string) {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
    } catch {
      // Ohne Zugriff auf die Zwischenablage (http, Berechtigung) bleibt der Link markiert stehen.
      linkRef.current?.select();
    }
  }

  function showLink(res: InvitationResult) {
    if (!res.ok || !res.link) return;
    const mailed = res.message !== undefined;
    setLink({ url: res.link, email: res.email ?? "", mailed });
    setCopied(false);
    setInviting(false);
    setEmail("");
    setRights(NEW_RIGHTS);
    if (!mailed) void copy(res.link);
    if (res.mailError) return { ok: false, text: res.mailError };
  }

  return (
    <div className="space-y-5">
      <ActionNote note={note} />
      {confirmDialog}

      {link && (
        <Card title={link.mailed ? "Einladung ist verschickt" : "Einladung ist fertig"}>
          <p className="text-sm text-ink-soft">
            {link.mailed ? `${link.email} bekommt den Link per E-Mail. Du kannst ihn auch selbst weitergeben.` : `Schick diesen Link an ${link.email}.`} Er gilt 7 Tage und nur einmal. Du siehst ihn nur jetzt, später kannst du aber einen neuen erstellen.
          </p>
          <div className="mt-3 flex flex-col gap-2 sm:flex-row">
            <input ref={linkRef} readOnly aria-label="Einladungslink" value={link.url} onFocus={(e) => e.target.select()} className={`${inputCls} min-w-0 flex-1`} />
            <Button variant="primary" onClick={() => void copy(link.url)}>
              {copied ? "Kopiert" : "Link kopieren"}
            </Button>
            <Button variant="quiet" onClick={() => setLink(null)}>
              Fertig
            </Button>
          </div>
        </Card>
      )}

      {inviting ? (
        <Card title="Person einladen">
          <form
            className="space-y-5"
            onSubmit={(e) => {
              e.preventDefault();
              const byMail = (e.nativeEvent as SubmitEvent).submitter?.getAttribute("value") === "mail";
              run(() => confirmed((proof) => inviteUserAction({ email, ...rights }, byMail, proof)), showLink);
            }}
          >
            <label className="flex flex-col gap-1 text-sm sm:max-w-md">
              <span className="font-medium text-ink-soft">E-Mail-Adresse</span>
              <input type="email" required autoFocus autoComplete="off" maxLength={254} className={inputCls} value={email} onChange={(e) => setEmail(e.target.value)} />
            </label>
            <RightsFields name="neu" value={rights} onChange={setRights} today={today} />
            <div className="flex flex-wrap gap-2">
              {mailReady && (
                <Button type="submit" name="weg" value="mail" variant="primary" disabled={pending}>
                  Per E-Mail einladen
                </Button>
              )}
              <Button type="submit" name="weg" value="link" variant={mailReady ? "secondary" : "primary"} disabled={pending}>
                Link zum Kopieren erstellen
              </Button>
              <Button variant="quiet" onClick={() => setInviting(false)}>
                Abbrechen
              </Button>
            </div>
            {!mailReady && (
              <p className="text-sm text-ink-muted">
                Per E-Mail einladen geht, sobald der <Link href="/einstellungen/email" className="text-pen hover:underline">E-Mail-Versand</Link> eingerichtet ist.
              </p>
            )}
          </form>
        </Card>
      ) : (
        <Button
          variant="primary"
          onClick={() => {
            setNote(null);
            setLink(null);
            setInviting(true);
          }}
        >
          Person einladen
        </Button>
      )}

      <div className="card p-2 sm:p-3">
        <DataTable
          caption="Benutzer"
          rows={users}
          rowKey={(u) => u.id}
          empty={{ text: "Noch keine Benutzer." }}
          columns={[
            {
              key: "person",
              header: "Person",
              mobile: "title",
              cell: (u) => (
                <span className="flex items-center gap-3">
                  <Avatar name={u.email} />
                  <span className="min-w-0">
                    <Link href={`/einstellungen/benutzer/${u.id}`} className="inline-flex min-h-8 items-center break-all font-medium text-pen hover:underline">
                      {u.email}
                    </Link>
                    {u.id === ownId && <span className="text-ink-muted"> (du)</span>}
                  </span>
                </span>
              ),
            },
            {
              key: "role",
              header: "Rechte",
              mobile: "meta",
              cell: (u) => (
                <span title={u.summary} className="text-ink-soft">
                  {u.role ? ROLE_LABELS[u.role] : "Unbekannte Rolle"}
                  {u.accessUntil && <span className="block text-xs text-ink-muted">bis {formatIsoDayDe(u.accessUntil)}</span>}
                </span>
              ),
            },
            { key: "login", header: "Letzte Anmeldung", mobile: "meta", cell: (u) => <span className="text-ink-muted">{u.lastLoginAt ? dateTime(u.lastLoginAt) : "noch nie"}</span> },
            { key: "totp", header: "Zwei-Faktor", mobile: "meta", cell: (u) => <TotpChip user={u} /> },
            { key: "state", header: "Stand", mobile: "meta", cell: (u) => <StateChip user={u} /> },
          ]}
        />
      </div>

      {invitations.length > 0 && (
        <Card title="Offene Einladungen">
          <ul className="divide-y divide-rule">
            {invitations.map((i) => (
              <li key={i.id} className="flex flex-wrap items-start justify-between gap-3 py-3 text-sm first:pt-0 last:pb-0">
                <div className="min-w-0">
                  <p className="font-medium break-all text-ink">{i.email}</p>
                  <p className="text-ink-muted">
                    {i.role ? ROLE_LABELS[i.role] : "Unbekannte Rolle"}, {i.expired ? "Link abgelaufen" : `Link gilt bis ${dateTime(i.expiresAt)}`}
                  </p>
                </div>
                <div className="flex flex-wrap gap-1">
                  <Button variant="secondary" size="sm" disabled={pending} onClick={() => run(() => confirmed((proof) => renewInvitationAction(i.id, proof)), showLink)}>
                    Neuer Link
                  </Button>
                  <Button variant="danger-quiet" size="sm" disabled={pending} onClick={() => run(() => revokeInvitationAction(i.id))}>
                    Zurückziehen
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </div>
  );
}
