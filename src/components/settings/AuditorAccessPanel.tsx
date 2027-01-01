"use client";

/** Zugang für die Betriebsprüfung: einrichten, beenden, sehen, was geöffnet wurde. Jahre und Ablauf ändert man an der Person selbst. */
import Link from "next/link";
import { useState } from "react";
import { inviteUserAction, renewInvitationAction, revokeInvitationAction, setUserBlockedAction, type InvitationResult } from "@/app/actions/users";
import { useConfirmed } from "@/components/auth/use-confirmed";
import { inputCls } from "@/components/forms/fields";
import { ActionNote } from "@/components/ui/ActionNote";
import { Button } from "@/components/ui/Button";
import { useAction } from "@/components/ui/use-action";
import { InvitationLink, type NewInvitation } from "@/components/users/InvitationLink";
import { RightsFields, auditorDefaults, type Rights } from "@/components/users/RightsFields";
import { StateChip, TotpChip, dateTime, yearSpan, yearsText } from "@/components/users/user-ui";
import type { InvitationListItem } from "@/domain/auth/invitations";
import type { UserListItem } from "@/domain/auth/users";
import { ROLE_RIGHTS } from "@/lib/auth/roles";
import { formatIsoDayDe } from "@/lib/iso-day";

export interface AuditorAccount extends UserListItem {
  views: { id: string; at: string; path: string; what: string }[];
  viewCount: number;
}

interface Props {
  accounts: AuditorAccount[];
  invitations: InvitationListItem[];
  mailReady: boolean;
  today: string;
}

export function AuditorAccessPanel({ accounts, invitations, mailReady, today }: Props) {
  const { run, pending, note, setNote } = useAction();
  const { confirmed, confirmDialog } = useConfirmed();
  const fresh = (): Rights => ({ role: "PRUEFUNG", rights: ROLE_RIGHTS.PRUEFUNG, ...auditorDefaults(today) });
  const [open, setOpen] = useState(false);
  const [email, setEmail] = useState("");
  const [rights, setRights] = useState<Rights>(fresh);
  const [link, setLink] = useState<NewInvitation | null>(null);

  function showLink(res: InvitationResult) {
    if (!res.ok || !res.link) return;
    setLink({ url: res.link, email: res.email ?? "", mailed: res.message !== undefined });
    setOpen(false);
    setEmail("");
    setRights(fresh());
    if (res.mailError) return { ok: false, text: res.mailError };
  }

  return (
    <div className="space-y-5">
      <ActionNote note={note} />
      {confirmDialog}
      {link && <InvitationLink key={link.url} link={link} onDone={() => setLink(null)} />}

      {accounts.length + invitations.length > 0 && (
        <ul className="divide-y divide-rule">
          {accounts.map((a) => (
            <li key={a.id} className="space-y-2 py-4 text-sm first:pt-0">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0">
                  <Link href={`/einstellungen/benutzer/${a.id}`} className="inline-flex min-h-8 items-center break-all font-medium text-pen hover:underline">
                    {a.email}
                  </Link>
                  <p className="text-ink-soft">
                    {a.auditFromYear === null ? "Jahre fehlen" : yearsText(a.auditFromYear, a.auditToYear)}
                    {a.accessUntil && `, Zugang bis ${formatIsoDayDe(a.accessUntil)}`}
                  </p>
                  <p className="mt-1 flex flex-wrap items-center gap-2 text-ink-muted">
                    <StateChip user={a} />
                    <TotpChip user={a} />
                    {a.lastLoginAt ? `Zuletzt angemeldet: ${dateTime(a.lastLoginAt)}` : "Noch nie angemeldet"}
                  </p>
                </div>
                <Button variant={a.blocked ? "secondary" : "danger-quiet"} size="sm" disabled={pending} onClick={() => run(() => confirmed((proof) => setUserBlockedAction(a.id, !a.blocked, proof)))}>
                  {a.blocked ? "Wieder freigeben" : "Zugang beenden"}
                </Button>
              </div>
              {a.viewCount > 0 && (
                <details>
                  <summary className="inline-flex min-h-8 cursor-pointer items-center font-medium text-ink-soft hover:text-ink">Was geöffnet wurde ({new Intl.NumberFormat("de-DE").format(a.viewCount)})</summary>
                  <ul className="mt-1 space-y-1">
                    {a.views.map((v) => (
                      <li key={v.id} className="flex flex-col gap-x-4 sm:flex-row">
                        <time dateTime={v.at} className="shrink-0 text-ink-muted tabular-nums sm:w-44">
                          {dateTime(v.at)}
                        </time>
                        <span className="min-w-0 break-words text-ink">{v.what}</span>
                      </li>
                    ))}
                  </ul>
                  {a.viewCount > a.views.length && (
                    <p className="mt-2 text-ink-muted">
                      Ältere Einträge stehen bei der{" "}
                      <Link href={`/einstellungen/benutzer/${a.id}`} className="text-pen hover:underline">
                        Person
                      </Link>
                      .
                    </p>
                  )}
                </details>
              )}
            </li>
          ))}
          {invitations.map((i) => (
            <li key={i.id} className="flex flex-wrap items-start justify-between gap-3 py-4 text-sm first:pt-0">
              <div className="min-w-0">
                <p className="break-all font-medium text-ink">{i.email}</p>
                <p className="text-ink-muted">
                  Eingeladen{i.auditFromYear !== null && ` für ${yearSpan(i.auditFromYear, i.auditToYear)}`}, {i.expired ? "Link abgelaufen" : `Link gilt bis ${dateTime(i.expiresAt)}`}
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
      )}

      {open ? (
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
            <span className="text-xs text-ink-muted">Damit meldet sich die Person an. Es kann auch eine Adresse deiner Firma sein, die nur dafür da ist.</span>
          </label>
          <RightsFields name="pruefung" value={rights} onChange={setRights} today={today} fixedRole />
          <div className="flex flex-wrap gap-2">
            <Button type="submit" name="weg" value="link" variant="primary" disabled={pending}>
              Link zum Kopieren erstellen
            </Button>
            {mailReady && (
              <Button type="submit" name="weg" value="mail" variant="secondary" disabled={pending}>
                Per E-Mail einladen
              </Button>
            )}
            <Button variant="quiet" onClick={() => setOpen(false)}>
              Abbrechen
            </Button>
          </div>
        </form>
      ) : (
        <Button
          variant="secondary"
          onClick={() => {
            setNote(null);
            setLink(null);
            setOpen(true);
          }}
        >
          Prüferzugang einrichten
        </Button>
      )}
    </div>
  );
}
