"use client";

/**
 * Adresse ausprobieren, mit dem eigenen Schluessel. Der Schluessel bleibt nur im Arbeitsspeicher dieser Seite: nicht im Speicher des
 * Browsers, nicht in der Adresse. `credentials: "omit"`, damit wirklich die Rechte des Schluessels zaehlen und nicht die Anmeldung.
 */
import { useState } from "react";
import type { DocDetail } from "@/api/doc-view";
import { inputCls } from "@/components/forms/fields";
import { Button } from "@/components/ui/Button";
import { curlCommand, fillPath } from "@/lib/api-curl";
import { CopyBlock } from "./CopyBlock";
import { StatusChip } from "./StatusChip";

interface Answer {
  status: number;
  ms: number;
  requestId: string | null;
  text: string;
}

async function readAnswer(res: Response): Promise<string> {
  const type = res.headers.get("content-type") ?? "";
  if (type.includes("json")) return JSON.stringify(await res.json(), null, 2).slice(0, 100_000);
  if (type.startsWith("text/") || type.includes("xml")) return (await res.text()).slice(0, 100_000);
  const blob = await res.blob();
  return `Datei (${type || "unbekannt"}), ${Math.max(1, Math.round(blob.size / 1024)).toLocaleString("de-DE")} KB`;
}

export function TryIt({ op, baseUrl }: { op: DocDetail; baseUrl: string }) {
  const [params, setParams] = useState<Record<string, string>>({});
  const [query, setQuery] = useState("");
  const [body, setBody] = useState(op.bodyExample ?? "");
  const [key, setKey] = useState("");
  const [sure, setSure] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [answer, setAnswer] = useState<Answer | null>(null);

  const reading = op.scope === "read";
  const search = query.trim().replace(/^\?/, "");
  const target = `${fillPath(op.path, params)}${search ? `?${search}` : ""}`;
  const hasBody = op.bodyExample !== null;

  async function send() {
    setError(null);
    const missing = op.pathParams.find((p) => !params[p.name]?.trim());
    if (missing) return setError(`Bitte „${missing.name}“ ausfüllen.`);
    if (!key.trim().startsWith("oig_")) return setError("Bitte deinen API-Schlüssel eintragen. Er beginnt mit oig_.");
    if (hasBody) {
      try {
        JSON.parse(body);
      } catch {
        return setError("Die Daten sind kein gültiges JSON. Oft fehlt ein Komma oder ein Anführungszeichen.");
      }
    }
    setBusy(true);
    setAnswer(null);
    const start = performance.now();
    try {
      const res = await fetch(target, {
        method: op.method,
        credentials: "omit",
        cache: "no-store",
        headers: { authorization: `Bearer ${key.trim()}`, ...(hasBody ? { "content-type": "application/json" } : {}) },
        ...(hasBody ? { body } : {}),
      });
      const ms = Math.round(performance.now() - start);
      setAnswer({ status: res.status, ms, requestId: res.headers.get("x-request-id"), text: await readAnswer(res) });
    } catch {
      setError("Keine Verbindung. Bitte noch einmal versuchen.");
    } finally {
      setBusy(false);
      setSure(false);
    }
  }

  return (
    <div className="space-y-4">
      <CopyBlock label="Befehl für die Kommandozeile" text={curlCommand({ method: op.method, url: baseUrl + target, body: hasBody ? body : null })} />
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          void send();
        }}
      >
        <div className="grid gap-4 sm:grid-cols-2">
          {op.pathParams.map((p) => (
            <label key={p.name} className="flex flex-col gap-1 text-sm">
              <span className="font-medium text-ink-soft">{p.name}</span>
              <input className={inputCls} value={params[p.name] ?? ""} placeholder="Kennung des Datensatzes" onChange={(e) => setParams({ ...params, [p.name]: e.target.value })} />
            </label>
          ))}
          {op.queryParams.length > 0 && (
            <label className="flex flex-col gap-1 text-sm">
              <span className="font-medium text-ink-soft">Filter (optional)</span>
              <input className={inputCls} value={query} placeholder={`z. B. ${op.queryParams.some((p) => p.name === "limit") ? "limit=5" : `${op.queryParams[0]!.name}=`}`} onChange={(e) => setQuery(e.target.value)} />
            </label>
          )}
          <label className="flex flex-col gap-1 text-sm">
            <span className="font-medium text-ink-soft">Dein API-Schlüssel</span>
            <input type="password" autoComplete="off" spellCheck={false} className={inputCls} value={key} placeholder="oig_…" onChange={(e) => setKey(e.target.value)} />
            <span className="text-xs text-ink-muted">Er wird nicht gespeichert und ist weg, sobald du die Seite verlässt.</span>
          </label>
        </div>
        {hasBody && (
          <label className="flex flex-col gap-1 text-sm">
            <span className="font-medium text-ink-soft">Daten (JSON)</span>
            <textarea rows={Math.min(16, body.split("\n").length + 1)} spellCheck={false} className={`${inputCls} font-mono text-xs`} value={body} onChange={(e) => setBody(e.target.value)} />
          </label>
        )}
        {!reading && (
          <label className="flex gap-3 rounded-md bg-seal-tint/12 p-3 text-sm text-ink">
            <input type="checkbox" className="mt-0.5 h-4 w-4 shrink-0" checked={sure} onChange={(e) => setSure(e.target.checked)} />
            <span>
              <span className="block font-medium">Ja, das ändert meine echten Daten.</span>
              Es gibt hier keine Testumgebung. Festschreiben, Stornieren und Versenden lassen sich nicht zurücknehmen.
            </span>
          </label>
        )}
        {error && (
          <p role="alert" className="text-sm text-stamp">
            {error}
          </p>
        )}
        <Button type="submit" variant="primary" disabled={busy || (!reading && !sure)}>
          {busy ? "Läuft…" : "Ausprobieren"}
        </Button>
      </form>
      {answer && (
        <div role="status" className="space-y-2">
          <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-ink-muted">
            <StatusChip status={answer.status} />
            {answer.ms} ms
            {answer.requestId && <span className="[overflow-wrap:anywhere]">Kennung {answer.requestId}</span>}
          </p>
          <CopyBlock label="Antwort" text={answer.text} />
        </div>
      )}
    </div>
  );
}
