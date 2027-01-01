"use client";

/** API-Schluessel: anlegen, aendern, erneuern, widerrufen. Der Schluessel selbst steht nur direkt nach dem Anlegen oder Erneuern da. */
import { useRef, useState } from "react";
import { useConfirmed } from "@/components/auth/use-confirmed";
import { ActionNote } from "@/components/ui/ActionNote";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { chipClass } from "@/components/ui/chip";
import { ConfirmDialog, type ConfirmDialogHandle } from "@/components/ui/ConfirmDialog";
import { EmptyState } from "@/components/ui/EmptyState";
import { useAction } from "@/components/ui/use-action";
import { Chip, dateTime } from "@/components/users/user-ui";
import { AREAS, AREA_LABELS, type AreaRights } from "@/lib/auth/areas";
import { berlinDateKey, berlinDayEnd } from "@/lib/berlin-time";
import type { ApiKeyScope } from "@/schemas/api-key";
import { KeyFields, NEW_KEY, scopesLabel, type KeyDraft } from "./KeyFields";
import { request } from "./request";
import { SecretBox } from "./SecretBox";

export interface KeyRow {
  id: string;
  name: string;
  prefix: string;
  scopes: ApiKeyScope[];
  rights: AreaRights | null;
  allowedIps: string[] | null;
  lastUsedAt: string | null;
  lastUsedIp: string | null;
  expiresAt: string | null;
  revokedAt: string | null;
  createdAt: string;
  /** Es gibt schon einen Nachfolger; dieser hier laeuft in der Uebergangszeit aus. */
  replaced: boolean;
}

const DAY_MS = 86_400_000;
const GRACE = [
  { hours: 24, label: "1 Tag" },
  { hours: 168, label: "7 Tage" },
  { hours: 720, label: "30 Tage" },
  { hours: 0, label: "Gar nicht" },
] as const;

function toBody(d: KeyDraft) {
  return {
    name: d.name.trim(),
    scopes: d.scopes,
    rights: d.rights,
    allowedIps: d.ips.split(/[\s,;]+/).filter(Boolean),
    expiresAt: d.until ? berlinDayEnd(new Date(`${d.until}T00:00:00Z`)).toISOString() : null,
  };
}

const toDraft = (k: KeyRow): KeyDraft => ({ name: k.name, scopes: k.scopes, rights: k.rights, ips: (k.allowedIps ?? []).join("\n"), until: k.expiresAt ? berlinDateKey(new Date(k.expiresAt)) : "" });

const isOver = (k: KeyRow, now: number) => k.revokedAt !== null || (k.expiresAt !== null && Date.parse(k.expiresAt) < now);

function KeyState({ k, now }: { k: KeyRow; now: number }) {
  if (k.revokedAt) return <Chip tone="bad">Widerrufen</Chip>;
  if (isOver(k, now)) return <Chip tone="bad">Abgelaufen</Chip>;
  if (k.replaced) return <Chip tone="warn">{`Ersetzt, gilt noch bis ${dateTime(k.expiresAt!)}`}</Chip>;
  if (k.expiresAt && Date.parse(k.expiresAt) - now < 14 * DAY_MS) return <Chip tone="warn">Läuft bald ab</Chip>;
  return <Chip tone="good">Aktiv</Chip>;
}

function areasText(rights: AreaRights | null): string {
  if (!rights) return "Alle Bereiche";
  return AREAS.filter((a) => rights[a] !== "NONE").map((a) => `${AREA_LABELS[a]}${rights[a] === "READ" ? " (ansehen)" : ""}`).join(", ");
}

export function KeysBoard({ keys, today, ownIp, now }: { keys: KeyRow[]; today: string; ownIp: string | null; now: number }) {
  const { run, pending, note, setNote } = useAction();
  const { confirmed, confirmDialog } = useConfirmed();
  const [creating, setCreating] = useState(false);
  const [draft, setDraft] = useState<KeyDraft>(NEW_KEY);
  const [edit, setEdit] = useState<{ id: string; draft: KeyDraft } | null>(null);
  const [fresh, setFresh] = useState<{ token: string; name: string; text: string } | null>(null);
  const [target, setTarget] = useState<KeyRow | null>(null);
  const [grace, setGrace] = useState<number>(24);
  const [showOld, setShowOld] = useState(false);
  const rotateRef = useRef<ConfirmDialogHandle>(null);
  const revokeRef = useRef<ConfirmDialogHandle>(null);

  const active = keys.filter((k) => !isOver(k, now));
  const old = keys.filter((k) => isOver(k, now));

  const create = () =>
    run(
      () => confirmed((confirm) => request<{ key: { token: string; name: string } }>("POST", "/api/api-keys", { ...toBody(draft), confirm })),
      (res) => {
        if (!res.ok) return;
        setFresh({ token: res.data.key.token, name: res.data.key.name, text: "Trag ihn jetzt in dem anderen Programm ein." });
        setCreating(false);
        setDraft(NEW_KEY);
      },
    );

  const save = (k: KeyRow, d: KeyDraft) => {
    const body = toBody(d);
    // Unveraendertes Datum nicht mitschicken, sonst rueckt ein Ablauf mit Uhrzeit auf das Tagesende.
    const sameDay = d.until === toDraft(k).until;
    run(
      () => confirmed((confirm) => request("PATCH", `/api/api-keys/${k.id}`, { ...body, ...(sameDay ? { expiresAt: undefined } : {}), confirm })),
      (res) => {
        if (!res.ok) return;
        setEdit(null);
        return { ok: true, text: `„${body.name}“ ist gespeichert.` };
      },
    );
  };

  const rotate = (k: KeyRow) =>
    run(
      () => confirmed((confirm) => request<{ key: { token: string; name: string }; oldValidUntil: string | null }>("POST", `/api/api-keys/${k.id}/rotate`, { graceHours: grace, confirm })),
      (res) => {
        rotateRef.current?.close();
        if (!res.ok) return;
        const until = res.data.oldValidUntil;
        setFresh({ token: res.data.key.token, name: res.data.key.name, text: until ? `Trag ihn in dem anderen Programm ein. Der alte Schlüssel gilt noch bis ${dateTime(until)}.` : "Trag ihn jetzt in dem anderen Programm ein. Der alte Schlüssel gilt ab sofort nicht mehr." });
      },
    );

  const revoke = (k: KeyRow) =>
    run(
      () => request("DELETE", `/api/api-keys/${k.id}`),
      (res) => {
        revokeRef.current?.close();
        if (res.ok) return { ok: true, text: `„${k.name}“ ist widerrufen und gilt ab sofort nicht mehr.` };
      },
    );

  return (
    <div className="space-y-5">
      <ActionNote note={note} />
      {confirmDialog}
      {fresh && <SecretBox title={`Schlüssel für „${fresh.name}“`} secret={fresh.token} text={fresh.text} onDone={() => setFresh(null)} />}

      {creating ? (
        <Card title="Neuer Schlüssel">
          <form
            className="space-y-5"
            onSubmit={(e) => {
              e.preventDefault();
              create();
            }}
          >
            <KeyFields id="neu" value={draft} onChange={setDraft} today={today} ownIp={ownIp} />
            <div className="flex flex-wrap gap-2">
              <Button type="submit" variant="primary" disabled={pending}>
                {pending ? "Wird angelegt…" : "Schlüssel anlegen"}
              </Button>
              <Button variant="quiet" onClick={() => setCreating(false)}>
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
            setCreating(true);
          }}
        >
          Neuer Schlüssel
        </Button>
      )}

      {active.length === 0 ? (
        <EmptyState text="Noch kein Schlüssel. Du brauchst erst einen, wenn ein anderes Programm auf deine Daten zugreifen soll." />
      ) : (
        <ul className="space-y-3" aria-label="API-Schlüssel">
          {active.map((k) => (
            <li key={k.id} className="card p-4 sm:p-5">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0 flex-1 basis-64">
                  <p className="flex flex-wrap items-center gap-2">
                    <span className="font-semibold text-ink [overflow-wrap:anywhere]">{k.name}</span>
                    <KeyState k={k} now={now} />
                  </p>
                  <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
                    <dt className="text-ink-muted">Darf</dt>
                    <dd className="text-ink">{scopesLabel(k.scopes)}</dd>
                    <dt className="text-ink-muted">Bereiche</dt>
                    <dd className="text-ink">{areasText(k.rights)}</dd>
                    <dt className="text-ink-muted">Zuletzt</dt>
                    <dd className="text-ink">{k.lastUsedAt ? `${dateTime(k.lastUsedAt)}${k.lastUsedIp ? ` von ${k.lastUsedIp}` : ""}` : "Noch nie benutzt"}</dd>
                    {k.expiresAt && !k.replaced && (
                      <>
                        <dt className="text-ink-muted">Gilt bis</dt>
                        <dd className="text-ink">{dateTime(k.expiresAt)}</dd>
                      </>
                    )}
                    {k.allowedIps && (
                      <>
                        <dt className="text-ink-muted">Nur von</dt>
                        <dd className="text-ink [overflow-wrap:anywhere]">{k.allowedIps.join(", ")}</dd>
                      </>
                    )}
                    <dt className="text-ink-muted">Beginnt mit</dt>
                    <dd className="font-mono text-[0.8125rem] text-ink">oig_{k.prefix}…</dd>
                  </dl>
                </div>
                {edit?.id !== k.id && (
                  <div className="flex flex-wrap gap-2">
                    {!k.replaced && (
                      <>
                        <Button size="sm" variant="secondary" aria-label={`${k.name} ändern`} onClick={() => setEdit({ id: k.id, draft: toDraft(k) })}>
                          Ändern
                        </Button>
                        <Button
                          size="sm"
                          variant="secondary"
                          aria-label={`${k.name} erneuern`}
                          onClick={() => {
                            setTarget(k);
                            setGrace(24);
                            rotateRef.current?.open();
                          }}
                        >
                          Erneuern
                        </Button>
                      </>
                    )}
                    <Button
                      size="sm"
                      variant="danger-quiet"
                      aria-label={`${k.name} widerrufen`}
                      onClick={() => {
                        setTarget(k);
                        revokeRef.current?.open();
                      }}
                    >
                      Widerrufen
                    </Button>
                  </div>
                )}
              </div>
              {edit?.id === k.id && (
                <form
                  className="mt-5 space-y-5 border-t border-rule pt-5"
                  onSubmit={(e) => {
                    e.preventDefault();
                    save(k, edit.draft);
                  }}
                >
                  <KeyFields id={k.id} value={edit.draft} onChange={(d) => setEdit({ id: k.id, draft: d })} today={today} ownIp={ownIp} />
                  <div className="flex flex-wrap gap-2">
                    <Button type="submit" variant="primary" disabled={pending}>
                      {pending ? "Wird gespeichert…" : "Speichern"}
                    </Button>
                    <Button variant="quiet" onClick={() => setEdit(null)}>
                      Abbrechen
                    </Button>
                  </div>
                </form>
              )}
            </li>
          ))}
        </ul>
      )}

      {old.length > 0 && (
        <div>
          <Button size="sm" variant="quiet" aria-expanded={showOld} onClick={() => setShowOld((v) => !v)}>
            {showOld ? "Alte Schlüssel ausblenden" : `Alte Schlüssel anzeigen (${old.length})`}
          </Button>
          {showOld && (
            <ul className="mt-2 divide-y divide-rule text-sm">
              {old.map((k) => (
                <li key={k.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2">
                  <span className="font-medium text-ink [overflow-wrap:anywhere]">{k.name}</span>
                  <KeyState k={k} now={now} />
                  <span className="text-ink-muted">{k.lastUsedAt ? `Zuletzt benutzt ${dateTime(k.lastUsedAt)}` : "Nie benutzt"}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      <ConfirmDialog
        ref={rotateRef}
        size="md"
        title={`„${target?.name ?? ""}“ erneuern`}
        message={
          <div className="space-y-3">
            <p>Du bekommst einen neuen Schlüssel mit denselben Rechten. Wie lange soll der alte noch gelten, bis du den neuen eingetragen hast?</p>
            <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Alter Schlüssel gilt noch">
              {GRACE.map((g) => (
                <label key={g.hours} className={`${chipClass(grace === g.hours)} cursor-pointer has-focus-visible:outline has-focus-visible:outline-2 has-focus-visible:outline-pen`}>
                  <input type="radio" name="uebergang" className="sr-only" checked={grace === g.hours} onChange={() => setGrace(g.hours)} />
                  {g.label}
                </label>
              ))}
            </div>
            {grace === 0 && <p className="text-stamp">Das andere Programm kommt dann erst wieder an die Daten, wenn du den neuen Schlüssel eingetragen hast.</p>}
          </div>
        }
        confirmLabel="Neuen Schlüssel erstellen"
        busy={pending}
        onConfirm={() => target && rotate(target)}
      />
      <ConfirmDialog
        ref={revokeRef}
        title={`„${target?.name ?? ""}“ widerrufen?`}
        message="Das Programm, das diesen Schlüssel benutzt, kommt ab sofort nicht mehr an deine Daten. Das lässt sich nicht rückgängig machen."
        confirmLabel="Widerrufen"
        tone="danger"
        busy={pending}
        onConfirm={() => target && revoke(target)}
      />
    </div>
  );
}
