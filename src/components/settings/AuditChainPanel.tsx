"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/Button";
import { isConfirmableReason, RESTORE_REASON_MAX, RESTORE_REASON_MIN } from "@/domain/audit/chain-text";

interface CheckResult {
  valid: boolean;
  entries: number;
  reason: string | null;
  message: string | null;
  anchorFile: string;
}

const PENDING_TEXT = "Die letzte Prüfung hat ergeben: Die Datenbank passt nicht zum letzten Prüfstand im Belegarchiv. Starte die Prüfung neu, um die Einzelheiten zu sehen, oder bestätige eine zurückgespielte Sicherung.";

async function post(url: string, body?: unknown): Promise<{ data?: CheckResult; error?: string }> {
  try {
    const res = await fetch(url, { method: "POST", ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }) });
    const json = (await res.json().catch(() => ({}))) as { data?: CheckResult; error?: string };
    return res.ok && json.data ? { data: json.data } : { error: json.error ?? "Die Prüfung hat nicht geklappt. Versuche es noch einmal." };
  } catch {
    return { error: "Keine Verbindung zum Programm. Versuche es noch einmal." };
  }
}

/**
 * Protokollpruefung sofort starten und, nach einer Ruecksicherung, den neuen Stand mit einer Begruendung bestaetigen.
 */
export function AuditChainPanel() {
  const router = useRouter();
  const [busy, setBusy] = useState<"check" | "confirm" | null>(null);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [confirmable, setConfirmable] = useState(false);
  const [reason, setReason] = useState("");

  // Steht der Befund noch aus (etwa aus der woechentlichen Pruefung), ist die Bestaetigung sofort erreichbar.
  useEffect(() => {
    const ctrl = new AbortController();
    void (async () => {
      try {
        const res = await fetch("/api/settings/audit/chain?limit=1", { signal: ctrl.signal });
        const json = (await res.json()) as { data?: { valid: boolean; reason: string | null }[] };
        const last = res.ok ? json.data?.[0] : undefined;
        if (last && !last.valid && isConfirmableReason(last.reason)) {
          setConfirmable(true);
          setMessage((m) => m ?? { ok: false, text: PENDING_TEXT });
        }
      } catch {
        // Nur ein Komfort: Ohne Antwort zeigt erst die naechste Pruefung den Befund.
      }
    })();
    return () => ctrl.abort();
  }, []);

  function show(r: { data?: CheckResult; error?: string }, okText: string) {
    if (!r.data) {
      setMessage({ ok: false, text: r.error ?? "" });
      return;
    }
    const d = r.data;
    const entries = `${d.entries.toLocaleString("de-DE")} ${d.entries === 1 ? "Eintrag" : "Einträge"}`;
    const note = d.valid && d.anchorFile === "FAILED" ? " Der Prüfstand konnte aber nicht im Belegarchiv abgelegt werden. Prüfe, ob der Ordner des Archivs erreichbar ist." : "";
    setMessage(d.valid ? { ok: note === "", text: `${okText} (${entries}).${note}` } : { ok: false, text: d.message ?? "Das Änderungsprotokoll wurde verändert." });
    setConfirmable(!d.valid && isConfirmableReason(d.reason));
    router.refresh();
  }

  async function check() {
    setBusy("check");
    show(await post("/api/settings/audit/chain"), "Alles unverändert");
    setBusy(null);
  }

  async function confirm(e: React.FormEvent) {
    e.preventDefault();
    setBusy("confirm");
    const r = await post("/api/settings/audit/chain/confirm", { reason });
    show(r, "Bestätigt, der jetzige Stand ist der neue Prüfstand");
    if (r.data) setReason("");
    setBusy(null);
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-3">
        <Button variant="primary" size="sm" onClick={check} disabled={busy !== null}>
          {busy === "check" ? "Prüfe …" : "Jetzt prüfen"}
        </Button>
        {message && (
          <p role="status" className={`max-w-3xl text-sm ${message.ok ? "text-ledger" : "text-stamp"}`}>
            {message.text}
          </p>
        )}
      </div>
      {confirmable && (
        <form onSubmit={confirm} className="card max-w-3xl space-y-3 p-4" data-testid="restore-confirm">
          <h3 className="font-semibold">Hast du eine Sicherung zurückgespielt?</h3>
          <p className="text-sm text-ink-soft">
            Dann bestätige das mit einer Begründung. Sie steht danach mit deinem Namen im Änderungsprotokoll und im Belegarchiv und lässt sich nicht mehr ändern. Was seit der Sicherung eingegeben wurde, fehlt und muss neu erfasst werden.
          </p>
          <label className="block text-sm">
            <span className="mb-1 block font-medium">Begründung</span>
            <textarea
              className="min-h-20 w-full rounded border border-rule-strong px-3 py-2"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              minLength={RESTORE_REASON_MIN}
              maxLength={RESTORE_REASON_MAX}
              required
              placeholder="Zum Beispiel: Festplatte defekt, Sicherung vom Vortag eingespielt"
            />
          </label>
          <Button variant="secondary" size="sm" type="submit" disabled={busy !== null || reason.trim().length < RESTORE_REASON_MIN}>
            {busy === "confirm" ? "Bestätige …" : "Rücksicherung bestätigen"}
          </Button>
        </form>
      )}
    </div>
  );
}
