"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { extractIncomingAction, setIncomingDocTypeAction } from "@/app/eingang/actions";
import { Button } from "@/components/ui/Button";
import { extractionErrorText } from "@/components/extraction/extraction-ui";
import { DOC_TYPE_OPTIONS, EXTRACTION_SOURCE_LABEL, EXTRACTION_STATUS_LABEL, formatReceivedAt } from "./incoming-ui";

export interface AiAvailability {
  enabled: boolean;
  host: string | null;
  usedToday: number;
  dailyLimit: number;
}

export interface ExtractionRunView {
  id: string;
  source: string;
  status: string;
  reason: string | null;
  createdAt: string;
}

interface Props {
  id: string;
  docType: string;
  /** Beleg ist noch in Neu oder Geprüft. */
  editable: boolean;
  /** Beleg ohne E-Rechnung (Art OTHER): nur dann KI-Auslesen und freie Wahl des Belegtyps. */
  plain: boolean;
  ai: AiAvailability;
  runs: ExtractionRunView[];
}

/** Belegtyp und Auslesen eines Belegs. Das Auslesen liefert nur Vorschläge für die Kopfdaten; nichts wird ohne Speichern übernommen. */
export function IncomingBelegPanel({ id, docType, editable, plain, ai, runs }: Props) {
  const router = useRouter();
  const [busy, setBusy] = useState<"type" | "LOCAL" | "AI" | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function changeType(value: string) {
    setBusy("type");
    setError(null);
    setMessage(null);
    try {
      const r = await setIncomingDocTypeAction(id, value);
      if (!r.ok) setError(r.error);
      else router.refresh();
    } catch {
      setError("Der Belegtyp konnte nicht gespeichert werden.");
    } finally {
      setBusy(null);
    }
  }

  async function extract(mode: "LOCAL" | "AI") {
    setBusy(mode);
    setError(null);
    setMessage(null);
    try {
      const r = await extractIncomingAction(id, { mode });
      if (!r.ok) setError(r.error);
      else if (r.data.status === "FAILED") setError(extractionErrorText(r.data.reason));
      else if (r.data.status === "EMPTY") setMessage("Es wurden keine Angaben gefunden.");
      else setMessage("Auslesen abgeschlossen. Die Vorschläge stehen unter „Angaben zum Beleg“ und werden erst mit dem Speichern übernommen.");
      router.refresh();
    } catch {
      setError("Das Auslesen konnte nicht ausgeführt werden.");
    } finally {
      setBusy(null);
    }
  }

  return (
    <section aria-label="Belegtyp und Auslesen" className="space-y-3 rounded-md border border-rule bg-paper p-4 text-sm">
      <h2 className="text-base font-medium text-ink">Belegtyp und Auslesen</h2>
      <label className="flex flex-wrap items-center gap-2">
        <span className="font-medium text-ink-soft">Belegtyp</span>
        <select
          value={docType}
          disabled={!editable || !plain || busy !== null}
          onChange={(e) => void changeType(e.target.value)}
          className="rounded-md border border-rule-strong bg-sheet px-2 py-1.5 text-sm"
        >
          {DOC_TYPE_OPTIONS.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
      </label>
      {!plain ? <p className="text-xs text-ink-muted">Bei einer E-Rechnung folgt der Belegtyp aus der Datei.</p> : null}
      {plain && !editable ? <p className="text-xs text-ink-muted">Gesperrt — zuerst zurücksetzen.</p> : null}

      {plain && editable ? (
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="secondary" disabled={busy !== null} onClick={() => void extract("LOCAL")}>
              {busy === "LOCAL" ? "Wird gelesen …" : "Text neu auslesen"}
            </Button>
            {ai.enabled ? (
              <Button variant="secondary" disabled={busy !== null || ai.usedToday >= ai.dailyLimit} onClick={() => void extract("AI")}>
                {busy === "AI" ? "Wird gelesen …" : "Mit KI auslesen"}
              </Button>
            ) : null}
          </div>
          {ai.enabled ? (
            <p className="text-xs text-ink-muted">
              Der Beleg wird zum Auslesen an {ai.host ?? "den eingetragenen Endpunkt"} übertragen. Heute {ai.usedToday} von {ai.dailyLimit}.
            </p>
          ) : null}
        </div>
      ) : null}

      {runs.length > 0 ? (
        <ul aria-label="Ausleseergebnisse" className="space-y-0.5 text-xs text-ink-muted">
          {runs.map((r) => (
            <li key={r.id}>
              {EXTRACTION_SOURCE_LABEL[r.source] ?? r.source}: {EXTRACTION_STATUS_LABEL[r.status] ?? r.status} · {formatReceivedAt(r.createdAt)}
            </li>
          ))}
        </ul>
      ) : null}
      {message ? (
        <p role="status" className="text-ink-soft">
          {message}
        </p>
      ) : null}
      <p role="alert" className={error ? "rounded-md border border-red-300 bg-red-50 px-3 py-2 text-red-900" : "sr-only"}>
        {error}
      </p>
    </section>
  );
}
