"use client";

import { useRouter } from "next/navigation";
import { useRef, useState, type DragEvent } from "react";
import { Button, buttonClass } from "@/components/ui/Button";
import { BankCsvForm, rememberCsvAnswer, type CsvAnswer, type CsvQuestion } from "./BankCsvForm";
import { BankImportResult, type BankImportResultView } from "./BankImportResult";

interface Reply {
  error?: string;
  code?: string;
  supplementPossible?: boolean;
  result?: BankImportResultView;
  csv?: CsvQuestion;
}

interface Question {
  csv: CsvQuestion;
  askColumns: boolean;
  /** Bereits gegebene Antwort, wenn nach den Spalten noch das Konto fehlt. */
  given: CsvAnswer;
}

/** Datei ablegen, Vorschau, uebernehmen (dieselbe Datei). CSV: bei Bedarf Rueckfrage nach Spalten und Konto. */
export function BankUploadForm({ accountingEnabled = false, first = false }: { accountingEnabled?: boolean; /** Noch kein Umsatz da: „Nachlese“ erscheint erst, wenn die Datei schon einmal importiert wurde. */ first?: boolean }) {
  const router = useRouter();
  const [file, setFile] = useState<File | null>(null);
  const [result, setResult] = useState<BankImportResultView | null>(null);
  const [known, setKnown] = useState(false);
  const [question, setQuestion] = useState<Question | null>(null);
  const [answer, setAnswer] = useState<CsvAnswer>({});
  const [signature, setSignature] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [supplement, setSupplement] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  /** Nur die Antwort auf die letzte Anfrage zaehlt (andere Datei inzwischen gewaehlt). */
  const latest = useRef(0);

  async function send(mode: "preview" | "commit", target: File, given: CsvAnswer, options: { supplement: boolean; askColumns?: boolean }) {
    const id = ++latest.current;
    setBusy(true);
    setMessage(null);
    try {
      const body = new FormData();
      body.set("file", target);
      body.set("mode", mode);
      if (given.account) body.set("account", given.account);
      if (options.askColumns) body.set("mapping", "ask");
      else if (given.mapping) body.set("mapping", JSON.stringify(given.mapping));
      if (accountingEnabled && options.supplement) body.set("importMode", "SUPPLEMENT");
      const res = await fetch("/api/bank-statements", { method: "POST", body });
      const data = (await res.json().catch(() => ({}))) as Reply;
      if (id !== latest.current) return;
      if (data.csv) {
        setResult(null);
        setSignature(data.csv.signature);
        setQuestion({ csv: data.csv, askColumns: data.code === "CSV_COLUMNS_UNKNOWN", given: options.askColumns ? { account: given.account } : given });
        return;
      }
      if (data.result) {
        setResult(data.result);
        setQuestion(null);
        setAnswer(given);
      } else if (mode === "preview") setResult(null);
      if (res.status === 409 && data.code === "ALREADY_IMPORTED") {
        setKnown(true);
        setMessage(
          data.supplementPossible === true
            ? "Diese Datei wurde bereits importiert, aber ohne Belastungen. Mit der Option „Nachlese“ lassen sich die Belastungen und Rückgaben nachtragen."
            : "Diese Datei wurde bereits importiert.",
        );
      } else if (!res.ok) {
        setMessage(data.error ?? "Anfrage fehlgeschlagen.");
      } else if (mode === "commit") {
        if (signature) rememberCsvAnswer(signature, given);
        setFile(null);
        if (fileInput.current) fileInput.current.value = "";
        router.refresh();
      }
    } catch {
      if (id === latest.current) setMessage("Anfrage fehlgeschlagen.");
    } finally {
      if (id === latest.current) setBusy(false);
    }
  }

  function choose(next: File | null) {
    if (!next) return;
    setFile(next);
    setResult(null);
    setQuestion(null);
    setAnswer({});
    setSignature(null);
    void send("preview", next, {}, { supplement });
  }

  function onDrop(e: DragEvent) {
    e.preventDefault();
    setDragging(false);
    choose(e.dataTransfer.files[0] ?? null);
  }

  const canCommit = file !== null && result !== null && result.status === "preview" && result.duplicateOf === null && result.importedCount > 0;
  const supplementHint = result?.duplicateOf?.supplementPossible === true && accountingEnabled && !supplement;

  return (
    <div className="space-y-4 text-sm">
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={onDrop}
        className={`flex flex-col items-center gap-2 rounded-[var(--radius-card)] border border-dashed px-4 py-6 text-center ${dragging ? "border-pen bg-pen-wash" : "border-rule-strong bg-paper"}`}
      >
        <label htmlFor="bank-file" className="sr-only">
          Kontoauszug (CAMT oder CSV)
        </label>
        <input id="bank-file" ref={fileInput} type="file" accept=".xml,.csv,.txt,text/xml,application/xml,text/csv,text/plain" className="sr-only" tabIndex={-1} onChange={(e) => choose(e.target.files?.[0] ?? null)} />
        <button type="button" disabled={busy} onClick={() => fileInput.current?.click()} className={buttonClass("secondary")}>
          Datei auswählen
        </button>
        <p className="max-w-full text-ink-muted [overflow-wrap:anywhere]">{file ? file.name : "oder hier ablegen. CAMT (XML) oder CSV, höchstens 10 MB."}</p>
      </div>
      {accountingEnabled && (!first || known || supplement || result?.duplicateOf) && (
        <label className="flex items-start gap-2 text-ink-soft">
          <input
            type="checkbox"
            checked={supplement}
            className="mt-0.5 accent-pen"
            onChange={(e) => {
              setSupplement(e.target.checked);
              setResult(null);
              if (file && !question) void send("preview", file, answer, { supplement: e.target.checked });
            }}
          />
          Nachlese (Belastungen und Rückgaben einer bereits importierten Datei nachtragen)
        </label>
      )}
      <div aria-live="polite" className="space-y-3 empty:hidden">
        {busy && !question ? <p className="text-ink-muted">Datei wird gelesen …</p> : null}
        {message ? <p className="rounded-md border border-stamp/30 bg-stamp/10 px-3 py-2 text-stamp">{message}</p> : null}
        {supplementHint ? <p className="text-ink-soft">Die Datei kann mit der Option „Nachlese“ ergänzt werden: Belastungen und Rückgaben eigener Zahlungen werden nachgetragen.</p> : null}
      </div>
      {question && file ? (
        <BankCsvForm
          key={`${question.csv.signature}-${question.askColumns}`}
          question={question.csv}
          askColumns={question.askColumns}
          busy={busy}
          onSubmit={(a) => void send("preview", file, { ...question.given, ...a }, { supplement })}
        />
      ) : null}
      {result ? <BankImportResult result={result} /> : null}
      {canCommit || (file && result?.status === "preview" && result.format === "CSV") ? (
        <div className="flex flex-wrap items-center gap-3">
          {canCommit ? (
            <Button variant="primary" disabled={busy} onClick={() => void send("commit", file, answer, { supplement })}>
              {result.importedCount === 1 ? "1 Umsatz" : `${result.importedCount} Umsätze`} {supplement ? "nachtragen" : "importieren"}
            </Button>
          ) : null}
          {result?.format === "CSV" ? (
            <Button variant="quiet" disabled={busy} onClick={() => void send("preview", file!, answer, { supplement, askColumns: true })}>
              Stimmt nicht? Spalten selbst zuordnen
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
