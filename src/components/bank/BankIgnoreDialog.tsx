"use client";

import { useState, type RefObject } from "react";
import type { ConfirmDialogHandle } from "@/components/ui/ConfirmDialog";
import { BankReasonDialog } from "./BankReasonDialog";

/** Feste Gruende fuers Ignorieren bei eingeschalteter Buchhaltung (Code geht an den Server, Text nur zur Anzeige). */
export const IGNORE_REASON_CODES = [
  { code: "DUPLICATE", label: "Doppelt erfasst" },
  { code: "NOT_RELEVANT", label: "Nicht buchungsrelevant" },
  { code: "OTHER", label: "Sonstiges" },
] as const;

export type IgnoreReasonCode = (typeof IGNORE_REASON_CODES)[number]["code"];

interface Props {
  dialogRef: RefObject<ConfirmDialogHandle | null>;
  /** `reasonCode` + Freitext; `null` = erfolgreich. */
  onIgnore: (input: { reasonCode: IgnoreReasonCode; reason: string }) => Promise<string | null>;
}

/** Ignorieren bei eingeschalteter Buchhaltung: Pflichtgrund (fester Code + Freitext), da der Umsatz sonst ohne Buchung bleibt. */
export function BankIgnoreDialog({ dialogRef, onIgnore }: Props) {
  const [code, setCode] = useState<IgnoreReasonCode | "">("");
  return (
    <BankReasonDialog
      triggerLabel={null}
      dialogRef={dialogRef}
      title="Umsatz ignorieren"
      message="Der Umsatz wird nicht gebucht und aus der Liste „Offen“ genommen. Er erscheint beim Periodenschluss als Hinweis und kann wieder geöffnet werden. Grund und Begründung werden protokolliert. Privatvorgänge bitte als Privat zuordnen, nicht ignorieren."
      fieldLabel="Begründung"
      confirmLabel="Ignorieren"
      minLength={3}
      maxLength={500}
      canSubmit={code !== ""}
      extra={
        <label className="block text-sm">
          <span className="mb-1 block font-medium text-ink-soft">Grund</span>
          <select value={code} onChange={(e) => setCode(e.target.value as IgnoreReasonCode | "")} className="w-full rounded-md border border-rule-strong bg-paper px-2 py-1 text-sm">
            <option value="">Bitte wählen</option>
            {IGNORE_REASON_CODES.map((r) => (
              <option key={r.code} value={r.code}>
                {r.label}
              </option>
            ))}
          </select>
        </label>
      }
      onSubmit={async (reason) => {
        if (code === "") return "Bitte einen Grund wählen.";
        const err = await onIgnore({ reasonCode: code, reason });
        if (err === null) setCode("");
        return err;
      }}
    />
  );
}
