"use client";

/** Tabelle "Bereich: kein Zugriff, ansehen, bearbeiten". Dieselbe fuer Benutzer und API-Schluessel. */
import { AREAS, AREA_HINTS, AREA_LABELS, LEVELS, LEVEL_LABELS, type Area, type AreaRights, type Level } from "@/lib/auth/areas";

const LEVEL_TONE: Record<Level, string> = {
  NONE: "has-checked:bg-sheet has-checked:text-ink",
  READ: "has-checked:bg-sheet has-checked:text-ink",
  WRITE: "has-checked:bg-pen-fill has-checked:text-on-accent",
};

export function AreaLevels({ name, value, onChange, levels = LEVELS }: { name: string; value: AreaRights; onChange: (area: Area, level: Level) => void; levels?: readonly Level[] }) {
  return (
    <ul className="divide-y divide-rule rounded-[var(--radius-control)] border border-rule" aria-label="Rechte je Bereich">
      {AREAS.map((area) => (
        <li key={area} className="p-3">
          <fieldset className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
            <legend className="sr-only">{AREA_LABELS[area]}</legend>
            <div className="min-w-0 text-sm" aria-hidden="true">
              <p className="font-medium text-ink">{AREA_LABELS[area]}</p>
              <p className="text-[0.8125rem] leading-snug text-ink-muted">{AREA_HINTS[area]}</p>
            </div>
            <div className={`grid shrink-0 gap-0.5 rounded-md bg-well p-0.5 ${levels.length === 2 ? "grid-cols-2 sm:w-[13rem]" : "grid-cols-3 sm:w-[19rem]"}`}>
              {levels.map((level) => (
                <label
                  key={level}
                  className={`flex min-h-9 cursor-pointer items-center justify-center rounded-[calc(var(--radius-md)-2px)] px-1.5 text-center text-[0.8125rem] font-medium text-ink-muted has-checked:font-semibold has-checked:shadow-card has-focus-visible:outline has-focus-visible:outline-2 has-focus-visible:outline-pen ${LEVEL_TONE[level]}`}
                >
                  <input type="radio" name={`${name}-${area}`} className="sr-only" checked={value[area] === level} onChange={() => onChange(area, level)} />
                  {LEVEL_LABELS[level]}
                </label>
              ))}
            </div>
          </fieldset>
        </li>
      ))}
    </ul>
  );
}
