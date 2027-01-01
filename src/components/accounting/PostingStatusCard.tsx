"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { runPostingNowAction } from "@/app/actions/accounting";
import { useMayEdit } from "@/components/auth/RoleProvider";
import { ErrorBanner } from "@/components/forms/fields";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import type { PostingRunDto } from "./accounting-actions-core";
import { originLabel } from "./accounting-ui";

export interface BlockedTaskRow {
  id: string;
  origin: string;
  reasonText: string | null;
  attempts: number;
}

export interface PostingStatusProps {
  enabled: boolean;
  pending: number;
  blocked: number;
  blockedTasks: BlockedTaskRow[];
}

/** Statuskarte der Buchungsaufgaben: Zähler, blockierte mit festem Grund, „Jetzt buchen“. */
export function PostingStatusCard({ enabled, pending: pendingCount, blocked, blockedTasks }: PostingStatusProps) {
  const router = useRouter();
  const mayEdit = useMayEdit();
  const [busy, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<PostingRunDto | null>(null);

  function run() {
    setError(null);
    start(async () => {
      const r = await runPostingNowAction({});
      if (r.ok) setResult(r.data);
      else setError(r.error);
      router.refresh();
    });
  }

  return (
    <Card
      title="Buchungsaufgaben"
      action={
        mayEdit && (
          <Button variant="primary" size="sm" disabled={busy || !enabled} onClick={run}>
            {busy ? "Bucht…" : "Jetzt buchen"}
          </Button>
        )
      }
    >
      <ErrorBanner message={error ?? undefined} />
      <p className="text-sm">
        <span className="font-semibold">{pendingCount}</span> offen, <span className={blocked > 0 ? "font-semibold text-stamp" : "font-semibold"}>{blocked}</span> blockiert.
        {!enabled && <span className="ml-2 text-ink-muted">Die Buchhaltung ist ausgeschaltet; es wird nichts gebucht.</span>}
      </p>
      {result && (
        <p className="mt-2 text-sm text-ink-soft" role="status">
          Lauf beendet: {result.posted} gebucht, {result.blocked} blockiert, {result.skipped} übergangen
          {result.remaining > 0 ? `, ${result.remaining} noch offen (bitte erneut ausführen)` : ""}.
        </p>
      )}
      {blockedTasks.length > 0 && (
        <ul className="mt-3 divide-y divide-rule text-sm" aria-label="Blockierte Aufgaben">
          {blockedTasks.map((t) => (
            <li key={t.id} className="flex flex-wrap gap-x-3 gap-y-1 py-1.5">
              <span className="font-medium">{originLabel(t.origin)}</span>
              <span className="text-ink-soft">{t.reasonText ?? "Buchung nicht möglich"}</span>
              <span className="text-xs text-ink-muted">{t.attempts} Versuch(e)</span>
            </li>
          ))}
          {blocked > blockedTasks.length && <li className="py-1.5 text-xs text-ink-muted">… und {blocked - blockedTasks.length} weitere</li>}
        </ul>
      )}
    </Card>
  );
}
