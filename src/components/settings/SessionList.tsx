"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/Button";
import type { SessionListItem } from "@/domain/auth/sessions";

const when = (iso: string): string => new Date(iso).toLocaleString("de-DE", { timeZone: "Europe/Berlin", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" });

/** Angemeldete Geräte mit Abmelden je Gerät. */
export function SessionList({ sessions }: { sessions: SessionListItem[] }) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function end(key: string, body: { id: string } | { others: true }) {
    setBusy(key);
    setError(null);
    const res = await fetch("/api/account/sessions", { method: "DELETE", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    setBusy(null);
    if (!res.ok) {
      const j = (await res.json().catch(() => ({}))) as { error?: string };
      return setError(j.error ?? "Das Gerät konnte nicht abgemeldet werden.");
    }
    router.refresh();
  }

  return (
    <div className="max-w-2xl card">
      {error && <p role="alert" className="m-4 rounded-md bg-stamp-tint/12 p-2 text-sm text-stamp">{error}</p>}
      <ul className="divide-y divide-rule">
        {sessions.map((s) => (
          <li key={s.id} className="flex items-center justify-between gap-4 px-5 py-3">
            <div className="min-w-0">
              <p className="text-sm font-medium text-ink">
                {s.device}
                {s.current && <span className="ml-2 rounded-full bg-pen-wash px-2 py-0.5 text-xs font-semibold text-pen">Dieses Gerät</span>}
              </p>
              <p className="text-xs text-ink-muted">
                Zuletzt aktiv {when(s.lastSeenAt)}, angemeldet mit {s.method}
                {s.ip ? <>, IP <span className="break-all">{s.ip}</span></> : null}
              </p>
            </div>
            {!s.current && (
              <Button variant="secondary" size="sm" disabled={busy !== null} onClick={() => end(s.id, { id: s.id })} aria-label={`${s.device} abmelden`}>
                {busy === s.id ? "…" : "Abmelden"}
              </Button>
            )}
          </li>
        ))}
      </ul>
      {sessions.some((s) => !s.current) && (
        <div className="border-t border-rule px-5 py-3">
          <Button variant="danger-quiet" size="sm" disabled={busy !== null} onClick={() => end("others", { others: true })}>
            {busy === "others" ? "…" : "Alle anderen Geräte abmelden"}
          </Button>
        </div>
      )}
    </div>
  );
}
