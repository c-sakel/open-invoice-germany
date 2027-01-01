"use client";

import { useState } from "react";
import { recordRestoreTestAction } from "@/app/actions/audit-controls";
import { inputCls } from "@/components/forms/fields";
import { ActionNote } from "@/components/ui/ActionNote";
import { Button } from "@/components/ui/Button";
import { useAction } from "@/components/ui/use-action";

/** Probe der Ruecksicherung eintragen: Tag, Ergebnis, Bemerkung. */
export function RestoreTestForm({ today }: { today: string }) {
  const { run, pending, note } = useAction();
  const [open, setOpen] = useState(false);
  const [day, setDay] = useState(today);
  const [ok, setOk] = useState(true);
  const [text, setText] = useState("");
  return (
    <div className="space-y-3">
      <ActionNote note={note} />
      {!open ? (
        <Button variant="secondary" size="sm" onClick={() => setOpen(true)}>
          Probe eintragen
        </Button>
      ) : (
        <form
          className="space-y-3 rounded-[var(--radius-control)] bg-well p-3 sm:p-4"
          onSubmit={(e) => {
            e.preventDefault();
            run(
              () => recordRestoreTestAction({ testedOn: day, ok, ...(text.trim() ? { note: text.trim() } : {}) }),
              (r) => {
                if (r.ok) {
                  setOpen(false);
                  setText("");
                }
              },
            );
          }}
        >
          <div className="flex flex-wrap gap-3">
            <label className="flex flex-col gap-1 text-sm">
              <span className="font-medium text-ink-soft">Tag der Probe</span>
              <input type="date" required max={today} value={day} onChange={(e) => setDay(e.target.value)} className={inputCls} />
            </label>
            <label className="flex flex-col gap-1 text-sm">
              <span className="font-medium text-ink-soft">Ergebnis</span>
              <select value={ok ? "ja" : "nein"} onChange={(e) => setOk(e.target.value === "ja")} className={inputCls}>
                <option value="ja">Hat geklappt</option>
                <option value="nein">Hat nicht geklappt</option>
              </select>
            </label>
          </div>
          <label className="flex flex-col gap-1 text-sm">
            <span className="font-medium text-ink-soft">Bemerkung (freiwillig)</span>
            <input value={text} maxLength={500} onChange={(e) => setText(e.target.value)} placeholder="z. B. Sicherung vom Vortag auf den Testrechner gespielt" className={inputCls} />
          </label>
          <p className="text-sm text-ink-muted">Der Eintrag lässt sich später nicht mehr ändern.</p>
          <div className="flex flex-wrap gap-2">
            <Button type="submit" variant="primary" disabled={pending}>
              {pending ? "Speichert …" : "Eintragen"}
            </Button>
            <Button type="button" variant="quiet" disabled={pending} onClick={() => setOpen(false)}>
              Abbrechen
            </Button>
          </div>
        </form>
      )}
    </div>
  );
}
