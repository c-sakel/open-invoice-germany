"use client";

/** Ein Webhook: testen, pausieren, aendern, Geheimnis erneuern. */
import { useRef, useState } from "react";
import { request } from "@/components/api-keys/request";
import { SecretBox } from "@/components/api-keys/SecretBox";
import { ActionNote } from "@/components/ui/ActionNote";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { ConfirmDialog, type ConfirmDialogHandle } from "@/components/ui/ConfirmDialog";
import { useAction, type ActionNote as Note } from "@/components/ui/use-action";
import { webhookEventLabel } from "@/lib/webhook-labels";
import { WebhookFields, type WebhookDraft } from "./WebhookFields";

interface Attempt {
  outcome: string;
  status: number | null;
  error?: string;
}

/** Ergebnis einer Zustellung in einem Satz. */
function attemptNote(a: Attempt): Note {
  if (a.outcome === "delivered") return { ok: true, text: "Angekommen. Das andere Programm hat die Nachricht angenommen." };
  const reason = a.status ? `Das andere Programm hat mit Fehler ${a.status} geantwortet.` : "Das andere Programm war nicht erreichbar.";
  return { ok: false, text: `Nicht angekommen. ${reason}${a.outcome === "dead" ? "" : " Es folgen weitere Versuche."}` };
}

export function WebhookPanel({ id, url, events, active }: { id: string; url: string; events: string[]; active: boolean }) {
  const { run, pending, note, setNote } = useAction();
  const [draft, setDraft] = useState<WebhookDraft | null>(null);
  const [secret, setSecret] = useState<string | null>(null);
  const rotateRef = useRef<ConfirmDialogHandle>(null);
  const path = `/api/webhooks/${id}`;

  const save = (d: WebhookDraft) => {
    if (d.events.length === 0) return setNote({ ok: false, text: "Bitte mindestens ein Ereignis auswählen." });
    run(
      () => request("PATCH", path, { url: d.url.trim(), events: d.events }),
      (res) => {
        if (!res.ok) return;
        setDraft(null);
        return { ok: true, text: "Gespeichert." };
      },
    );
  };

  return (
    <div className="space-y-5">
      <ActionNote note={note} />
      {secret && <SecretBox title="Neues Geheimnis" secret={secret} text="Trag es jetzt im anderen Programm ein. Das alte gilt ab sofort nicht mehr." onDone={() => setSecret(null)} />}
      <Card>
        {draft ? (
          <form
            className="space-y-5"
            onSubmit={(e) => {
              e.preventDefault();
              save(draft);
            }}
          >
            <WebhookFields value={draft} onChange={setDraft} />
            <div className="flex flex-wrap gap-2">
              <Button type="submit" variant="primary" disabled={pending}>
                {pending ? "Wird gespeichert…" : "Speichern"}
              </Button>
              <Button variant="quiet" onClick={() => setDraft(null)}>
                Abbrechen
              </Button>
            </div>
          </form>
        ) : (
          <div className="space-y-4">
            <p className="text-sm text-ink-soft">Meldet: {events.map(webhookEventLabel).join(", ")}</p>
            <div className="flex flex-wrap gap-2">
              <Button
                variant="primary"
                disabled={pending}
                onClick={() =>
                  run(
                    () => request<{ attempt: Attempt }>("POST", `${path}/test`),
                    (res) => (res.ok ? attemptNote(res.data.attempt) : undefined),
                  )
                }
              >
                {pending ? "Läuft…" : "Test senden"}
              </Button>
              <Button variant="secondary" disabled={pending} onClick={() => setDraft({ url, events })}>
                Ändern
              </Button>
              <Button
                variant="secondary"
                disabled={pending}
                onClick={() =>
                  run(
                    () => request("PATCH", path, { active: !active }),
                    (res) => (res.ok ? { ok: true, text: active ? "Pausiert. Neue Ereignisse werden nicht mehr gemeldet." : "Wieder aktiv." } : undefined),
                  )
                }
              >
                {active ? "Pausieren" : "Einschalten"}
              </Button>
              <Button variant="quiet" disabled={pending} onClick={() => rotateRef.current?.open()}>
                Geheimnis erneuern
              </Button>
            </div>
          </div>
        )}
      </Card>
      <ConfirmDialog
        ref={rotateRef}
        title="Geheimnis erneuern?"
        message="Das alte Geheimnis gilt ab sofort nicht mehr. Bis du das neue im anderen Programm eingetragen hast, kann es Nachrichten ablehnen."
        confirmLabel="Erneuern"
        busy={pending}
        onConfirm={() =>
          run(
            () => request<{ endpoint: { secret?: string } }>("PATCH", path, { rotateSecret: true }),
            (res) => {
              rotateRef.current?.close();
              if (res.ok) setSecret(res.data.endpoint.secret ?? null);
            },
          )
        }
      />
    </div>
  );
}

/** Dieselbe Nachricht noch einmal schicken; es entsteht eine neue Zeile in der Liste. */
export function ResendButton({ endpointId, deliveryId }: { endpointId: string; deliveryId: string }) {
  const { run, pending, note } = useAction();
  return (
    <div className="space-y-3">
      <Button
        size="sm"
        variant="secondary"
        disabled={pending}
        onClick={() =>
          run(
            () => request<{ attempt: Attempt }>("POST", `/api/webhooks/${endpointId}/deliveries/${deliveryId}/replay`),
            (res) => (res.ok ? attemptNote(res.data.attempt) : undefined),
          )
        }
      >
        {pending ? "Wird gesendet…" : "Noch einmal senden"}
      </Button>
      <ActionNote note={note} />
    </div>
  );
}
