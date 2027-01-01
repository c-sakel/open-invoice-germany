import { AllowedLink } from "@/components/auth/AllowedLink";
import type { AccountingGate } from "./asset-core";

/** Hinweis statt Seiteninhalt, solange die Buchhaltung nicht eingerichtet oder nicht eingeschaltet ist. */
export function AssetGateNotice({ gate }: { gate: Exclude<AccountingGate, { state: "ON" }> }) {
  return (
    <p className="rounded-[var(--radius-card)] bg-well px-4 py-3 text-sm">
      {gate.state === "NOT_SET_UP" ? "Die Buchhaltung ist noch nicht eingerichtet." : "Die Buchhaltung ist nicht eingeschaltet. Die Seite ist erst nach dem Einschalten verfügbar."}{" "}
      <AllowedLink href="/einstellungen/buchhaltung" className="font-medium text-pen hover:underline">
        {gate.state === "NOT_SET_UP" ? "Zur Einrichtung" : "Zu den Einstellungen"}
      </AllowedLink>
    </p>
  );
}
