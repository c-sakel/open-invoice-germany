"use client";

/** Angaben eines API-Schluessels: was er darf, in welchen Bereichen, von wo und wie lange. Dieselben beim Anlegen und Aendern. */
import { inputCls } from "@/components/forms/fields";
import { chipClass } from "@/components/ui/chip";
import { AreaLevels } from "@/components/users/AreaLevels";
import { rightsOf, type AreaRights, type Level } from "@/lib/auth/areas";
import type { ApiKeyScope } from "@/schemas/api-key";

export interface KeyDraft {
  name: string;
  scopes: ApiKeyScope[];
  /** `null` = alle Bereiche. */
  rights: AreaRights | null;
  /** Ein Eintrag je Zeile. */
  ips: string;
  /** Letzter Tag (JJJJ-MM-TT) oder leer. */
  until: string;
}

export const NEW_KEY: KeyDraft = { name: "", scopes: ["read"], rights: null, ips: "", until: "" };

const PRESETS: readonly { key: string; label: string; hint: string; scopes: ApiKeyScope[] }[] = [
  { key: "read", label: "Nur lesen", hint: "Daten abrufen, zum Beispiel für eine Auswertung. Ändern geht nicht.", scopes: ["read"] },
  { key: "write", label: "Lesen und schreiben", hint: "Auch Kunden und Belege anlegen, Zahlungen erfassen, Rechnungen festschreiben und stornieren. Verschickt wird nichts.", scopes: ["read", "write"] },
  { key: "send", label: "Auch versenden", hint: "Auch Rechnungen und Mahnungen an deine Kunden schicken. Das lässt sich nicht zurücknehmen.", scopes: ["read", "write", "send"] },
  { key: "admin", label: "Alles verwalten", hint: "Dazu Einstellungen, Webhooks und weitere Schlüssel. Nur für Programme, denen du voll vertraust.", scopes: ["read", "write", "send", "admin"] },
];

const sameScopes = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((s) => b.includes(s));
const SCOPE_WORDS: Record<ApiKeyScope, string> = { read: "Lesen", write: "Schreiben", send: "Versenden", admin: "Verwalten" };

/** "Nur lesen" oder, bei einer Mischung von frueher, die einzelnen Berechtigungen. */
export function scopesLabel(scopes: readonly ApiKeyScope[]): string {
  return PRESETS.find((p) => sameScopes(p.scopes, scopes))?.label ?? scopes.map((s) => SCOPE_WORDS[s]).join(", ");
}

const READ_LEVELS: readonly Level[] = ["NONE", "READ"];

export function KeyFields({ id, value, onChange, today, ownIp }: { id: string; value: KeyDraft; onChange: (v: KeyDraft) => void; today: string; ownIp: string | null }) {
  const preset = PRESETS.find((p) => sameScopes(p.scopes, value.scopes));
  const admin = value.scopes.includes("admin");
  const readOnly = sameScopes(value.scopes, ["read"]);
  const base = rightsOf(readOnly ? "READ" : "WRITE", { EINSTELLUNGEN: "NONE" });
  const pick = (scopes: ApiKeyScope[]) => {
    const rights = scopes.includes("admin") ? null : value.rights;
    const capped = rights && sameScopes(scopes, ["read"]) ? (Object.fromEntries(Object.entries(rights).map(([a, l]) => [a, l === "WRITE" ? "READ" : l])) as unknown as AreaRights) : rights;
    onChange({ ...value, scopes, rights: capped });
  };
  return (
    <div className="space-y-5">
      <label className="flex max-w-md flex-col gap-1 text-sm">
        <span className="font-medium text-ink-soft">Name</span>
        <input required maxLength={80} className={inputCls} value={value.name} placeholder="z. B. Mein Shop" onChange={(e) => onChange({ ...value, name: e.target.value })} />
        <span className="text-xs text-ink-muted">Am besten der Name des Programms, das ihn benutzt.</span>
      </label>

      <fieldset>
        <legend className="mb-2 text-sm font-medium text-ink-soft">Was darf der Schlüssel?</legend>
        <div className="flex flex-wrap gap-2">
          {PRESETS.map((p) => (
            <label key={p.key} className={`${chipClass(preset?.key === p.key)} cursor-pointer has-focus-visible:outline has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-pen`}>
              <input type="radio" name={`${id}-darf`} className="sr-only" checked={preset?.key === p.key} onChange={() => pick(p.scopes)} />
              {p.label}
            </label>
          ))}
        </div>
        <p className="mt-2 text-sm text-ink-muted">{preset?.hint ?? `Bisher: ${scopesLabel(value.scopes)}.`}</p>
      </fieldset>

      {!admin && (
        <fieldset>
          <legend className="mb-2 text-sm font-medium text-ink-soft">In welchen Bereichen?</legend>
          <div className="flex flex-wrap gap-2">
            {[
              { label: "Alle Bereiche", on: value.rights === null, next: null },
              { label: "Nur ausgewählte", on: value.rights !== null, next: value.rights ?? base },
            ].map((o) => (
              <label key={o.label} className={`${chipClass(o.on)} cursor-pointer has-focus-visible:outline has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-pen`}>
                <input type="radio" name={`${id}-bereiche`} className="sr-only" checked={o.on} onChange={() => onChange({ ...value, rights: o.next })} />
                {o.label}
              </label>
            ))}
          </div>
          {value.rights && (
            <div className="mt-3">
              <AreaLevels name={id} value={value.rights} levels={readOnly ? READ_LEVELS : undefined} onChange={(area, level) => onChange({ ...value, rights: { ...value.rights!, [area]: level } })} />
            </div>
          )}
        </fieldset>
      )}

      <div className="grid items-start gap-4 sm:grid-cols-2">
        <label className="flex flex-col gap-1 text-sm">
          <span className="font-medium text-ink-soft">Gilt bis (optional)</span>
          <input type="date" min={today} className={inputCls} value={value.until} onChange={(e) => onChange({ ...value, until: e.target.value })} />
          <span className="text-xs text-ink-muted">Leer heißt unbegrenzt. Ein Jahr ist ein guter Wert.</span>
        </label>
        <label className="flex flex-col gap-1 text-sm">
          <span className="font-medium text-ink-soft">Nur von diesen IP-Adressen (optional)</span>
          <textarea rows={2} className={inputCls} value={value.ips} placeholder={"203.0.113.7\n203.0.113.0/24"} onChange={(e) => onChange({ ...value, ips: e.target.value })} />
          <span className="text-xs text-ink-muted">Eine je Zeile. Leer heißt von überall.{ownIp ? ` Du selbst kommst gerade von ${ownIp}.` : ""}</span>
        </label>
      </div>
    </div>
  );
}
