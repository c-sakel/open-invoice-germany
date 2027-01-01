"use client";

/** Webhooks: anlegen und Uebersicht. Aendern, testen und Zustellungen stehen je Webhook (WebhookPanel). */
import Link from "next/link";
import { useState } from "react";
import { request } from "@/components/api-keys/request";
import { SecretBox } from "@/components/api-keys/SecretBox";
import { ActionNote } from "@/components/ui/ActionNote";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { EmptyState } from "@/components/ui/EmptyState";
import { useAction } from "@/components/ui/use-action";
import { Chip, dateTime } from "@/components/users/user-ui";
import { DELIVERY_STATES, webhookEventLabel } from "@/lib/webhook-labels";
import { WebhookFields, type WebhookDraft } from "./WebhookFields";

export interface WebhookRow {
  id: string;
  url: string;
  events: string[];
  active: boolean;
  last: { status: string; at: string } | null;
}

const NEW: WebhookDraft = { url: "", events: [] };

export function WebhooksBoard({ rows }: { rows: WebhookRow[] }) {
  const { run, pending, note, setNote } = useAction();
  const [creating, setCreating] = useState(false);
  const [draft, setDraft] = useState(NEW);
  const [secret, setSecret] = useState<string | null>(null);

  const create = () => {
    if (draft.events.length === 0) return setNote({ ok: false, text: "Bitte mindestens ein Ereignis auswählen." });
    run(
      () => request<{ endpoint: { secret: string } }>("POST", "/api/webhooks", { url: draft.url.trim(), events: draft.events }),
      (res) => {
        if (!res.ok) return;
        setSecret(res.data.endpoint.secret);
        setCreating(false);
        setDraft(NEW);
      },
    );
  };

  return (
    <div className="space-y-5">
      <ActionNote note={note} />
      {secret && <SecretBox title="Geheimnis zum Prüfen der Unterschrift" secret={secret} text="Jede Nachricht ist damit unterschrieben (HMAC-SHA256). Trag es im anderen Programm ein, damit es echte Nachrichten erkennt." onDone={() => setSecret(null)} />}
      {creating ? (
        <Card title="Neuer Webhook">
          <form
            className="space-y-5"
            onSubmit={(e) => {
              e.preventDefault();
              create();
            }}
          >
            <WebhookFields value={draft} onChange={setDraft} />
            <div className="flex flex-wrap gap-2">
              <Button type="submit" variant="primary" disabled={pending}>
                {pending ? "Wird angelegt…" : "Webhook anlegen"}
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
          Neuer Webhook
        </Button>
      )}
      {rows.length === 0 ? (
        <EmptyState text="Noch kein Webhook. Du brauchst erst einen, wenn ein anderes Programm sofort Bescheid bekommen soll." />
      ) : (
        <ul className="space-y-3" aria-label="Webhooks">
          {rows.map((w) => (
            <li key={w.id} className="card p-4 sm:p-5">
              <p className="flex flex-wrap items-center gap-2">
                <Link href={`/einstellungen/api/webhooks/${w.id}`} className="font-semibold text-ink [overflow-wrap:anywhere] hover:text-pen">
                  {w.url}
                </Link>
                {w.active ? <Chip tone="good">Aktiv</Chip> : <Chip tone="plain">Pausiert</Chip>}
              </p>
              <p className="mt-1 text-sm text-ink-soft">{w.events.map(webhookEventLabel).join(", ")}</p>
              <p className="mt-2 flex flex-wrap items-center gap-2 text-sm text-ink-muted">
                {w.last ? (
                  <>
                    Letzte Zustellung {dateTime(w.last.at)}
                    <Chip tone={DELIVERY_STATES[w.last.status]?.tone ?? "plain"}>{DELIVERY_STATES[w.last.status]?.label ?? w.last.status}</Chip>
                  </>
                ) : (
                  "Noch nichts zugestellt"
                )}
              </p>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
