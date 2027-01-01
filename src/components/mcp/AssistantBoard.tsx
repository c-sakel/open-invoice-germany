"use client";

/** KI-Assistent verbinden in drei Schritten; darunter, was verbunden ist. */
import Link from "next/link";
import { useRef, useState, type ReactNode } from "react";
import { CopyBlock } from "@/components/api-keys/CopyBlock";
import { request } from "@/components/api-keys/request";
import { ActionNote } from "@/components/ui/ActionNote";
import { Button, buttonClass } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { chipClass } from "@/components/ui/chip";
import { ConfirmDialog, type ConfirmDialogHandle } from "@/components/ui/ConfirmDialog";
import { useAction } from "@/components/ui/use-action";
import { Chip, dateTime } from "@/components/users/user-ui";

export interface ConnectionRow {
  id: string;
  name: string;
  host: string;
  access: "READ" | "WRITE";
  irreversible: boolean;
  createdAt: string;
  lastUsedAt: string | null;
  connectedBy: string | null;
}

const PROGRAMS = [
  { key: "claude", label: "Claude" },
  { key: "chatgpt", label: "ChatGPT" },
  { key: "other", label: "Anderes Programm" },
] as const;
type Program = (typeof PROGRAMS)[number]["key"];

const External = ({ href, children }: { href: string; children: ReactNode }) => (
  <a href={href} target="_blank" rel="noreferrer" className="font-medium text-pen hover:underline">
    {children}
  </a>
);

const may = (c: ConnectionRow) => (c.access === "READ" ? "Nur lesen" : c.irreversible ? "Lesen, schreiben, festschreiben und verschicken" : "Lesen und schreiben");

function Step({ n, title, done, children }: { n: number; title: string; done?: boolean; children: ReactNode }) {
  return (
    <li className="flex gap-3.5">
      <span aria-hidden className={`mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-sm font-semibold ${done ? "bg-ledger-tint/12 text-ledger" : "bg-pen-wash text-pen"}`}>
        {done ? "✓" : n}
      </span>
      <div className="min-w-0 flex-1 space-y-3 pb-1">
        <h3 className="pt-1 text-[0.9375rem] font-semibold text-ink">{title}</h3>
        {children}
      </div>
    </li>
  );
}

function Guide({ program, address }: { program: Program; address: string }) {
  const list = "list-decimal space-y-1.5 pl-5 text-sm text-ink";
  if (program === "claude") {
    return (
      <ol className={list}>
        <li>
          Öffne in Claude die Seite <External href="https://claude.ai/customize/connectors">Connectors</External>.
        </li>
        <li>Klick auf „Add“ und dann „Add custom connector“.</li>
        <li>Füg die Adresse ein. Als Anmeldung bleibt „OAuth“ gewählt.</li>
        <li>Klick beim neuen Eintrag auf „Connect“.</li>
      </ol>
    );
  }
  if (program === "chatgpt") {
    return (
      <ol className={list}>
        <li>
          Öffne in ChatGPT im Browser die Seite <External href="https://chatgpt.com/plugins">Plugins</External>.
        </li>
        <li>Klick auf das Plus und dann „Add custom MCP server“.</li>
        <li>Gib einen Namen ein, zum Beispiel OpenInvoice, und füg die Adresse ein. Als Anmeldung wählst du „OAuth“.</li>
        <li>Bestätige den Hinweis, leg es an und installiere es.</li>
      </ol>
    );
  }
  return (
    <div className="space-y-3 text-sm text-ink">
      <p>Die meisten Programme brauchen nur die Adresse und melden sich dann selbst an. Für Claude Code auf deinem Rechner genügt dieser Befehl:</p>
      <CopyBlock label="Befehl für Claude Code" text={`claude mcp add --transport http openinvoice ${address}`} />
      <p>
        Kann sich ein Programm nicht selbst anmelden, gib ihm zusätzlich einen{" "}
        <Link href="/einstellungen/api" className="font-medium text-pen hover:underline">
          Schlüssel
        </Link>
        . Es schickt ihn so mit:
      </p>
      <CopyBlock label="Kopfzeile mit Schlüssel" text="Authorization: Bearer oig_dein-schluessel" />
    </div>
  );
}

export function AssistantBoard({ enabled, address, local, connections }: { enabled: boolean; address: string | null; local: boolean; connections: ConnectionRow[] }) {
  const { run, pending, note } = useAction();
  const [program, setProgram] = useState<Program>("claude");
  const [target, setTarget] = useState<ConnectionRow | null>(null);
  const endRef = useRef<ConfirmDialogHandle>(null);
  const offRef = useRef<ConfirmDialogHandle>(null);

  const toggle = (next: boolean) =>
    run(
      () => request("PUT", "/api/settings/mcp", { enabled: next }),
      (res) => {
        offRef.current?.close();
        if (res.ok) return next ? null : { ok: true, text: "Ausgeschaltet. Kein Assistent kommt mehr an deine Daten." };
      },
    );
  const end = (c: ConnectionRow) =>
    run(
      () => request("DELETE", `/api/settings/mcp/connections/${c.id}`),
      (res) => {
        endRef.current?.close();
        if (res.ok) return { ok: true, text: `${c.name} ist getrennt und kommt ab sofort nicht mehr an deine Daten.` };
      },
    );

  return (
    <div className="space-y-5">
      <ActionNote note={note} />

      {connections.length > 0 && (
        <Card title="Verbunden">
          <ul className="divide-y divide-rule" aria-label="Verbundene Assistenten">
            {connections.map((c) => (
              <li key={c.id} className="flex flex-wrap items-start justify-between gap-3 py-3 first:pt-0 last:pb-0">
                <div className="min-w-0 flex-1 basis-60 text-sm">
                  <p className="flex flex-wrap items-center gap-2">
                    <span className="font-semibold text-ink [overflow-wrap:anywhere]">{c.name}</span>
                    {!enabled ? <Chip tone="warn">Ruht</Chip> : c.irreversible && <Chip tone="warn">Darf verschicken</Chip>}
                  </p>
                  <p className="text-ink-soft">{may(c)}</p>
                  <p className="text-ink-muted [overflow-wrap:anywhere]">
                    {c.host}, {c.lastUsedAt ? `zuletzt ${dateTime(c.lastUsedAt)}` : `verbunden ${dateTime(c.createdAt)}, noch nicht benutzt`}
                    {c.connectedBy ? `, erlaubt von ${c.connectedBy}` : ""}
                  </p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <Link href={`/einstellungen/api/protokoll?key=${c.id}#liste`} className={buttonClass("secondary", "sm")} aria-label={`Was hat ${c.name} gemacht?`}>
                    Was hat er gemacht?
                  </Link>
                  <Button
                    size="sm"
                    variant="danger-quiet"
                    aria-label={`${c.name} trennen`}
                    onClick={() => {
                      setTarget(c);
                      endRef.current?.open();
                    }}
                  >
                    Trennen
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        </Card>
      )}

      <Card title={connections.length > 0 ? "Noch einen verbinden" : "In drei Schritten verbinden"}>
        <ol className="space-y-6">
          <Step n={1} title="Zugang einschalten" done={enabled}>
            <p className="text-sm text-ink-muted">
              Damit du etwas fragen kannst, liest der Assistent deine Daten, auch Namen und Beträge deiner Kunden. Sie gehen dafür an seinen Anbieter. Prüf vorher, ob du mit ihm einen Vertrag zur Auftragsverarbeitung brauchst.
            </p>
            {enabled ? (
              <Button size="sm" variant="secondary" disabled={pending} onClick={() => (connections.length > 0 ? offRef.current?.open() : toggle(false))}>
                Ausschalten
              </Button>
            ) : (
              <Button variant="primary" disabled={pending} onClick={() => toggle(true)}>
                {pending ? "Einen Moment…" : "Einschalten"}
              </Button>
            )}
          </Step>

          {enabled && (
            <>
              <Step n={2} title="Adresse im Assistenten eintragen">
                {address ? (
                  <>
                    <CopyBlock label="Adresse" text={address} />
                    {local && <p className="rounded-md bg-seal-tint/12 p-3 text-sm text-ink">Diese Adresse gibt es nur auf deinem Rechner. Claude und ChatGPT im Internet erreichen sie nicht.</p>}
                    <div role="radiogroup" aria-label="Womit verbinden?" className="flex flex-wrap gap-2">
                      {PROGRAMS.map((p) => (
                        <label key={p.key} className={`${chipClass(program === p.key)} cursor-pointer has-focus-visible:outline has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-pen`}>
                          <input type="radio" name="program" className="sr-only" checked={program === p.key} onChange={() => setProgram(p.key)} />
                          {p.label}
                        </label>
                      ))}
                    </div>
                    <Guide program={program} address={address} />
                  </>
                ) : (
                  <p className="rounded-md bg-seal-tint/12 p-3 text-sm text-ink">
                    Es fehlt noch die öffentliche Adresse dieser Installation. Wer sie betreibt, trägt sie als <code>APP_BASE_URL</code> ein, zum Beispiel https://rechnungen.beispiel.de, und startet sie neu.
                  </p>
                )}
              </Step>
              <Step n={3} title="Zustimmen">
                <p className="text-sm text-ink-muted">Du landest wieder hier und wählst, was der Assistent darf: nur lesen oder auch schreiben. Danach kannst du ihn zum Beispiel fragen: Welche Rechnungen sind überfällig?</p>
              </Step>
            </>
          )}
        </ol>
      </Card>

      <ConfirmDialog
        ref={endRef}
        title={`${target?.name ?? ""} trennen?`}
        message="Der Assistent kommt sofort nicht mehr an deine Daten. Du kannst ihn später neu verbinden."
        confirmLabel="Trennen"
        tone="danger"
        busy={pending}
        onConfirm={() => target && end(target)}
      />
      <ConfirmDialog ref={offRef} title="Zugang ausschalten?" message="Alle verbundenen Assistenten ruhen, bis du wieder einschaltest." confirmLabel="Ausschalten" tone="danger" busy={pending} onConfirm={() => toggle(false)} />
    </div>
  );
}
