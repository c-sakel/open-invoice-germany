"use client";

import { startTransition, useEffect, useRef } from "react";
import type { ActionResult } from "@/app/actions/result";

/**
 * Formular fuer Server-Aktionen mit `useActionState`, das Eingaben nach einem Fehler behaelt.
 * React 19 setzt ein Formular mit `action={fn}` nach JEDEM Lauf auf die Vorgabewerte zurueck, auch
 * wenn die Aktion einen Fehler meldet. Hier startet `onSubmit` die Aktion selbst; `useFormStatus`
 * (SubmitButton) meldet den laufenden Vorgang trotzdem, weil React die Transition des Ereignisses erkennt.
 * Zurueckgesetzt wird nur nach Erfolg (`state.ok`): gespeicherte Werte uebernehmen, Passwortfelder leeren.
 * `action` bleibt am Formular, damit ein Absenden vor dem Laden des Skripts weiter funktioniert.
 */
export function ActionForm({
  action,
  state,
  children,
  ...rest
}: Omit<React.ComponentProps<"form">, "action" | "onSubmit" | "ref"> & { action: (fd: FormData) => void; state: ActionResult }) {
  const ref = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (state.ok) ref.current?.reset();
  }, [state]);

  return (
    <form
      {...rest}
      ref={ref}
      action={action}
      onSubmit={(e) => {
        e.preventDefault();
        // Absende-Knopf mitgeben: sein name/value gehoert zu den Formulardaten.
        const fd = new FormData(e.currentTarget, (e.nativeEvent as SubmitEvent).submitter);
        startTransition(() => action(fd));
      }}
    >
      {children}
    </form>
  );
}
