"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { decideTenDayAction } from "@/app/actions/accounting-report";
import { ErrorBanner, inputCls } from "@/components/forms/fields";
import { Button } from "@/components/ui/Button";
import { newUuid } from "@/lib/uuid";
import { dayLabel, originLabel } from "../accounting-ui";
import { TEN_DAY_BASIS_TEXT, eur } from "./report-ui";

export interface TenDayRowDto {
  entryId: string;
  journalNumber: string;
  bookingDate: string;
  bookingYear: number;
  origin: string;
  amountCents: number;
  categoryKeys: string[];
  allowedTargetYear: number;
  window: { from: string; to: string };
  suggestion: { targetYear: number | null; dueDate: string | null; basis: "DUE_DATE" | "CATEGORY" | "CATEGORY_NOVEMBER" | null };
  decision: { targetYear: number; dueDate: string } | null;
}

interface Props {
  rows: readonly TenDayRowDto[];
  /** Buchhaltung eingerichtet und eingeschaltet; sonst gesperrt. */
  enabled: boolean;
}

/** Zahlungen vom 22.12. bis 10.01. mit wiederkehrender Kategorie: Zuordnung zum Jahr der Fälligkeit bestätigen oder widerrufen. */
export function TenDayList({ rows, enabled }: Props) {
  if (rows.length === 0) {
    return <p className="rounded-[var(--radius-card)] bg-well px-4 py-3 text-sm">Keine Zahlungen im Fenster vom 22.12. bis 10.01. mit wiederkehrender Kategorie.</p>;
  }
  return (
    <ul className="space-y-3">
      {rows.map((r) => (
        <TenDayItem key={r.entryId} row={r} enabled={enabled} />
      ))}
    </ul>
  );
}

function TenDayItem({ row, enabled }: { row: TenDayRowDto; enabled: boolean }) {
  const router = useRouter();
  const [busy, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [due, setDue] = useState(row.decision?.dueDate ?? row.suggestion.dueDate ?? "");
  const [reason, setReason] = useState("");
  const [key, setKey] = useState(() => newUuid());

  function submit(decision: "CONFIRMED" | "REVOKED") {
    setError(null);
    start(async () => {
      const r = await decideTenDayAction({
        journalEntryId: row.entryId,
        targetYear: decision === "REVOKED" && row.decision !== null ? row.decision.targetYear : row.allowedTargetYear,
        dueDate: decision === "REVOKED" && row.decision !== null ? row.decision.dueDate : due,
        decision,
        ...(reason.trim() !== "" ? { reason: reason.trim() } : {}),
        idempotencyKey: key,
      });
      if (r.ok) {
        setKey(newUuid());
        setReason("");
      } else setError(r.error);
      router.refresh();
    });
  }

  return (
    <li className="space-y-2 rounded-[var(--radius-card)] bg-sheet px-4 py-3 text-sm shadow-[var(--shadow-card)] print:shadow-none" data-entry={row.entryId}>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <span className="font-medium">{`${row.journalNumber} · ${dayLabel(row.bookingDate)} · ${originLabel(row.origin)}`}</span>
        <span className="tabular-nums">{eur(row.amountCents)}</span>
      </div>
      <p className="text-xs text-ink-muted">{`Kategorie: ${row.categoryKeys.join(", ")} · Fenster ${dayLabel(row.window.from)} bis ${dayLabel(row.window.to)} · Buchungsjahr ${row.bookingYear}`}</p>
      {row.suggestion.basis !== null && (
        <p className="text-xs text-ink-soft">
          {`Vorschlag: Zieljahr ${row.suggestion.targetYear ?? "–"}${row.suggestion.dueDate !== null ? `, fällig ${dayLabel(row.suggestion.dueDate)}` : ""} (${TEN_DAY_BASIS_TEXT[row.suggestion.basis]})`}
        </p>
      )}
      {row.decision !== null ? (
        <p className="font-medium text-pen" data-decision="CONFIRMED">{`Bestätigt: Zahlung gehört zum Jahr ${row.decision.targetYear} (fällig ${dayLabel(row.decision.dueDate)}).`}</p>
      ) : (
        <p className="text-ink-muted">{`Nicht bestätigt: die Zahlung zählt im Jahr ${row.bookingYear}.`}</p>
      )}
      <div className="flex flex-wrap items-end gap-3 print:hidden">
        {row.decision === null && (
          <label className="flex flex-col gap-1 text-xs text-ink-muted">
            Fälligkeitstag (Pflicht)
            <input type="date" value={due} required onChange={(e) => setDue(e.target.value)} className={inputCls} />
          </label>
        )}
        <label className="flex min-w-[14rem] flex-1 flex-col gap-1 text-xs text-ink-muted">
          {row.decision === null ? "Begründung (optional, 10 bis 500 Zeichen)" : "Grund des Widerrufs (optional, 10 bis 500 Zeichen)"}
          <input type="text" value={reason} minLength={10} maxLength={500} onChange={(e) => setReason(e.target.value)} className={inputCls} />
        </label>
        {row.decision === null ? (
          <Button variant="primary" size="sm" disabled={busy || !enabled || due === ""} onClick={() => submit("CONFIRMED")}>
            {`Bestätigen (Jahr ${row.allowedTargetYear})`}
          </Button>
        ) : (
          <Button variant="secondary" size="sm" disabled={busy || !enabled} onClick={() => submit("REVOKED")}>
            Widerrufen
          </Button>
        )}
      </div>
      <ErrorBanner message={error ?? undefined} />
    </li>
  );
}
