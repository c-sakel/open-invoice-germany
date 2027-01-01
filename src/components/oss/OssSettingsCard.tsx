"use client";

import Link from "next/link";
import { useState } from "react";
import { saveOssSettingsAction } from "@/app/actions/oss";
import { useRole } from "@/components/auth/RoleProvider";
import { inputCls } from "@/components/forms/fields";
import { ActionNote } from "@/components/ui/ActionNote";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { useAction } from "@/components/ui/use-action";
import { OSS_FIRST_DAY } from "@/schemas/oss";
import type { OssKind } from "@/domain/oss/classify";

interface Props {
  /** Erster Tag im One-Stop-Shop (`JJJJ-MM-TT`) oder leer. */
  since: string;
  defaultKind: OssKind;
  /** Es gibt schon eine abgegebene Meldung: Das Datum steht fest. */
  locked: boolean;
}

const KINDS: readonly { value: OssKind; label: string; hint: string }[] = [
  { value: "SERVICE", label: "Überwiegend Dienstleistungen", hint: "zum Beispiel Hosting, Software oder Downloads" },
  { value: "GOODS", label: "Überwiegend Waren", hint: "die du aus Deutschland verschickst" },
];

/** Einstellung „Ich nutze den One-Stop-Shop seit …“ (nur Inhaber). */
export function OssSettingsCard({ since, defaultKind, locked }: Props) {
  const owner = useRole() === "INHABER";
  const [day, setDay] = useState(since);
  const [kind, setKind] = useState<OssKind>(defaultKind);
  const { run, pending, note } = useAction();
  const off = pending || !owner;
  return (
    <div id="oss" className="max-w-3xl scroll-mt-24">
      <Card title="Verkauf an Privatkunden in der EU (One-Stop-Shop)">
        <form
          className="space-y-4 text-sm"
          onSubmit={(e) => {
            e.preventDefault();
            run(() => saveOssSettingsAction({ since: day === "" ? null : day, defaultKind: kind }));
          }}
        >
          <p className="text-ink-soft">
            Schreibst du Privatkunden in anderen EU-Ländern die Steuer ihres Landes auf die Rechnung? Dann meldest du sie gesammelt über den One-Stop-Shop (OSS). Trage ein, seit wann du angemeldet bist. Ab diesem Tag bucht das
            Programm diese Steuer getrennt und bereitet deine Meldung je Quartal vor.
          </p>
          <label className="flex max-w-xs flex-col gap-1">
            <span className="font-medium text-ink-soft">Ich nutze den One-Stop-Shop seit</span>
            <input type="date" className={inputCls} value={day} min={OSS_FIRST_DAY} disabled={off || locked} onChange={(e) => setDay(e.target.value)} />
            <span className="text-xs text-ink-muted">{locked ? "Du hast schon eine Meldung als abgegeben markiert. Das Datum steht deshalb fest." : "Leer lassen, wenn du nicht angemeldet bist."}</span>
          </label>
          <fieldset disabled={off} className="space-y-2">
            <legend className="font-medium text-ink-soft">Was verkaufst du dorthin?</legend>
            {KINDS.map((k) => (
              <label key={k.value} className="flex min-h-10 items-start gap-2">
                <input type="radio" name="ossDefaultKind" className="mt-1" checked={kind === k.value} onChange={() => setKind(k.value)} />
                <span>
                  {k.label}
                  <span className="block text-xs text-ink-muted">{k.hint}</span>
                </span>
              </label>
            ))}
            <p className="text-xs text-ink-muted">Gilt für alle Rechnungen, bei denen die Art nicht an der Position steht.</p>
          </fieldset>
          <p className="text-xs text-ink-muted">
            Die Steuersätze der Länder gibst du unter{" "}
            <Link href="/einstellungen/belege" className="font-medium text-pen hover:underline">
              Belege
            </Link>{" "}
            frei. Bereits gebuchte Rechnungen ändern sich nicht.
          </p>
          <ActionNote note={note} />
          {owner ? (
            <Button variant="primary" type="submit" disabled={pending}>
              Speichern
            </Button>
          ) : (
            <p className="text-ink-muted">Das kann nur der Inhaber ändern.</p>
          )}
        </form>
      </Card>
    </div>
  );
}
