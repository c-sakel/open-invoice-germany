"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { buttonClass } from "@/components/ui/Button";

interface Run {
  id: string;
  job: string;
  trigger: string;
  status: string;
  startedAt: string;
  finishedAt: string | null;
  summaryJson: string | null;
  error: string | null;
}

const JOB_LABELS: Record<string, string> = {
  fx: "Wechselkurse",
  recurring: "Wiederkehrende Rechnungen",
  "auto-send": "Abo-Rechnungen versenden",
  dunning: "Mahnungen",
  postal: "Postversand",
  archive: "Belegarchiv",
  mailbox: "Rechnungs-Postfach",
  plugins: "Belegquellen",
  shops: "Onlineshops",
  extraction: "Belege auslesen",
  "bank-fetch": "Kontoabruf",
  "online-payments": "Online-Zahlungen",
  "payment-rules": "Regeln nach Zahlungseingang",
  accounting: "Buchen",
  reports: "Auswertungen an die Steuerberatung",
  notifications: "Benachrichtigungen",
  webhooks: "Webhooks",
  audit: "Änderungsprotokoll prüfen",
  "external-archive": "Zweites Archiv",
  cleanup: "Aufräumen",
};
const STATUS_LABELS: Record<string, string> = { RUNNING: "läuft", OK: "erledigt", FAILED: "Fehler" };

function duration(run: Run): string {
  if (!run.finishedAt) return "—";
  const ms = new Date(run.finishedAt).getTime() - new Date(run.startedAt).getTime();
  return ms < 1000 ? "unter 1 s" : `${Math.round(ms / 1000)} s`;
}

const STATUS_CLS: Record<string, string> = {
  RUNNING: "bg-pen-wash text-pen",
  OK: "bg-ledger-tint/12 text-ledger",
  FAILED: "bg-stamp-tint/12 text-stamp",
};

function deDateTime(iso: string | null) {
  return iso ? new Intl.DateTimeFormat("de-DE", { dateStyle: "short", timeStyle: "medium", timeZone: "Europe/Berlin" }).format(new Date(iso)) : "—";
}

/** Task 4: "Jetzt pruefen"-Knopf + Protokoll der letzten Laeufe — nutzt die bereits in
 *  Task 3 vorhandenen Routen (/api/scheduler/run, /api/scheduler/runs), keine neue Logik. */
export function SchedulerRunsTable({ initialRuns }: { initialRuns: Run[] }) {
  const router = useRouter();
  const [runs, setRuns] = useState(initialRuns);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function runNow() {
    setBusy(true);
    setError(null);
    const res = await fetch("/api/scheduler/run", { method: "POST" });
    if (!res.ok && res.status !== 207) {
      const j = (await res.json().catch(() => ({}))) as { error?: string };
      setError(j.error ?? "Lauf fehlgeschlagen.");
      setBusy(false);
      return;
    }
    const refreshed = await fetch("/api/scheduler/runs");
    if (refreshed.ok) {
      const j = (await refreshed.json()) as { runs: Run[] };
      setRuns(j.runs);
    }
    setBusy(false);
    router.refresh();
  }

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-3">
        <button type="button" onClick={runNow} disabled={busy} className={buttonClass("primary")}>
          {busy ? "Läuft…" : "Jetzt prüfen"}
        </button>
        {error && <span className="text-xs text-stamp">{error}</span>}
      </div>

      <div tabIndex={0} role="region" aria-label="Letzte Läufe" className="overflow-x-auto card p-2 sm:p-3">
        <table className="w-full text-sm">
          <thead className="text-left text-xs text-ink-muted">
            <tr>
              <th className="px-3 py-2">Aufgabe</th>
              <th className="px-3 py-2">Auslöser</th>
              <th className="px-3 py-2">Status</th>
              <th className="px-3 py-2">Gestartet</th>
              <th className="px-3 py-2">Dauer</th>
              <th className="px-3 py-2">Ergebnis</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-rule">
            {runs.map((r) => (
              <tr key={r.id}>
                <td className="px-3 py-2 font-medium text-ink">{JOB_LABELS[r.job] ?? r.job}</td>
                <td className="px-3 py-2 text-ink-soft">{r.trigger === "SCHEDULER" || r.trigger === "CRON" ? "Automatisch" : r.trigger === "MANUAL" ? "Von Hand" : r.trigger}</td>
                <td className="px-3 py-2">
                  <span className={`inline-block rounded-full px-2.5 py-0.5 text-xs font-medium ${STATUS_CLS[r.status] ?? "bg-well text-ink-soft"}`}>{STATUS_LABELS[r.status] ?? r.status}</span>
                </td>
                <td className="px-3 py-2 text-ink-soft">{deDateTime(r.startedAt)}</td>
                <td className="px-3 py-2 text-ink-soft">{duration(r)}</td>
                <td className="px-3 py-2 text-xs text-ink-muted">
                  {r.error && <p className="break-words text-stamp">{r.error}</p>}
                  {r.summaryJson && r.summaryJson !== "{}" ? (
                    <details>
                      <summary className="cursor-pointer">Einzelheiten</summary>
                      <code className="mt-1 block max-w-sm break-all">{r.summaryJson}</code>
                    </details>
                  ) : r.error ? null : (
                    "—"
                  )}
                </td>
              </tr>
            ))}
            {runs.length === 0 && (
              <tr>
                <td colSpan={6} className="px-3 py-6 text-center text-ink-muted">
                  Noch keine Läufe protokolliert.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
