"use client";

/** Knöpfe im Seitenkopf: Zeit von Hand eintragen und Uhr starten (nur, solange keine läuft). Öffnet das Formular in `TimesPanel`. */
import { useMayEdit } from "@/components/auth/RoleProvider";
import { Button } from "@/components/ui/Button";
import { useTimes } from "./TimesProvider";

export function TimesActions({ timerRuns }: { timerRuns: boolean }) {
  const { open, setClock } = useTimes();
  if (!useMayEdit()) return null;
  return (
    <>
      <Button variant={timerRuns ? "primary" : "secondary"} onClick={() => open()}>
        Zeit eintragen
      </Button>
      {!timerRuns && (
        <Button variant="primary" onClick={() => setClock(true)}>
          Uhr starten
        </Button>
      )}
    </>
  );
}
