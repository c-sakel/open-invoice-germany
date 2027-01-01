"use client";

import { useRef } from "react";
import { pauseExternalArchiveAction, removeExternalArchiveAction, restoreExternalArchiveAction, retryExternalArchiveAction, runExternalArchiveAction, testExternalArchiveAction } from "@/app/actions/external-archive";
import { ActionNote } from "@/components/ui/ActionNote";
import { Button } from "@/components/ui/Button";
import { ConfirmDialog, type ConfirmDialogHandle } from "@/components/ui/ConfirmDialog";
import { useAction } from "@/components/ui/use-action";

/** Jetzt kopieren oder weiterlaufen lassen. */
export function ArchiveRunButton({ paused }: { paused: boolean }) {
  const { run, pending, note } = useAction();
  return (
    <div className="space-y-3">
      <ActionNote note={note} />
      <Button variant={paused ? "primary" : "secondary"} size="sm" disabled={pending} onClick={() => run(() => (paused ? pauseExternalArchiveAction(false) : runExternalArchiveAction()))}>
        {paused ? "Weiter kopieren" : pending ? "Kopiert …" : "Jetzt kopieren"}
      </Button>
    </div>
  );
}

export function ArchiveRetryButton() {
  const { run, pending, note } = useAction();
  return (
    <div className="space-y-3">
      <ActionNote note={note} />
      <Button variant="primary" size="sm" disabled={pending} onClick={() => run(() => retryExternalArchiveAction())}>
        {pending ? "Kopiert …" : "Noch einmal kopieren"}
      </Button>
    </div>
  );
}

export function ArchiveRestoreButton() {
  const { run, pending, note } = useAction();
  return (
    <div className="space-y-3">
      <ActionNote note={note} />
      <Button variant="secondary" size="sm" disabled={pending} onClick={() => run(() => restoreExternalArchiveAction())}>
        {pending ? "Sucht …" : "Fehlende Dateien zurückholen"}
      </Button>
    </div>
  );
}

/** Verbindung pruefen, anhalten, trennen. */
export function ArchiveConnectionActions({ paused }: { paused: boolean }) {
  const { run, pending, note } = useAction();
  const dialog = useRef<ConfirmDialogHandle>(null);
  return (
    <div className="space-y-3">
      <ActionNote note={note} />
      <div className="flex flex-wrap gap-2">
        <Button variant="secondary" size="sm" disabled={pending} onClick={() => run(() => testExternalArchiveAction())}>
          {pending ? "Moment …" : "Verbindung prüfen"}
        </Button>
        {!paused && (
          <Button variant="quiet" size="sm" disabled={pending} onClick={() => run(() => pauseExternalArchiveAction(true))}>
            Anhalten
          </Button>
        )}
        <Button variant="danger-quiet" size="sm" disabled={pending} onClick={() => dialog.current?.open()}>
          Trennen
        </Button>
      </div>
      <ConfirmDialog
        ref={dialog}
        title="Zweites Archiv trennen?"
        message="Neue Belege werden dann nicht mehr kopiert, und der gespeicherte Zugang wird gelöscht. Die Dateien im Speicher bleiben dort."
        confirmLabel="Trennen"
        tone="danger"
        onConfirm={() => run(() => removeExternalArchiveAction())}
      />
    </div>
  );
}
