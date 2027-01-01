"use client";

import { AllowedLink } from "@/components/auth/AllowedLink";
import Link from "next/link";
import { useEffect, useState } from "react";
import { dayLabel } from "@/components/accounting/accounting-ui";
import { Button } from "@/components/ui/Button";
import { formatCents } from "@/lib/money";
import { REPORTS_BASE, reportQuery, sheetHref, type DrillData } from "./result-ui";

interface Props {
  account: number;
  name: string;
  year: number;
  period: string;
  /** −1: Kostenzeile, der Betrag steht wie in der Zeile positiv. */
  sign: 1 | -1;
}

type State = { kind: "loading" } | { kind: "error" } | { kind: "done"; data: DrillData };

/** Buchungen eines Kontos im Zeitraum mit Link zum Beleg; lädt erst beim Aufklappen. */
export function AccountBookings({ account, name, year, period, sign }: Props) {
  const [state, setState] = useState<State>({ kind: "loading" });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const stop = new AbortController();
    fetch(`${REPORTS_BASE}/kontenblatt/daten?${reportQuery({ account, year, period })}`, { signal: stop.signal })
      .then(async (r) => (r.ok ? setState({ kind: "done", data: (await r.json()) as DrillData }) : setState({ kind: "error" })))
      .catch(() => {
        if (!stop.signal.aborted) setState({ kind: "error" });
      });
    return () => stop.abort();
  }, [account, year, period, attempt]);

  if (state.kind === "loading") return <p role="status" className="py-2 text-sm text-ink-muted">Buchungen werden geladen …</p>;
  if (state.kind === "error")
    return (
      <p role="alert" className="flex flex-wrap items-center gap-3 py-2 text-sm text-stamp">
        Die Buchungen konnten nicht geladen werden.
        <Button variant="secondary" size="sm" onClick={() => { setState({ kind: "loading" }); setAttempt((n) => n + 1); }}>Noch einmal versuchen</Button>
      </p>
    );
  const { rows, total } = state.data;
  return (
    <div className="pb-2 text-sm">
      {rows.length === 0 ? (
        <p className="py-2 text-ink-muted">In diesem Zeitraum gibt es keine Buchung. Der Betrag stammt aus dem Vergleich.</p>
      ) : (
        <ul aria-label={`Buchungen auf ${account} ${name}`} className="divide-y divide-rule">
          {rows.map((r) => (
            <li key={r.id} className="flex items-start justify-between gap-3 py-2">
              <span className="min-w-0">
                <span className="block text-ink [overflow-wrap:anywhere]">{r.text}</span>
                <span className="flex flex-wrap gap-x-2 text-[0.8125rem] text-ink-muted">
                  {dayLabel(r.day)}
                  {r.document !== null ? (
                    <AllowedLink href={r.document.href} className="-my-1.5 inline-flex min-h-8 items-center font-medium text-pen hover:underline">{r.document.label}</AllowedLink>
                  ) : (
                    <span>Buchung {r.number}</span>
                  )}
                </span>
              </span>
              <span className="tabular shrink-0 text-ink">{formatCents(sign * r.cents)}</span>
            </li>
          ))}
        </ul>
      )}
      <Link href={sheetHref(account, year, period)} className="inline-flex min-h-9 items-center font-medium text-pen hover:underline">
        {total > rows.length ? `Alle ${total} Buchungen im Kontenblatt` : "Kontenblatt öffnen"}
      </Link>
    </div>
  );
}
