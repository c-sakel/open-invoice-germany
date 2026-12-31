"use client";

import { useMayEdit } from "@/components/auth/RoleProvider";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState, type DragEvent } from "react";
import { Button, buttonClass } from "@/components/ui/Button";
import { CameraCapture, DocTypeChoice } from "./CameraCapture";
import { bookAllLabel, bookingHref, classifyUploadReply, planUploads, validationLabel, MAX_UPLOAD_FILES, type UploadOutcome } from "./incoming-ui";

interface Entry {
  name: string;
  state: "wartet" | "läuft" | "fertig";
  outcome?: UploadOutcome;
}

interface Props {
  /** Buchhaltung an: Nach dem Hochladen geht es direkt zum Buchen. */
  booking?: boolean;
  /** Scanner sofort oeffnen (/eingang?scan=1). */
  scan?: boolean;
}

/**
 * Ablagefeld: mehrere Dateien (höchstens 20), eine nach der anderen an die Annahme; Ergebnis je Datei. Der Belegtyp ist vorbelegt
 * und gilt für den ganzen Stapel (bei einer E-Rechnung gilt der Typ der Datei). Dazu der Scanner für Belege auf Papier.
 */
export function IncomingDropzone({ booking = false, scan = false }: Props) {
  const mayEdit = useMayEdit();
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const [entries, setEntries] = useState<Entry[]>([]);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [over, setOver] = useState(false);
  const [docType, setDocType] = useState<string>("INVOICE");

  async function upload(list: File[]) {
    const plan = planUploads(list);
    if (!plan.ok) {
      setMessage(plan.error);
      return;
    }
    setMessage(null);
    setBusy(true);
    setEntries(plan.files.map((f) => ({ name: f.name, state: "wartet" })));
    const patch = (i: number, e: Partial<Entry>) => setEntries((cur) => cur.map((x, j) => (j === i ? { ...x, ...e } : x)));
    try {
      for (let i = 0; i < plan.files.length; i++) {
        patch(i, { state: "läuft" });
        let outcome: UploadOutcome;
        try {
          const body = new FormData();
          body.set("file", plan.files[i]);
          body.set("docType", docType);
          const res = await fetch("/api/incoming-invoices", { method: "POST", body });
          outcome = classifyUploadReply(res.status, await res.json().catch(() => ({})));
        } catch {
          outcome = { kind: "rejected", text: "Anfrage fehlgeschlagen." };
        }
        patch(i, { state: "fertig", outcome });
      }
    } finally {
      setBusy(false);
      router.refresh();
    }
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

  // Reihenfolge der Annahme = Reihenfolge beim Buchen; mögliche Dubletten und „Sonstige Belege“ werden nicht gebucht.
  const accepted = busy || docType === "OTHER" ? [] : entries.flatMap((e) => (e.outcome?.kind === "accepted" ? [e.outcome.id] : []));

  if (!mayEdit) return null;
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
        <p className="hidden text-ink-soft sm:block">Belege hierher ziehen oder auswählen</p>
        <div className="flex flex-col gap-2 sm:flex-row sm:justify-center">
          <CameraCapture booking={booking} autoOpen={scan} />
          <Button variant="secondary" disabled={busy} onClick={() => input.current?.click()} className="min-h-12 sm:order-first sm:min-h-0 sm:bg-pen sm:text-on-accent sm:ring-0 sm:hover:bg-pen-strong/90">
            Dateien hochladen
          </Button>
        </div>
        <input
          id="incoming-files"
          ref={input}
          type="file"
          multiple
          accept=".xml,.pdf,.png,.jpg,.jpeg,text/xml,application/xml,application/pdf,image/png,image/jpeg"
          aria-label="Dateien auswählen"
          tabIndex={-1}
          className="hidden"
          onChange={(e) => pick(e.target.files)}
        />
        <p className="text-xs text-ink-muted">PDF, E-Rechnung (XML) oder Bild; bis {MAX_UPLOAD_FILES} Dateien, je bis 15 MB</p>
        <DocTypeChoice id="ablage-belegtyp" value={docType} onChange={setDocType} disabled={busy} hint="Gilt für die nächsten Dateien. Bei einer E-Rechnung gilt der Typ aus der Datei." />
      </div>
      <div aria-live="polite" className="space-y-2">
        {message ? <p className="text-sm text-red-700">{message}</p> : null}
        {booking && accepted.length > 0 ? (
          <Link href={accepted.length > 1 ? bookingHref(accepted[0]!, 1) : `/eingang/${accepted[0]!}`} className={`${buttonClass("primary")} min-h-12 w-full sm:min-h-0 sm:w-auto`}>
            {bookAllLabel(accepted.length)}
          </Link>
        ) : null}
        {entries.length > 0 && (
          <ul className="space-y-1 text-sm" aria-label="Ergebnis je Datei">
            {entries.map((e, i) => (
              <li key={`${i}-${e.name}`} className="rounded-md border border-rule bg-paper px-3 py-2">
                <span className="font-medium text-ink break-all">{e.name}</span>
                <span className="text-ink-soft"> — </span>
                <OutcomeText entry={e} />
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

function OutcomeText({ entry }: { entry: Entry }) {
  const o = entry.outcome;
  if (!o) return <span className="text-ink-muted">{entry.state === "läuft" ? "wird übertragen …" : "wartet"}</span>;
  switch (o.kind) {
    case "accepted":
      return (
        <span>
          angenommen{o.number ? ` (${o.number})` : ""}, Prüfung: {validationLabel(o.validationStatus)}.{" "}
          <Link href={`/eingang/${o.id}`} className="underline">
            Öffnen
          </Link>
        </span>
      );
    case "possible-duplicate":
      return (
        <span>
          angenommen, aber möglicherweise eine Dublette von{" "}
          <Link href={`/eingang/${o.duplicateOfId}`} className="underline">
            diesem Beleg
          </Link>
          .{" "}
          <Link href={`/eingang/${o.id}`} className="underline">
            Öffnen
          </Link>
        </span>
      );
    case "already-present":
      return (
        <span>
          bereits vorhanden.{" "}
          <Link href={`/eingang/${o.id}`} className="underline">
            Zum vorhandenen Beleg
          </Link>
        </span>
      );
    case "rejected":
      return <span className="text-red-700">abgelehnt: {o.text}</span>;
  }
}
