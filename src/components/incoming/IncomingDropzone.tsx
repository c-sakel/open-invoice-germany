"use client";

import { useMayEdit } from "@/components/auth/RoleProvider";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { useRole } from "@/components/auth/RoleProvider";
import { PageHeader } from "@/components/PageHeader";
import { Button, buttonClass } from "@/components/ui/Button";
import { canWrite } from "@/lib/auth/roles";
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
 * Kopf der Belegseite mit "Beleg scannen" und "Dateien hochladen"; Dateien lassen sich auch auf die ganze Seite ziehen.
 * Mehrere Dateien (höchstens 20), eine nach der anderen an die Annahme; Ergebnis je Datei. Der Belegtyp ist vorbelegt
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

  const allowed = canWrite(useRole());
  useEffect(() => {
    if (!allowed) return;
    let gone: ReturnType<typeof setTimeout> | undefined;
    const withFiles = (e: DragEvent) => e.dataTransfer?.types.includes("Files") ?? false;
    // `dragover` kommt laufend; bleibt es aus, ist die Datei wieder ausserhalb des Fensters.
    function onOver(e: DragEvent) {
      if (!withFiles(e)) return;
      e.preventDefault();
      setOver(true);
      clearTimeout(gone);
      gone = setTimeout(() => setOver(false), 250);
    }
    function onDrop(e: DragEvent) {
      if (!withFiles(e)) return;
      e.preventDefault();
      clearTimeout(gone);
      setOver(false);
      if (!busy && !document.querySelector("dialog[open]")) pick(e.dataTransfer?.files ?? null);
    }
    window.addEventListener("dragover", onOver);
    window.addEventListener("drop", onDrop);
    return () => {
      clearTimeout(gone);
      window.removeEventListener("dragover", onOver);
      window.removeEventListener("drop", onDrop);
    };
  });

  // Reihenfolge der Annahme = Reihenfolge beim Buchen; mögliche Dubletten und „Sonstige Belege“ werden nicht gebucht.
  const accepted = busy || docType === "OTHER" ? [] : entries.flatMap((e) => (e.outcome?.kind === "accepted" ? [e.outcome.id] : []));

  if (!mayEdit) return null;
  return (
    <div className="space-y-3">
      <PageHeader
        title="Belege"
        actions={
          allowed ? (
            <>
              <CameraCapture booking={booking} autoOpen={scan} triggerClassName="min-h-11 sm:min-h-10 sm:bg-sheet sm:text-ink sm:ring-1 sm:ring-inset sm:ring-rule-strong sm:hover:bg-well" />
              <Button variant="secondary" disabled={busy} onClick={() => input.current?.click()} className="min-h-11 sm:min-h-10 sm:bg-pen sm:text-on-accent sm:ring-0 sm:hover:bg-pen-strong/90">
                Dateien hochladen
              </Button>
            </>
          ) : null
        }
      />
      {allowed ? (
        <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-1 rounded-[var(--radius-card)] border border-dashed border-rule-strong px-3 py-1.5 text-sm">
          <p className="hidden text-ink-soft sm:block">
            Oder Dateien einfach auf diese Seite ziehen: PDF, E-Rechnung (XML) oder Bild, bis {MAX_UPLOAD_FILES} Dateien, je bis 15 MB
          </p>
          <DocTypeChoice id="ablage-belegtyp" value={docType} onChange={setDocType} disabled={busy} hint="Gilt für die nächsten Dateien. Bei einer E-Rechnung gilt der Typ aus der Datei." />
        </div>
      ) : null}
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
      {over ? (
        <div className="pointer-events-none fixed inset-2 m-0 z-50 grid place-items-center rounded-[var(--radius-card)] border-2 border-dashed border-pen bg-pen-wash/90 text-lg font-semibold text-pen">
          {busy ? "Bitte warten, bis die laufenden Dateien fertig sind" : "Dateien hier loslassen"}
        </div>
      ) : null}
      <div aria-live="polite" className="space-y-2">
        {message ? <p className="text-sm text-stamp">{message}</p> : null}
        {booking && accepted.length > 0 ? (
          <Link href={accepted.length > 1 ? bookingHref(accepted[0]!, 1) : `/eingang/${accepted[0]!}`} className={`${buttonClass("primary")} min-h-12 w-full sm:min-h-10 sm:w-auto`}>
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
      return <span className="text-stamp">abgelehnt: {o.text}</span>;
  }
}
