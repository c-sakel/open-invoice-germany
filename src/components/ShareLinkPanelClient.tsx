"use client";

import { IfAllowed } from "@/components/auth/RoleProvider";
import { useRef, useState } from "react";
import { useRouter } from "next/navigation";

export interface ShareLinkRow {
  id: string;
  createdAt: string;
  expiresAt: string;
  revokedAt: string | null;
  viewCount: number;
  lastViewedAt: string | null;
  decidedAt: string | null;
  decision: string | null;
  deciderName: string | null;
}

function deDateTime(iso: string | null): string {
  if (!iso) return "—";
  return new Intl.DateTimeFormat("de-DE", { dateStyle: "medium", timeStyle: "short", timeZone: "Europe/Berlin" }).format(new Date(iso));
}

function statusLabel(l: ShareLinkRow): string {
  if (l.revokedAt) return "Widerrufen";
  if (l.decidedAt) return l.decision === "ACCEPTED" ? "Angenommen" : "Abgelehnt";
  if (new Date(l.expiresAt).getTime() < Date.now()) return "Abgelaufen";
  return "Aktiv";
}

/** Interaktiver Teil des Annahme-Link-Panels: erzeugen, kopieren, widerrufen. */
export function ShareLinkPanelClient({ documentId, initialLinks }: { documentId: string; initialLinks: ShareLinkRow[] }) {
  const router = useRouter();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [newUrl, setNewUrl] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [revealing, setRevealing] = useState<string | null>(null);

  async function createLink() {
    setCreating(true);
    setError(null);
    setNewUrl(null);
    setCopied(false);
    try {
      const res = await fetch(`/api/documents/${documentId}/share-links`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      });
      const j = await res.json();
      if (!res.ok) {
        setError(j.error ?? "Link konnte nicht erzeugt werden.");
        return;
      }
      setNewUrl(j.url);
      dialogRef.current?.showModal();
      router.refresh();
    } catch {
      setError("Link konnte nicht erzeugt werden.");
    } finally {
      setCreating(false);
    }
  }

  /** Adjudikation Task-1: Klartext-URL eines bestehenden Links ueber die Betreiber-Route abrufen (statt neu zu minten). */
  async function reveal(id: string) {
    setRevealing(id);
    setError(null);
    setNewUrl(null);
    setCopied(false);
    try {
      const res = await fetch(`/api/documents/${documentId}/share-links/${id}/token`);
      const j = await res.json();
      if (!res.ok) {
        setError(j.error ?? "Link konnte nicht angezeigt werden.");
        return;
      }
      setNewUrl(j.url);
      dialogRef.current?.showModal();
    } catch {
      setError("Link konnte nicht angezeigt werden.");
    } finally {
      setRevealing(null);
    }
  }

  async function revoke(id: string) {
    if (!confirm("Diesen Link wirklich widerrufen? Er kann danach nicht mehr geöffnet werden.")) return;
    await fetch(`/api/documents/${documentId}/share-links/${id}`, { method: "DELETE" });
    router.refresh();
  }

  async function copy() {
    if (!newUrl) return;
    try {
      await navigator.clipboard.writeText(newUrl);
      setCopied(true);
    } catch {
      inputRef.current?.select();
    }
  }

  return (
    <div className="rounded-[var(--radius-card)] border border-rule bg-sheet p-4 text-sm">
      <div className="mb-3 flex items-center justify-between">
        <h2 className="font-semibold text-ink">Annahme-Link</h2>
        <IfAllowed>
          <button
            type="button"
            onClick={createLink}
            disabled={creating}
            className="rounded-md border border-rule-strong bg-sheet px-3 py-1.5 text-sm font-medium text-ink-soft hover:bg-paper disabled:opacity-60"
          >
            {creating ? "Erzeuge…" : "Link erzeugen"}
          </button>
        </IfAllowed>
      </div>

      {error && <div className="mb-3 rounded-md border border-stamp/30 bg-stamp/10 p-3 text-sm text-stamp">{error}</div>}

      {initialLinks.length === 0 ? (
        <p className="text-ink-muted">Noch kein Link erzeugt.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead className="text-left uppercase tracking-wide text-ink-muted">
              <tr>
                <th className="py-1 pr-2">Erstellt</th>
                <th className="py-1 pr-2">Läuft ab</th>
                <th className="py-1 pr-2">Aufrufe</th>
                <th className="py-1 pr-2">Status</th>
                <th className="py-1 pr-2">Entscheider</th>
                <th className="py-1"></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-rule">
              {initialLinks.map((l) => (
                <tr key={l.id}>
                  <td className="py-1.5 pr-2 text-ink-soft">{deDateTime(l.createdAt)}</td>
                  <td className="py-1.5 pr-2 text-ink-soft">{deDateTime(l.expiresAt)}</td>
                  <td className="tabular py-1.5 pr-2 text-ink-soft">{l.viewCount}</td>
                  <td className="py-1.5 pr-2 text-ink-soft">{statusLabel(l)}</td>
                  <td className="py-1.5 pr-2 text-ink-soft">{l.deciderName ?? "—"}</td>
                  <td className="py-1.5 text-right space-x-3">
                    <IfAllowed>
                      {statusLabel(l) === "Aktiv" && (
                        <button
                          type="button"
                          onClick={() => reveal(l.id)}
                          disabled={revealing === l.id}
                          className="text-pen hover:underline disabled:opacity-60"
                        >
                          {revealing === l.id ? "Lade…" : "Link anzeigen"}
                        </button>
                      )}
                      {!l.revokedAt && !l.decidedAt && (
                        <button type="button" onClick={() => revoke(l.id)} className="text-stamp hover:underline">
                          Widerrufen
                        </button>
                      )}
                    </IfAllowed>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <dialog ref={dialogRef} className="w-full max-w-lg rounded-lg border border-rule p-5 backdrop:bg-ink/40">
        <h3 className="mb-2 font-semibold text-ink">Annahme-Link</h3>
        <p className="mb-3 text-sm text-ink-soft">
          Solange der Link gültig ist, kann er hier jederzeit erneut angezeigt werden (Klartext-Token verschlüsselt gespeichert).
        </p>
        <div className="mb-3 flex items-center gap-2">
          <input
            ref={inputRef}
            readOnly
            value={newUrl ?? ""}
            className="w-full rounded-md border border-rule-strong px-3 py-2 text-sm"
            onFocus={(e) => e.currentTarget.select()}
          />
          <button type="button" onClick={copy} className="whitespace-nowrap rounded-md border border-rule-strong bg-sheet px-3 py-2 text-sm font-medium text-ink-soft hover:bg-paper">
            {copied ? "Kopiert" : "Kopieren"}
          </button>
        </div>
        <button type="button" onClick={() => dialogRef.current?.close()} className="rounded-md bg-pen px-4 py-2 text-sm font-medium text-on-accent hover:bg-pen-strong">
          Schließen
        </button>
      </dialog>
    </div>
  );
}
