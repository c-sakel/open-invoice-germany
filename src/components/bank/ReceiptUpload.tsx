"use client";

import { useId, useRef, useState } from "react";
import { CameraCapture } from "@/components/incoming/CameraCapture";
import { classifyUploadReply } from "@/components/incoming/incoming-ui";
import { Button } from "@/components/ui/Button";

const ACCEPT = ".pdf,.xml,.jpg,.jpeg,.png,application/pdf,application/xml,text/xml,image/jpeg,image/png";

interface Props {
  /** Geldeingang: Gutschrift eines Lieferanten; sonst Rechnung bzw. Quittung. */
  creditNote?: boolean;
  variant?: "primary" | "secondary";
  disabled?: boolean;
  /** Der Beleg liegt im Archiv (neu oder schon vorhanden). Was danach folgt, sagt der Aufrufer. */
  onUploaded: (incomingInvoiceId: string) => void | Promise<void>;
}

/** Einen Beleg hochladen; am Handy zusaetzlich mit dem Beleg-Scanner aufnehmen (Rand, Zuschnitt, mehrere Seiten). */
export function ReceiptUpload({ creditNote = false, variant = "secondary", disabled = false, onUploaded }: Props) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function received(incomingInvoiceId: string) {
    setBusy(true);
    setError(null);
    try {
      await onUploaded(incomingInvoiceId);
    } catch {
      setError("Der Beleg ist gespeichert, aber noch nicht verknüpft. Bitte noch einmal versuchen.");
    } finally {
      setBusy(false);
    }
  }

  async function upload(file: File) {
    setBusy(true);
    setError(null);
    try {
      const body = new FormData();
      body.set("file", file);
      body.set("docType", creditNote ? "CREDIT_NOTE" : file.type.startsWith("image/") ? "RECEIPT" : "INVOICE");
      const res = await fetch("/api/incoming-invoices", { method: "POST", body });
      const outcome = classifyUploadReply(res.status, await res.json().catch(() => null));
      if (outcome.kind === "rejected") setError(outcome.text);
      else await onUploaded(outcome.id);
    } catch {
      setError("Der Beleg konnte nicht hochgeladen werden. Bitte noch einmal versuchen.");
    } finally {
      setBusy(false);
      // Dieselbe Datei muss sich nach einem Fehler noch einmal waehlen lassen.
      if (input.current) input.current.value = "";
    }
  }

  return (
    <div className="space-y-1">
      <label htmlFor={id} className="sr-only">
        Belegdatei
      </label>
      <input
        id={id}
        ref={input}
        type="file"
        accept={ACCEPT}
        tabIndex={-1}
        className="sr-only"
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) void upload(file);
        }}
      />
      <div className="flex flex-wrap items-center gap-2">
        {disabled || busy ? null : <CameraCapture docType={creditNote ? "CREDIT_NOTE" : undefined} triggerClassName="min-h-11 sm:hidden" onReceived={(incomingInvoiceId) => void received(incomingInvoiceId)} />}
        <Button variant={variant} size="sm" className="max-sm:min-h-11" disabled={disabled || busy} onClick={() => input.current?.click()}>
          {busy ? "Wird gespeichert …" : "Beleg hochladen"}
        </Button>
      </div>
      {error ? (
        <p role="alert" className="text-sm text-stamp">
          {error}
        </p>
      ) : null}
    </div>
  );
}
