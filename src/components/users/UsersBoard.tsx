"use client";

/** Benutzer: einladen, Rechte aendern, sperren, entfernen. */
import { useRef, useState } from "react";
import {
  inviteUserAction,
  removeUserAction,
  renewInvitationAction,
  revokeInvitationAction,
  setUserBlockedAction,
  updateUserAction,
  type InvitationResult,
} from "@/app/actions/users";
import { inputCls } from "@/components/forms/fields";
import { ActionNote } from "@/components/ui/ActionNote";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { ConfirmDialog, type ConfirmDialogHandle } from "@/components/ui/ConfirmDialog";
import { useAction } from "@/components/ui/use-action";
import type { InvitationListItem } from "@/domain/auth/invitations";
import type { UserListItem } from "@/domain/auth/users";
import { ROLE_LABELS } from "@/lib/auth/roles";
import { formatIsoDayDe } from "@/lib/iso-day";
import { RightsFields, type Rights } from "./RightsFields";

const NEW_RIGHTS: Rights = { role: "STEUERBUERO", accessUntil: "", totpRequired: false };
const dateTime = (iso: string): string => new Intl.DateTimeFormat("de-DE", { dateStyle: "medium", timeStyle: "short", timeZone: "Europe/Berlin" }).format(new Date(iso));

const CHIP = { plain: "bg-well text-ink-soft", good: "bg-ledger-tint/12 text-ledger", warn: "bg-seal-tint/12 text-seal", bad: "bg-stamp-tint/12 text-stamp" } as const;

function Chip({ tone, children }: { tone: keyof typeof CHIP; children: string }) {
  return <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${CHIP[tone]}`}>{children}</span>;
}

interface Props {
  users: UserListItem[];
  invitations: InvitationListItem[];
  ownId: string;
  mailReady: boolean;
  today: string;
}

export function UsersBoard({ users, invitations, ownId, mailReady, today }: Props) {
  const { run, pending, note, setNote } = useAction();
  const [inviting, setInviting] = useState(false);
  const [email, setEmail] = useState("");
  const [rights, setRights] = useState<Rights>(NEW_RIGHTS);
  const [byMail, setByMail] = useState(mailReady);
  const [link, setLink] = useState<{ url: string; email: string } | null>(null);
  const [copied, setCopied] = useState(false);
  const linkRef = useRef<HTMLInputElement>(null);
  const [editing, setEditing] = useState<{ id: string; rights: Rights } | null>(null);
  const [toRemove, setToRemove] = useState<UserListItem | null>(null);
  const dialog = useRef<ConfirmDialogHandle>(null);

  function showLink(res: InvitationResult) {
    if (!res.ok || !res.link) return;
    setLink({ url: res.link, email: res.email ?? "" });
    setCopied(false);
    setInviting(false);
    setEmail("");
    setRights(NEW_RIGHTS);
    if (res.mailError) return { ok: false, text: res.mailError };
  }

  async function copy() {
    if (!link) return;
    try {
      await navigator.clipboard.writeText(link.url);
      setCopied(true);
    } catch {
      linkRef.current?.select();
    }
  }

  return (
    <div className="space-y-5">
      <ActionNote note={note} />

      {link && (
        <Card title="Einladung ist fertig">
          <p className="text-sm text-ink-soft">
            Schick diesen Link an {link.email}. Er gilt 7 Tage und nur einmal. Du siehst ihn nur jetzt, später kannst du aber einen neuen erstellen.
          </p>
          <div className="mt-3 flex flex-col gap-2 sm:flex-row">
            <input ref={linkRef} readOnly aria-label="Einladungslink" value={link.url} onFocus={(e) => e.target.select()} className={`${inputCls} min-w-0 flex-1`} />
            <Button variant="primary" onClick={() => void copy()}>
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
            className="space-y-4"
            onSubmit={(e) => {
              e.preventDefault();
              run(() => inviteUserAction({ email, ...rights }, byMail), showLink);
            }}
          >
            <label className="flex flex-col gap-1 text-sm">
              <span className="font-medium text-ink-soft">E-Mail-Adresse</span>
              <input type="email" required autoFocus autoComplete="off" maxLength={254} className={inputCls} value={email} onChange={(e) => setEmail(e.target.value)} />
            </label>
            <RightsFields name="neu" value={rights} onChange={setRights} today={today} />
            {mailReady && (
              <label className="flex gap-3 text-sm">
                <input type="checkbox" className="mt-0.5" checked={byMail} onChange={(e) => setByMail(e.target.checked)} />
                <span className="font-medium text-ink">Link auch per E-Mail schicken</span>
              </label>
            )}
            <div className="flex flex-wrap gap-2">
              <Button type="submit" variant="primary" disabled={pending}>
                {pending ? "Einladen…" : "Einladen"}
              </Button>
              <Button variant="quiet" onClick={() => setInviting(false)}>
                Abbrechen
              </Button>
            </div>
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

      <Card title="Benutzer">
        <ul className="divide-y divide-rule">
          {users.map((u) => (
            <li key={u.id} className="space-y-3 py-3 first:pt-0 last:pb-0">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0 space-y-1 text-sm">
                  <p className="font-medium break-all text-ink">
                    {u.email}
                    {u.id === ownId && <span className="font-normal text-ink-muted"> (du)</span>}
                  </p>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Chip tone="plain">{u.role ? ROLE_LABELS[u.role] : "Unbekannte Rolle"}</Chip>
                    {u.blocked && <Chip tone="bad">Gesperrt</Chip>}
                    {!u.blocked && u.expired && <Chip tone="bad">Abgelaufen</Chip>}
                    {u.totpEnabled ? <Chip tone="good">2FA an</Chip> : u.totpRequired ? <Chip tone="warn">2FA fehlt noch</Chip> : null}
                  </div>
                  <p className="text-ink-muted">
                    {u.lastLoginAt ? `Zuletzt angemeldet: ${dateTime(u.lastLoginAt)}` : "Noch nie angemeldet"}
                    {u.accessUntil && `, Zugang bis ${formatIsoDayDe(u.accessUntil)}`}
                  </p>
                </div>
                <div className="flex flex-wrap gap-1">
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={pending}
                    onClick={() => setEditing(editing?.id === u.id ? null : { id: u.id, rights: { role: u.role ?? "STEUERBUERO", accessUntil: u.accessUntil ?? "", totpRequired: u.totpRequired } })}
                  >
                    Ändern
                  </Button>
                  {u.id !== ownId && (
                    <>
                      <Button variant="quiet" size="sm" disabled={pending} onClick={() => run(() => setUserBlockedAction(u.id, !u.blocked))}>
                        {u.blocked ? "Freigeben" : "Sperren"}
                      </Button>
                      <Button
                        variant="danger-quiet"
                        size="sm"
                        disabled={pending}
                        onClick={() => {
                          setToRemove(u);
                          dialog.current?.open();
                        }}
                      >
                        Entfernen
                      </Button>
                    </>
                  )}
                </div>
              </div>
              {editing?.id === u.id && (
                <form
                  className="space-y-4 rounded-[var(--radius-control)] bg-well/60 p-4"
                  onSubmit={(e) => {
                    e.preventDefault();
                    run(
                      () => updateUserAction(u.id, editing.rights),
                      (res) => {
                        if (res.ok) setEditing(null);
                      },
                    );
                  }}
                >
                  <RightsFields name={u.id} value={editing.rights} onChange={(r) => setEditing({ id: u.id, rights: r })} today={today} />
                  <p className="text-xs text-ink-muted">Bei einer neuen Rolle oder einem neuen Enddatum muss sich die Person neu anmelden.</p>
                  <div className="flex flex-wrap gap-2">
                    <Button type="submit" variant="primary" size="sm" disabled={pending}>
                      Speichern
                    </Button>
                    <Button variant="quiet" size="sm" onClick={() => setEditing(null)}>
                      Abbrechen
                    </Button>
                  </div>
                </form>
              )}
            </li>
          ))}
        </ul>
      </Card>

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
                  <Button variant="secondary" size="sm" disabled={pending} onClick={() => run(() => renewInvitationAction(i.id), showLink)}>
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

      <ConfirmDialog
        ref={dialog}
        title="Benutzer entfernen?"
        message={`${toRemove?.email ?? ""} kann sich danach nicht mehr anmelden. Rechnungen, Belege und Buchungen dieser Person bleiben erhalten.`}
        confirmLabel="Entfernen"
        tone="danger"
        onConfirm={() => toRemove && run(() => removeUserAction(toRemove.id))}
      />
    </div>
  );
}
