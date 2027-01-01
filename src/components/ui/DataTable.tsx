import Link from "next/link";
import type { ReactNode } from "react";
import { SplitRow } from "@/components/list/SplitList";
import { EmptyState } from "./EmptyState";

export interface DataColumn<T> {
  key: string;
  header: string;
  align?: "left" | "right";
  /** Rolle in der mobilen Kartenansicht: Auswahl ganz links, Titelzeile, Betrag rechts, Meta-Zeile, Knoepfe rechts neben der Meta-Zeile oder ausgeblendet. */
  mobile: "select" | "title" | "amount" | "meta" | "action" | "hidden";
  cell: (row: T) => ReactNode;
  /** Eigene Darstellung in der Kartenansicht. Ohne Angabe gilt `cell` auch dort. Tabelle und
   *  Kartenliste werden beide ausgeliefert (CSS blendet eine aus); abweichende Varianten je
   *  Breite gehoeren hierher statt als versteckte Doppelung in `cell` (halbiert das Markup). */
  mobileCell?: (row: T) => ReactNode;
  /** Nebenspalte: erscheint in der Tabelle erst auf breiten Fenstern. "split": fehlt nur, solange die Liste neben einer Vorschau schmal ist. */
  wideOnly?: boolean | "split";
  /** Kopfzelle nur fuer Screenreader sichtbar (z. B. Auswahlspalte). */
  headerSrOnly?: boolean;
}

/** Zellinhalt mit Namen beliebiger Laenge: bricht um und behaelt eine lesbare Mindestbreite. */
export const nameCellCls = "inline-block min-w-28 [overflow-wrap:anywhere]";

interface DataTableProps<T> {
  rows: T[];
  columns: DataColumn<T>[];
  rowKey: (row: T) => string;
  rowHref?: (row: T) => string;
  empty: { text: string; action?: { label: string; href: string } };
  /** Zugaengliche Beschriftung der Tabelle (visuell verborgen). */
  caption: string;
  /** Liste in einer `SplitList`: Zeilen sind waehlbar, Nebenspalten richten sich nach der Breite der Liste statt des Fensters. */
  split?: boolean;
}

const visibility = <T,>(col: DataColumn<T>, split: boolean) => {
  if (!col.wideOnly) return "";
  if (col.wideOnly === "split") return split ? "hidden @min-[52rem]:table-cell" : "";
  return split ? "hidden @min-[66rem]:table-cell" : "hidden xl:table-cell";
};

function isRight<T>(col: DataColumn<T>): boolean {
  return col.align === "right" || col.mobile === "amount";
}

function Row({ split, id, as: Tag, className, children }: { split: boolean; id: string; as: "tr" | "li"; className: string; children: ReactNode }) {
  return split ? (
    <SplitRow id={id} as={Tag} className={className}>
      {children}
    </SplitRow>
  ) : (
    <Tag className={className}>{children}</Tag>
  );
}

/** Tabelle ab `md`, darunter Kartenliste aus denselben Spalten. Server-Komponente. */
export function DataTable<T>({ rows, columns, rowKey, rowHref, empty, caption, split = false }: DataTableProps<T>) {
  if (rows.length === 0) return <EmptyState text={empty.text} action={empty.action} plain />;

  const titles = columns.filter((c) => c.mobile === "title");
  const amounts = columns.filter((c) => c.mobile === "amount");
  const metas = columns.filter((c) => c.mobile === "meta");
  const selects = columns.filter((c) => c.mobile === "select");
  const actions = columns.filter((c) => c.mobile === "action");
  const mobileOf = (c: DataColumn<T>, row: T) => <span key={c.key} className="empty:hidden">{(c.mobileCell ?? c.cell)(row)}</span>;

  return (
    <>
      <table className="hidden w-full text-sm md:table">
        <caption className="sr-only">{caption}</caption>
        <thead>
          <tr className="text-left text-[0.8125rem] font-medium text-ink-muted">
            {columns.map((c) => (
              <th key={c.key} scope="col" className={`px-2 py-2 font-medium 2xl:px-3 ${visibility(c, split)} ${isRight(c) ? "text-right" : "text-left"}`}>
                {c.headerSrOnly ? <span className="sr-only">{c.header}</span> : c.header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <Row key={rowKey(row)} as="tr" id={rowKey(row)} split={split} className="group/row transition-colors duration-150 hover:bg-well">
              {columns.map((c, i) => {
                const content = c.cell(row);
                return (
                  <td key={c.key} className={`px-2 py-3 first:rounded-l-md last:rounded-r-md 2xl:px-3 ${visibility(c, split)} ${isRight(c) ? "tabular whitespace-nowrap text-right" : ""}`}>
                    {rowHref && i === 0 ? (
                      <Link prefetch={false} href={rowHref(row)} className="font-medium text-ink hover:text-pen">
                        {content}
                      </Link>
                    ) : (
                      content
                    )}
                  </td>
                );
              })}
            </Row>
          ))}
        </tbody>
      </table>
      <ul className="divide-y divide-rule md:hidden" aria-label={caption}>
        {rows.map((row) => {
          const titleContent = titles.map((c) => <span key={c.key}>{(c.mobileCell ?? c.cell)(row)}</span>);
          return (
            <Row key={rowKey(row)} as="li" id={rowKey(row)} split={split} className={selects.length > 0 ? "flex items-start gap-3 px-1 py-3.5" : "px-1 py-3.5"}>
              {selects.length > 0 && <div className="empty:hidden">{selects.map((c) => mobileOf(c, row))}</div>}
              <div className="min-w-0 flex-1">
              <div className="flex items-baseline justify-between gap-3">
                <div className="min-w-0 font-medium text-ink">
                  {rowHref ? <Link prefetch={false} href={rowHref(row)}>{titleContent}</Link> : titleContent}
                </div>
                {amounts.length > 0 && (
                  <div className="tabular whitespace-nowrap text-right font-medium text-ink">
                    {amounts.map((c) => (
                      <span key={c.key}>{(c.mobileCell ?? c.cell)(row)}</span>
                    ))}
                  </div>
                )}
              </div>
              {(metas.length > 0 || actions.length > 0) && (
                <div className="mt-1 flex items-end justify-between gap-3">
                  <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-[0.8125rem] text-ink-muted">{metas.map((c) => mobileOf(c, row))}</div>
                  {actions.length > 0 && <div className="flex shrink-0 items-center gap-1">{actions.map((c) => mobileOf(c, row))}</div>}
                </div>
              )}
              </div>
            </Row>
          );
        })}
      </ul>
    </>
  );
}
