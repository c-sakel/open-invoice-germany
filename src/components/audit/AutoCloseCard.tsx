"use client";

import { setAutoCloseAction } from "@/app/actions/audit-controls";
import { ActionNote } from "@/components/ui/ActionNote";
import { Card } from "@/components/ui/Card";
import { useAction } from "@/components/ui/use-action";

/** Einstellung: vergangene Monate von selbst abschliessen (Standard aus). */
export function AutoCloseCard({ enabled }: { enabled: boolean }) {
  const { run, pending, note } = useAction();
  return (
    <div id="monate-abschliessen" className="scroll-mt-24">
      <Card title="Monate abschließen">
        <div className="space-y-3">
          <ActionNote note={note} />
          <label className="flex min-h-8 items-center gap-2 text-sm">
            <input type="checkbox" role="switch" className="h-4 w-4" checked={enabled} disabled={pending} onChange={(e) => run(() => setAutoCloseAction({ enabled: e.target.checked }))} />
            <span className="font-medium">Vergangene Monate von selbst abschließen</span>
          </label>
          <p className="max-w-3xl text-sm text-ink-soft">
            Der Januar wird dann Ende Februar abgeschlossen. Eine Woche vorher bekommst du einen Hinweis. Ist in dem Monat noch etwas offen, bleibt er offen, und du erfährst, was fehlt. Einen abgeschlossenen Monat kannst du mit Begründung wieder öffnen.
          </p>
        </div>
      </Card>
    </div>
  );
}
