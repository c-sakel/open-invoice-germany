import { AllowedLink } from "@/components/auth/AllowedLink";
import { monthName } from "@/components/finance/finance-ui";
import type { MonthCell, MonthState, MonthStripData } from "./month-strip";

const CELL: Record<MonthState, string> = {
  BEFORE: "bg-rule",
  DONE: "bg-ledger",
  OPEN: "bg-seal",
  CURRENT: "bg-pen-fill",
  FUTURE: "bg-rule",
};

function stateText(c: MonthCell): string {
  const open = `${c.open} offen`;
  if (c.state === "BEFORE") return "vor dem Beginn";
  if (c.state === "DONE") return "fertig";
  if (c.state === "OPEN") return open;
  if (c.state === "CURRENT") return c.open > 0 ? `läuft, ${open}` : "läuft";
  return "kommt noch";
}

const shortText = (c: MonthCell): string => (c.state === "DONE" ? "✓" : c.state !== "BEFORE" && c.open > 0 ? String(c.open) : "·");

/** Wie weit ist das Buch? Ein Feld je Monat; jeder Zustand steht auch als Zeichen und Text da, nicht nur als Farbe. */
export function MonthStrip({ data }: { data: MonthStripData }) {
  return (
    <section aria-label={`Stand der Buchhaltung ${data.year}`} className="card p-4 sm:p-5">
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-base font-semibold text-ink">{data.headline}</h2>
        <AllowedLink href={`/buchhaltung/perioden?year=${data.year}`} className="text-sm text-pen hover:underline">
          Monate ansehen
        </AllowedLink>
      </div>
      <ol className="grid grid-cols-6 gap-x-1.5 gap-y-3 lg:grid-cols-12">
        {data.cells.map((c) => (
          <li key={c.month} data-month={c.month} data-state={c.state} title={`${monthName(c.month)}: ${stateText(c)}`} className="text-center text-[0.8125rem] leading-tight text-ink-muted">
            <span aria-hidden="true" className={`mb-1.5 block h-2 rounded-full ${CELL[c.state]}`} />
            <span aria-hidden="true" className="block font-medium">
              {monthName(c.month).slice(0, 3)}
            </span>
            <span aria-hidden="true" className="block text-xs tabular-nums">
              {shortText(c)}
            </span>
            <span className="sr-only">{`${monthName(c.month)}: ${stateText(c)}`}</span>
          </li>
        ))}
      </ol>
      {data.undated > 0 && (
        <p className="mt-3 text-sm text-ink-soft">
          {data.undated === 1 ? "1 Beleg hat noch kein Datum und fehlt hier." : `${data.undated} Belege haben noch kein Datum und fehlen hier.`}{" "}
          <AllowedLink href="/eingang" className="font-medium text-pen hover:underline">
            Belege prüfen
          </AllowedLink>
        </p>
      )}
    </section>
  );
}
