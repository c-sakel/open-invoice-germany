"use client";

import { Fragment, useState } from "react";
import { NavIcon } from "@/components/shell/NavIcons";
import { AccountBookings } from "./AccountBookings";

export interface ResultTableAccount {
  number: number;
  name: string;
  cells: string[];
  meta: string;
}

export interface ResultTableRow {
  key: string;
  label: string;
  /** Gliederungszeichen der GuV („5.“, „a)“). */
  mark?: string;
  help?: string;
  level: 0 | 1;
  /** `sum`: Zwischensumme, `total`: Ergebnis ganz unten. */
  kind: "line" | "sum" | "total";
  /** Ein Text je Spalte; der erste ist der Betrag des Zeitraums und steht auch am Handy. */
  cells: string[];
  /** Am Handy unter der Bezeichnung (dort fehlen die übrigen Spalten). */
  meta: string;
  sign: 1 | -1;
  accounts: ResultTableAccount[];
}

interface Props {
  caption: string;
  columns: readonly string[];
  /** Spalten, vor denen eine Linie steht (neuer Block, zum Beispiel „Seit Jahresbeginn“). */
  groups?: readonly { label: string; span: number }[];
  rows: readonly ResultTableRow[];
  year: number;
  period: string;
}

const KIND_CLS: Readonly<Record<ResultTableRow["kind"], string>> = {
  line: "text-ink",
  sum: "bg-well font-semibold text-ink",
  total: "bg-pen-wash text-base font-bold text-ink",
};

/** Zeilen von BWA und GuV: Zeile aufklappen zeigt die Konten, Konto aufklappen die Buchungen mit Beleg. */
export function ResultTable({ caption, columns, groups, rows, year, period }: Props) {
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const toggle = (key: string): void =>
    setOpen((prev) => {
      const next = new Set(prev);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  // Beginn der Blöcke für die senkrechte Linie.
  const starts = new Set<number>();
  (groups ?? []).reduce((at, g) => (starts.add(at), at + g.span), 0);
  const ends = new Set([...starts].map((i) => i - 1).concat(columns.length - 1));
  starts.delete(0);
  /** Rand einer Zelle: am Handy steht nur die erste Spalte, sonst hat jeder Block rechts Luft. */
  const edge = (i: number): string => `${i === 0 ? "pr-3 md:pr-0" : "hidden md:table-cell"} ${ends.has(i) ? "md:pr-3" : ""} ${starts.has(i) ? "border-l border-rule" : ""}`;

  const values = (cells: readonly string[]) =>
    cells.map((c, i) => (
      <td key={columns[i]! + i} className={`tabular whitespace-nowrap py-1 pl-3 text-right align-top leading-8 ${i === 0 ? "" : "font-normal text-ink-soft"} ${edge(i)}`}>
        {c}
      </td>
    ));
  const button = (key: string, label: React.ReactNode, meta: string, help?: string) => (
    <button type="button" aria-expanded={open.has(key)} onClick={() => toggle(key)} title={help} className="group flex min-h-8 w-full items-start gap-1.5 py-1.5 text-left leading-5">
      <NavIcon name="chevron-right" className={`mt-0.5 h-4 w-4 shrink-0 text-ink-muted transition-transform ${open.has(key) ? "rotate-90" : ""}`} />
      <span className="min-w-0">
        <span className="group-hover:underline [overflow-wrap:anywhere]">{label}</span>
        {meta === "" ? null : <span className="block text-[0.8125rem] whitespace-pre-line font-normal text-ink-muted md:hidden">{meta}</span>}
      </span>
    </button>
  );

  return (
    <div className="card overflow-hidden">
      <table className="w-full text-left text-sm">
        <caption className="sr-only">{caption}</caption>
        <thead className="text-[0.8125rem] text-ink-muted">
          {groups === undefined ? null : (
            <tr className="hidden md:table-row">
              <td />
              {groups.map((g, i) => (
                <th key={g.label} scope="colgroup" colSpan={g.span} className={`px-3 pt-2.5 text-center font-semibold text-ink-soft ${i > 0 ? "border-l border-rule" : ""}`}>{g.label}</th>
              ))}
            </tr>
          )}
          <tr className="border-b border-rule-strong">
            <th scope="col" className="py-2 pl-3 font-medium">Posten</th>
            {columns.map((c, i) => (
              <th key={c + i} scope="col" className={`py-2 pl-3 text-right font-medium ${edge(i)}`}>{c}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => {
            const label = r.mark ? <><span className="mr-1.5 tabular text-ink-muted">{r.mark}</span>{r.label}</> : r.label;
            return (
              <Fragment key={r.key}>
                <tr data-row={r.key} className={`border-t border-rule ${KIND_CLS[r.kind]}`}>
                  <th scope="row" className={`py-1 align-top ${r.kind === "line" ? "font-normal" : "font-semibold"} ${r.level === 1 ? "pl-7" : "pl-3"}`}>
                    {r.accounts.length > 0 ? button(r.key, label, r.meta, r.help) : (
                      <span className={`block py-1.5 leading-5 ${r.kind === "line" ? "pl-5.5" : ""}`} title={r.help}>
                        <span className="[overflow-wrap:anywhere]">{label}</span>
                        {r.meta === "" ? null : <span className="block text-[0.8125rem] whitespace-pre-line font-normal text-ink-muted md:hidden">{r.meta}</span>}
                      </span>
                    )}
                  </th>
                  {values(r.cells)}
                </tr>
                {open.has(r.key) && r.help ? (
                  <tr><td colSpan={columns.length + 1} className="px-3 pb-1 pl-8.5 text-[0.8125rem] text-ink-muted">{r.help}</td></tr>
                ) : null}
                {open.has(r.key) ? r.accounts.map((a) => {
                  const key = `${r.key}:${a.number}`;
                  return (
                    <Fragment key={key}>
                      <tr data-account={a.number} className="text-ink-soft">
                        <th scope="row" className="py-1 pl-7 align-top font-normal">{button(key, `${a.number} ${a.name}`, a.meta)}</th>
                        {values(a.cells)}
                      </tr>
                      {open.has(key) ? (
                        <tr>
                          <td colSpan={columns.length + 1} className="px-3 pl-8.5 md:pl-13">
                            <AccountBookings account={a.number} name={a.name} year={year} period={period} sign={r.sign} />
                          </td>
                        </tr>
                      ) : null}
                    </Fragment>
                  );
                }) : null}
              </Fragment>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
