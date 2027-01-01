"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { buttonClass } from "@/components/ui/Button";

const ALL_SCOPES = ["read", "write", "send", "admin"] as const;
type Scope = (typeof ALL_SCOPES)[number];
const SCOPE_LABELS: Record<Scope, string> = { read: "Lesen", write: "Schreiben", send: "Versenden", admin: "Verwalten" };

interface KeyRow {
  id: string;
  name: string;
  prefix: string;
  scopes: Scope[];
  lastUsedAt: string | null;
  expiresAt: string | null;
  revokedAt: string | null;
  createdAt: string;
}

function fmt(iso: string | null): string {
  if (!iso) return "—";
  return new Date(iso).toLocaleString("de-DE", { timeZone: "Europe/Berlin" });
}

/**
 * Einstellungen -> API (Phase 10, Task 1): Liste der API-Schlüssel + Anlegen-Dialog,
 * der das Klartext-Token EINMALIG anzeigt (danach nur noch der Praefix in der Liste).
 * Widerrufen mit Bestaetigung, analog DunningStagesEditor (Muster fuer Loeschen).
 */
export function ApiKeysManager({ initialKeys }: { initialKeys: KeyRow[] }) {
  const router = useRouter();
  const [keys, setKeys] = useState(initialKeys);
  const [name, setName] = useState("");
  const [scopes, setScopes] = useState<Scope[]>(["read"]);
  const [expiresAt, setExpiresAt] = useState("");
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [newToken, setNewToken] = useState<string | null>(null);

  function toggleScope(s: Scope) {
    setScopes((cur) => (cur.includes(s) ? cur.filter((x) => x !== s) : [...cur, s]));
  }

  async function create() {
    setError(null);
    if (!name.trim()) {
      setError("Name ist erforderlich.");
      return;
    }
    if (scopes.length === 0) {
      setError("Mindestens ein Scope ist erforderlich.");
      return;
    }
    setCreating(true);
    const res = await fetch("/api/api-keys", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: name.trim(), scopes, expiresAt: expiresAt ? new Date(expiresAt).toISOString() : null }),
    });
    setCreating(false);
    if (!res.ok) {
      const j = (await res.json().catch(() => ({}))) as { error?: string };
      setError(j.error ?? "Anlegen fehlgeschlagen.");
      return;
    }
    const j = (await res.json()) as { key: KeyRow & { token: string } };
    setNewToken(j.key.token);
    setName("");
    setScopes(["read"]);
    setExpiresAt("");
    router.refresh();
    setKeys((cur) => [{ ...j.key }, ...cur]);
  }

  async function revoke(id: string) {
    if (!confirm("Diesen API-Schlüssel wirklich widerrufen? Er kann danach nicht mehr verwendet werden.")) return;
    setBusyId(id);
    const res = await fetch(`/api/api-keys/${id}`, { method: "DELETE" });
    setBusyId(null);
    if (!res.ok) {
      const j = (await res.json().catch(() => ({}))) as { error?: string };
      setError(j.error ?? "Widerrufen fehlgeschlagen.");
      return;
    }
    setKeys((cur) => cur.map((k) => (k.id === id ? { ...k, revokedAt: new Date().toISOString() } : k)));
    router.refresh();
  }

  return (
    <div className="space-y-4">
      {newToken && (
        <div className="rounded bg-seal-tint/12 p-3 text-sm">
          <p className="font-semibold text-seal">Token — nur jetzt sichtbar, danach nicht mehr abrufbar:</p>
          <code className="mt-1 block break-all rounded bg-sheet p-2 text-xs">{newToken}</code>
          <button type="button" onClick={() => setNewToken(null)} className="mt-2 text-xs font-medium text-seal underline">
            Verstanden, ausblenden
          </button>
        </div>
      )}

      <div className="flex flex-wrap items-end gap-3 card p-5">
        <div>
          <label htmlFor="api-name" className="block text-xs font-medium text-ink-soft">Name</label>
          <input
            id="api-name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="z. B. Buchhaltungs-Integration"
            className="mt-1 rounded border border-rule-strong px-2 py-1 text-sm"
          />
        </div>
        <div>
          <span className="block text-xs font-medium text-ink-soft">Darf</span>
          <div className="mt-1 flex min-h-9 flex-wrap items-center gap-x-4 gap-y-2">
            {ALL_SCOPES.map((s) => (
              <label key={s} className="flex min-h-6 items-center gap-2 text-sm">
                <input type="checkbox" checked={scopes.includes(s)} onChange={() => toggleScope(s)} />
                {SCOPE_LABELS[s]}
              </label>
            ))}
          </div>
        </div>
        <div>
          <label htmlFor="api-ablauf" className="block text-xs font-medium text-ink-soft">Läuft ab (optional)</label>
          <input id="api-ablauf" type="date" value={expiresAt} onChange={(e) => setExpiresAt(e.target.value)} className="mt-1 rounded-[var(--radius-control)] border border-rule-strong px-2 py-1 text-sm" />
        </div>
        <button
          type="button"
          onClick={create}
          disabled={creating}
          className={buttonClass("primary", "sm")}
        >
          {creating ? "Wird angelegt…" : "Anlegen"}
        </button>
      </div>
      {error && <p className="text-sm text-stamp">{error}</p>}

      <div tabIndex={0} role="region" aria-label="API-Schlüssel" className="overflow-x-auto card p-3">
        <table className="w-full text-sm">
          <thead>
            <tr className="text-left text-xs text-ink-muted">
              <th className="px-2 py-2">Name</th>
              <th className="px-2 py-2">Präfix</th>
              <th className="px-2 py-2">Darf</th>
              <th className="px-2 py-2">Zuletzt genutzt</th>
              <th className="px-2 py-2">Läuft ab</th>
              <th className="px-2 py-2">Status</th>
              <th className="py-1"><span className="sr-only">Aktion</span></th>
            </tr>
          </thead>
          <tbody>
            {keys.map((k) => (
              <tr key={k.id} className="border-t border-rule">
                <td className="px-2 py-2">{k.name}</td>
                <td className="px-2 py-2 font-mono text-xs">oig_{k.prefix}…</td>
                <td className="px-2 py-2">{k.scopes.map((s) => SCOPE_LABELS[s as Scope] ?? s).join(", ")}</td>
                <td className="px-2 py-2">{fmt(k.lastUsedAt)}</td>
                <td className="px-2 py-2">{fmt(k.expiresAt)}</td>
                <td className="px-2 py-2">{k.revokedAt ? "widerrufen" : "aktiv"}</td>
                <td className="py-1 text-right">
                  {!k.revokedAt && (
                    <button type="button" onClick={() => revoke(k.id)} disabled={busyId === k.id} className="text-xs font-medium text-stamp underline disabled:opacity-50">
                      Widerrufen
                    </button>
                  )}
                </td>
              </tr>
            ))}
            {keys.length === 0 && (
              <tr>
                <td colSpan={7} className="py-3 text-center text-ink-muted">
                  Noch keine API-Schlüssel.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
