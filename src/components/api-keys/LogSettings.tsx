"use client";

/** Protokoll an oder aus, Inhalte mitschreiben, Aufbewahrung, leeren. */
import { useRef, useState } from "react";
import { inputCls } from "@/components/forms/fields";
import { ActionNote } from "@/components/ui/ActionNote";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { ConfirmDialog, type ConfirmDialogHandle } from "@/components/ui/ConfirmDialog";
import { useAction } from "@/components/ui/use-action";
import type { ApiSettingsInput } from "@/schemas/api-log";
import { request } from "./request";

const URL = "/api/settings/api-log";
const DAYS = [7, 14, 30, 60, 90];

export function LogSettings({ initial }: { initial: ApiSettingsInput }) {
  const { run, pending, note } = useAction();
  const [value, setValue] = useState(initial);
  const clearRef = useRef<ConfirmDialogHandle>(null);
  const save = (next: ApiSettingsInput, message: string) => {
    setValue(next);
    run(
      () => request<{ settings: ApiSettingsInput }>("PUT", URL, next),
      (res) => {
        if (!res.ok) {
          setValue(value);
          return;
        }
        setValue(res.data.settings);
        return { ok: true, text: message };
      },
    );
  };
  return (
    <Card title="Was wird festgehalten?">
      <div className="space-y-4">
        <ActionNote note={note} />
        <label className="flex gap-3 text-sm">
          <input
            type="checkbox"
            className="mt-0.5 h-4 w-4"
            checked={value.logRequests}
            disabled={pending}
            onChange={(e) => save({ ...value, logRequests: e.target.checked, logBodies: e.target.checked && value.logBodies }, e.target.checked ? "Das Protokoll läuft." : "Das Protokoll ist aus. Vorhandene Einträge bleiben, bis sie ablaufen.")}
          />
          <span>
            <span className="block font-medium text-ink">Anfragen protokollieren</span>
            <span className="block text-ink-muted">Zeit, Adresse, Ergebnis, Dauer, Schlüssel und IP-Adresse. Aufrufe des KI-Assistenten stehen immer im Protokoll.</span>
          </span>
        </label>
        <label className="flex gap-3 text-sm">
          <input type="checkbox" className="mt-0.5 h-4 w-4" checked={value.logBodies} disabled={pending || !value.logRequests} onChange={(e) => save({ ...value, logBodies: e.target.checked }, e.target.checked ? "Inhalte werden jetzt mitgeschrieben." : "Inhalte werden nicht mehr mitgeschrieben.")} />
          <span>
            <span className="block font-medium text-ink">Auch Inhalte mitschreiben</span>
            <span className="block text-ink-muted">Hilft bei der Fehlersuche. Gesendete Daten, bei Fehlern auch die Antwort, gekürzt auf 2 KB. Passwörter, Schlüssel, Bankdaten und E-Mail-Adressen werden vorher geschwärzt, Namen und Beträge nicht.</span>
          </span>
        </label>
        <div className="flex flex-wrap items-end gap-3">
          <label className="flex flex-col gap-1 text-sm">
            <span className="font-medium text-ink-soft">Aufbewahren</span>
            <select className={inputCls} value={value.retentionDays} disabled={pending} onChange={(e) => save({ ...value, retentionDays: Number(e.target.value) }, "Gespeichert. Ältere Einträge löscht der nächste nächtliche Lauf.")}>
              {[...new Set([...DAYS, value.retentionDays])].sort((a, b) => a - b).map((d) => (
                <option key={d} value={d}>
                  {d} Tage
                </option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-sm">
            <span className="font-medium text-ink-soft">Höchstens</span>
            <select className={inputCls} value={value.maxRows} disabled={pending} onChange={(e) => save({ ...value, maxRows: Number(e.target.value) }, "Gespeichert.")}>
              {[...new Set([1000, 2000, 5000, 10000, 20000, value.maxRows])].sort((a, b) => a - b).map((n) => (
                <option key={n} value={n}>
                  {n.toLocaleString("de-DE")} Einträge
                </option>
              ))}
            </select>
          </label>
          <Button variant="danger-quiet" disabled={pending} onClick={() => clearRef.current?.open()}>
            Protokoll leeren
          </Button>
        </div>
      </div>
      <ConfirmDialog
        ref={clearRef}
        title="Protokoll leeren?"
        message="Alle Einträge werden gelöscht, auch die des KI-Assistenten. Das lässt sich nicht rückgängig machen."
        confirmLabel="Leeren"
        tone="danger"
        busy={pending}
        onConfirm={() =>
          run(
            () => request<{ deleted: number }>("DELETE", URL),
            (res) => {
              clearRef.current?.close();
              if (res.ok) return { ok: true, text: "Das Protokoll ist leer." };
            },
          )
        }
      />
    </Card>
  );
}
