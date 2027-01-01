import { CreateYearButton } from "@/components/accounting/CreateYearButton";

/** Jahreswechsel: das neue Geschaeftsjahr entsteht mit dem ersten Eintrag von selbst. Vorher sagen, was dabei gilt, und den Knopf gleich hier anbieten. */
export function YearMissing({ year }: { year: number }) {
  return (
    <div role="status" className="max-w-3xl space-y-3 rounded-[var(--radius-card)] bg-seal-tint/12 p-5 text-sm">
      <p className="font-semibold text-seal">Das Geschäftsjahr {year} ist noch nicht angelegt</p>
      <p className="text-ink-soft">Du kannst trotzdem schon etwas eintragen. Mit dem ersten Eintrag entsteht {year} von selbst, mit denselben Einstellungen wie {year - 1}. Oder leg es gleich an.</p>
      <CreateYearButton year={year} />
    </div>
  );
}
