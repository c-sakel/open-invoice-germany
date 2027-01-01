"use client";

/** Rechte einer Person: Vorlage antippen, darunter je Bereich nachstellen. Dieselben Felder beim Einladen und beim Aendern. */
import { inputCls } from "@/components/forms/fields";
import { chipClass } from "@/components/ui/chip";
import { sameRights, type Area, type AreaRights, type Level } from "@/lib/auth/areas";
import { ROLES, ROLE_HINTS, ROLE_LABELS, ROLE_RIGHTS, type Role } from "@/lib/auth/roles";
import { AreaLevels } from "./AreaLevels";

export interface Rights {
  role: Role;
  /** Stufe je Bereich. Massgeblich nur bei "Eigene Auswahl", sonst die der Vorlage. */
  rights: AreaRights;
  accessUntil: string;
  totpRequired: boolean;
}

const TEMPLATES: readonly Role[] = ["MITARBEIT", "STEUERBUERO", "ZEITEN", "INDIVIDUELL", "INHABER"];

/** Die Rolle, die zu einer Auswahl passt: eine Vorlage, wenn sie genau uebereinstimmt, sonst "Eigene Auswahl". */
export function roleForRights(rights: AreaRights): Role {
  return ROLES.find((r) => r !== "INHABER" && r !== "INDIVIDUELL" && sameRights(ROLE_RIGHTS[r], rights)) ?? "INDIVIDUELL";
}

/** `own`: eigenes Konto, hier laesst sich nur die 2FA-Pflicht setzen. */
export function RightsFields({ value, onChange, name, today, own = false }: { value: Rights; onChange: (v: Rights) => void; name: string; today: string; own?: boolean }) {
  const owner = value.role === "INHABER";
  // "Eigene Auswahl" beginnt mit dem, was gerade eingestellt ist.
  const pick = (role: Role) => onChange({ ...value, role, rights: role === "INDIVIDUELL" ? value.rights : ROLE_RIGHTS[role], accessUntil: role === "INHABER" ? "" : value.accessUntil });
  const set = (area: Area, level: Level) => {
    const rights = { ...value.rights, [area]: level };
    onChange({ ...value, rights, role: roleForRights(rights) });
  };
  return (
    <div className="space-y-5">
      {!own && (
        <fieldset>
          <legend className="mb-2 text-sm font-medium text-ink-soft">Was darf die Person?</legend>
          <div className="flex flex-wrap gap-2">
            {TEMPLATES.map((r) => (
              <label key={r} className={`${chipClass(value.role === r)} cursor-pointer has-focus-visible:outline has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-pen`}>
                <input type="radio" name={`${name}-role`} className="sr-only" checked={value.role === r} onChange={() => pick(r)} />
                {ROLE_LABELS[r]}
              </label>
            ))}
          </div>
          <p className="mt-2 text-sm text-ink-muted">{ROLE_HINTS[value.role]}</p>
        </fieldset>
      )}

      {own ? null : owner ? (
        <p className="rounded-md bg-seal-tint/12 p-3 text-sm text-ink">Ein Inhaber sieht und ändert alles, auch Benutzer und Zugangsdaten. Lade nur Personen so ein, denen du voll vertraust.</p>
      ) : (
        <AreaLevels name={name} value={value.rights} onChange={set} />
      )}

      <div className="grid items-start gap-4 sm:grid-cols-2">
        {!owner && (
          <label className="flex flex-col gap-1 text-sm">
            <span className="font-medium text-ink-soft">Zugang bis (optional)</span>
            <input type="date" className={inputCls} min={today} value={value.accessUntil} onChange={(e) => onChange({ ...value, accessUntil: e.target.value })} />
            <span className="text-xs text-ink-muted">Danach ist keine Anmeldung mehr möglich. Leer heißt unbegrenzt.</span>
          </label>
        )}
        <label className="flex gap-3 text-sm">
          <input type="checkbox" className="mt-0.5 h-4 w-4" checked={value.totpRequired} onChange={(e) => onChange({ ...value, totpRequired: e.target.checked })} />
          <span>
            <span className="block font-medium text-ink">Zwei-Faktor-Anmeldung verlangen</span>
            <span className="block text-ink-muted">Die Person muss zuerst eine Authenticator-App einrichten. Vorher sieht sie nichts.</span>
          </span>
        </label>
      </div>
    </div>
  );
}
