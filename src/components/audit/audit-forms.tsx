"use client";

import { acknowledgeReportAction, createReportAction, explainNumberGapAction, setRetentionHoldAction } from "@/app/actions/audit-controls";
import { ActionNote } from "@/components/ui/ActionNote";
import { Button } from "@/components/ui/Button";
import { useAction } from "@/components/ui/use-action";
import { ReasonForm } from "./ReasonForm";

export function ExplainGap({ docType, seriesKey, from, to, label }: { docType: string; seriesKey: string; from: number; to: number; label: string }) {
  return (
    <ReasonForm
      label="Erklären"
      about={label}
      fieldLabel="Warum fehlt die Nummer?"
      placeholder="z. B. Im alten Programm als Test geschrieben und verworfen"
      submitLabel="Erklärung speichern"
      submit={(reason) => explainNumberGapAction({ docType, seriesKey, from, to, reason })}
    />
  );
}

export function AcknowledgeReport({ reportId, label }: { reportId: string; label: string }) {
  return (
    <ReasonForm
      label="Gesehen"
      about={label}
      fieldLabel="Bemerkung (freiwillig)"
      placeholder="z. B. Fehlende Belege beim Lieferanten angefordert"
      submitLabel="Bestätigen"
      required={false}
      submit={(note) => acknowledgeReportAction({ reportId, ...(note ? { note } : {}) })}
    />
  );
}

export function RetentionHoldForm({ year, active }: { year: number; active: boolean }) {
  return (
    <ReasonForm
      label={active ? "Wieder freigeben" : "Frist läuft weiter"}
      about={String(year)}
      fieldLabel={active ? "Warum ist das Jahr erledigt?" : "Warum läuft die Frist weiter?"}
      placeholder={active ? "z. B. Prüfung abgeschlossen, Bescheid ist endgültig" : "z. B. Betriebsprüfung für dieses Jahr läuft"}
      submitLabel="Speichern"
      submit={(reason) => setRetentionHoldAction({ year, active: !active, reason })}
    />
  );
}

export function CreateReportButton() {
  const { run, pending, note } = useAction();
  return (
    <div className="space-y-2">
      <ActionNote note={note} />
      <Button variant="secondary" size="sm" disabled={pending} onClick={() => run(() => createReportAction())}>
        {pending ? "Prüft …" : "Stand jetzt festhalten"}
      </Button>
    </div>
  );
}
