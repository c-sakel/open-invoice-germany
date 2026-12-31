"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState, type DragEvent } from "react";
import { Button, buttonClass } from "@/components/ui/Button";
import { MAX_UPLOAD_FILES, planUploads } from "@/components/incoming/incoming-ui";
import { checkAllLabel, readUploadReply, type IncomeUploadOutcome } from "./income-ui";

interface Entry {
  name: string;
  outcome?: IncomeUploadOutcome;
  running: boolean;
}

/** Ablagefeld fuer Rechnungen aus anderen Programmen: mehrere Dateien nacheinander, Ergebnis je Datei, danach der Reihe nach pruefen. */
export function IncomeDropzone() {
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const [entries, setEntries] = useState<Entry[]>([]);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [over, setOver] = useState(false);

  async function upload(list: File[]) {
    const plan = planUploads(list);
    if (!plan.ok) return setMessage(plan.error);
    setMessage(null);
    setBusy(true);
    setEntries(plan.files.map((f) => ({ name: f.name, running: false })));
    const patch = (i: number, e: Partial<Entry>) => setEntries((cur) => cur.map((x, j) => (j === i ? { ...x, ...e } : x)));
    const accepted: string[] = [];
    try {
      for (let i = 0; i < plan.files.length; i++) {
        patch(i, { running: true });
        let outcome: IncomeUploadOutcome;
        try {
          const body = new FormData();
          body.set("file", plan.files[i]);
          const res = await fetch("/api/incomes", { method: "POST", body });
          outcome = readUploadReply(res.status, await res.json().catch(() => ({})));
        } catch {
          outcome = { kind: "rejected", text: "Keine Verbindung. Bitte noch einmal versuchen." };
        }
        if (outcome.kind === "accepted") accepted.push(outcome.id);
        patch(i, { running: false, outcome });
      }
    } finally {
      setBusy(false);
    }
    // Eine einzelne Datei direkt oeffnen, sonst bleibt das Ergebnis je Datei stehen.
    if (plan.files.length === 1 && accepted.length === 1) router.push(`/einnahmen/${accepted[0]}`);
    else router.refresh();
  }

  function pick(files: FileList | null) {
    if (files && files.length > 0) void upload(Array.from(files));
    if (input.current) input.current.value = "";
  }

  function onDrop(e: DragEvent<HTMLDivElement>) {
    e.preventDefault();
    setOver(false);
    if (!busy) pick(e.dataTransfer.files);
  }

  const accepted = busy ? [] : entries.flatMap((e) => (e.outcome?.kind === "accepted" ? [e.outcome.id] : []));

  return (
    <div className="space-y-3">
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={onDrop}
        className={`space-y-3 rounded-[var(--radius-card)] border border-dashed p-4 text-center text-sm sm:py-6 ${over ? "border-pen bg-pen/10" : "border-rule-strong bg-sheet"}`}
      >
        <p className="text-ink-soft">Rechnungen aus einem anderen Programm hochladen</p>
        <div className="flex flex-col gap-2 sm:flex-row sm:justify-center">
          <Button variant="primary" disabled={busy} onClick={() => input.current?.click()} className="min-h-12 sm:min-h-0">
            {busy ? "Wird hochgeladen…" : "Dateien auswählen"}
          </Button>
          <Link href="/einnahmen/neu" className={`${buttonClass("secondary")} min-h-12 sm:min-h-0`}>
            Ohne Datei erfassen
          </Link>
        </div>
        <input
          ref={input}
          type="file"
          multiple
          accept=".xml,.pdf,.png,.jpg,.jpeg,text/xml,application/xml,application/pdf,image/png,image/jpeg"
          aria-label="Rechnungen auswählen"
          tabIndex={-1}
          className="hidden"
          onChange={(e) => pick(e.target.files)}
        />
        <p className="text-xs text-ink-muted">PDF, E-Rechnung (XML) oder Bild. Bis {MAX_UPLOAD_FILES} Dateien, je bis 15 MB. Die Dateien bleiben unverändert gespeichert.</p>
      </div>
      <div aria-live="polite" className="space-y-2">
        {message ? <p className="text-sm text-stamp">{message}</p> : null}
        {accepted.length > 0 ? (
          <Link href={`/einnahmen/${accepted[0]}`} className={`${buttonClass("primary")} min-h-12 w-full sm:min-h-0 sm:w-auto`}>
            {checkAllLabel(accepted.length)}
          </Link>
        ) : null}
        {entries.length > 0 ? (
          <ul className="space-y-1 text-sm" aria-label="Ergebnis je Datei">
            {entries.map((e, i) => (
              <li key={`${i}-${e.name}`} className="rounded-md border border-rule bg-sheet px-3 py-2">
                <span className="font-medium break-all text-ink">{e.name}</span>
                <span className="block text-ink-soft">
                  <Outcome entry={e} />
                </span>
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    </div>
  );
}

function Outcome({ entry }: { entry: Entry }) {
  const o = entry.outcome;
  if (!o) return <>{entry.running ? "wird hochgeladen und gelesen…" : "wartet"}</>;
  if (o.kind === "rejected") return <span className="text-stamp">Nicht übernommen: {o.text}</span>;
  return (
    <>
      {o.kind === "accepted" ? "Übernommen: " : ""}
      {o.text}
      {o.id !== null ? (
        <>
          {" "}
          <Link href={`/einnahmen/${o.id}`} className="font-medium text-pen hover:underline">
            Öffnen
          </Link>
        </>
      ) : null}
    </>
  );
}
