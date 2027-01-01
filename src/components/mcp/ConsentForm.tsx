"use client";

/** Zustimmung: Wer fragt an, was darf er, wohin geht es zurueck. Nichts ist vorausgewaehlt ausser "Nur lesen". */
import { useState } from "react";
import { useConfirmed } from "@/components/auth/use-confirmed";
import { request as send } from "@/components/api-keys/request";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";

const CHOICES = [
  { key: "READ", label: "Nur lesen", hint: "Fragen beantworten, zum Beispiel: Welche Rechnungen sind überfällig?" },
  { key: "WRITE", label: "Lesen und schreiben", hint: "Auch Kunden, Entwürfe und Belege anlegen und ändern, Zahlungen erfassen und buchen. Nichts geht an Kunden raus." },
] as const;

interface Props {
  request: Record<string, string | undefined>;
  client: { name: string; host: string };
  redirectHost: string;
  loopback: boolean;
  orgName: string;
}

export function ConsentForm({ request, client, redirectHost, loopback, orgName }: Props) {
  const { confirmed, confirmDialog } = useConfirmed();
  const [access, setAccess] = useState<"READ" | "WRITE">("READ");
  const [irreversible, setIrreversible] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function decide(allow: boolean) {
    setBusy(true);
    setError(null);
    const decision = allow ? { allow, access, irreversible: access === "WRITE" && irreversible } : { allow };
    try {
      const res = await confirmed((confirm) => send<{ location: string }>("POST", "/api/settings/mcp/connect", { request, decision, confirm }));
      if (res.ok) {
        window.location.assign(res.data.location);
        return;
      }
      setError(res.error);
    } catch {
      setError("Keine Verbindung. Bitte noch einmal versuchen.");
    }
    setBusy(false);
  }

  return (
    <Card title={`${client.name} verbinden?`}>
      {confirmDialog}
      <div className="space-y-5">
        <p className="text-sm text-ink">
          <strong className="font-semibold">{client.name}</strong> von <strong className="font-semibold [overflow-wrap:anywhere]">{client.host}</strong> möchte auf die Daten von {orgName} zugreifen.
        </p>

        <fieldset className="space-y-2">
          <legend className="mb-2 text-sm font-medium text-ink-soft">Was darf der Assistent?</legend>
          {CHOICES.map((c) => (
            <label key={c.key} className={`flex cursor-pointer gap-3 rounded-lg border p-3 text-sm has-focus-visible:outline has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-pen ${access === c.key ? "border-pen bg-pen-wash" : "border-rule"}`}>
              <input type="radio" name="access" className="mt-0.5 h-4 w-4 shrink-0" checked={access === c.key} onChange={() => setAccess(c.key)} />
              <span>
                <span className="block font-medium text-ink">{c.label}</span>
                <span className="block text-ink-muted">{c.hint}</span>
              </span>
            </label>
          ))}
          {access === "WRITE" && (
            <label className="flex cursor-pointer gap-3 rounded-lg border border-rule p-3 text-sm has-focus-visible:outline has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-pen">
              <input type="checkbox" className="mt-0.5 h-4 w-4 shrink-0" checked={irreversible} onChange={(e) => setIrreversible(e.target.checked)} />
              <span>
                <span className="block font-medium text-ink">Auch festschreiben, stornieren und verschicken</span>
                <span className="block text-ink-muted">Das lässt sich nicht zurücknehmen. Ein Irrtum des Assistenten geht dann direkt an deine Kunden. Im Zweifel auslassen.</span>
              </span>
            </label>
          )}
        </fieldset>

        <ul className="list-disc space-y-1 pl-5 text-sm text-ink-muted">
          <li>Einstellungen, Benutzer und Schlüssel kann der Assistent nie ändern.</li>
          <li>Was er hier liest, geht an seinen Anbieter, auch Namen und Beträge deiner Kunden.</li>
          <li>Trennen kannst du jederzeit unter „API & Verbindungen“.</li>
        </ul>

        {loopback && (
          <p className="rounded-md bg-seal-tint/12 p-3 text-sm text-ink">
            Dieser Assistent läuft auf deinem eigenen Rechner. Stimm nur zu, wenn du das Verbinden dort gerade selbst gestartet hast.
          </p>
        )}
        {error && (
          <p role="alert" className="rounded-md bg-stamp-tint/12 p-3 text-sm text-stamp">
            {error}
          </p>
        )}

        <div>
          <div className="flex flex-wrap gap-2">
            <Button variant="primary" disabled={busy} onClick={() => void decide(true)}>
              {busy ? "Einen Moment…" : "Verbinden"}
            </Button>
            <Button variant="quiet" disabled={busy} onClick={() => void decide(false)}>
              Ablehnen
            </Button>
          </div>
          <p className="mt-3 text-xs text-ink-muted [overflow-wrap:anywhere]">Danach geht es zurück zu {redirectHost}.</p>
        </div>
      </div>
    </Card>
  );
}
