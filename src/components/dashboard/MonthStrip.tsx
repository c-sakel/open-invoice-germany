import Link from "next/link";
import { monthName } from "@/components/finance/finance-ui";
import type { MonthCell, MonthState, MonthStripData } from "./month-strip";

const CELL: Record<MonthState, string> = {
  BEFORE: "bg-well text-ink-muted",
  DONE: "bg-ledger/15 text-ledger",
  OPEN: "bg-seal/15 text-seal",
  CURRENT: "bg-pen-wash text-pen ring-1 ring-inset ring-pen",
  FUTURE: "bg-well text-ink-muted",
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
    <section aria-label={`Stand der Buchhaltung ${data.year}`} className="rounded-[var(--radius-card)] border border-rule bg-sheet p-4 sm:p-5">
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-base font-semibold text-ink">{data.headline}</h2>
        <Link href={`/buchhaltung/perioden?year=${data.year}`} className="text-sm text-pen hover:underline">
          Monate ansehen
        </Link>
      </div>
      <ol className="grid grid-cols-6 gap-1.5 lg:grid-cols-12">
        {data.cells.map((c) => (
          <li key={c.month} data-month={c.month} data-state={c.state} title={`${monthName(c.month)}: ${stateText(c)}`} className={`rounded-md px-1 py-2 text-center text-[13px] leading-tight ${CELL[c.state]}`}>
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
    </section>
  );
}
