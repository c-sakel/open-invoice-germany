"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { classifyUploadReply, type UploadOutcome } from "./incoming-ui";
import { CAPTURE_JPEG_QUALITY, CAPTURE_MAX_EDGE, addPages, fitWithin, movePage, removePage } from "./capture-ui";

interface Page {
  id: number;
  file: File;
  url: string;
}

const DOC_TYPE_OPTIONS = [
  { value: "INVOICE", label: "Rechnung" },
  { value: "RECEIPT", label: "Quittung/Kassenbon" },
  { value: "CREDIT_NOTE", label: "Gutschrift" },
  { value: "OWN_RECEIPT", label: "Eigenbeleg" },
  { value: "OTHER", label: "Sonstiger Beleg" },
] as const;

/** Lädt das Bild mit korrigierter Ausrichtung, skaliert und kodiert als JPEG; das Neukodieren entfernt EXIF/GPS. */
async function toJpeg(file: File): Promise<Blob> {
  const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
  try {
    const { width, height } = fitWithin(bitmap.width, bitmap.height, CAPTURE_MAX_EDGE);
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("canvas");
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(bitmap, 0, 0, width, height);
    return await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("jpeg"))), "image/jpeg", CAPTURE_JPEG_QUALITY);
    });
  } finally {
    bitmap.close();
  }
}

/** Kameraaufnahme: mehrere Fotos (Seiten) werden zu einem PDF-Beleg zusammengesetzt. */
export function CameraCapture() {
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const nextId = useRef(1);
  const [pages, setPages] = useState<Page[]>([]);
  const [docType, setDocType] = useState<string>("RECEIPT");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<UploadOutcome | null>(null);
  const live = useRef<Page[]>([]);
  useEffect(() => {
    live.current = pages;
  }, [pages]);
  useEffect(
    () => () => {
      for (const p of live.current) URL.revokeObjectURL(p.url);
    },
    [],
  );

  function pick(files: FileList | null) {
    if (!files || files.length === 0) return;
    const fresh = Array.from(files).map((file) => ({ id: nextId.current++, file, url: URL.createObjectURL(file) }));
    const { list, dropped } = addPages(pages, fresh);
    for (const p of fresh.slice(fresh.length - dropped)) URL.revokeObjectURL(p.url);
    setPages(list);
    setOutcome(null);
    setMessage(dropped > 0 ? "Es sind höchstens 20 Seiten je Beleg möglich." : null);
    if (input.current) input.current.value = "";
  }

  function drop(index: number) {
    const p = pages[index];
    if (p) URL.revokeObjectURL(p.url);
    setPages(removePage(pages, index));
  }

  async function send() {
    if (pages.length === 0 || busy) return;
    setBusy(true);
    setMessage(null);
    try {
      const body = new FormData();
      for (const [i, p] of pages.entries()) body.append("page", await toJpeg(p.file), `seite-${i + 1}.jpg`);
      body.set("docType", docType);
      const res = await fetch("/api/incoming-invoices/capture", { method: "POST", body });
      const result = classifyUploadReply(res.status, await res.json().catch(() => ({})));
      setOutcome(result);
      if (result.kind === "accepted" || result.kind === "possible-duplicate") {
        for (const p of pages) URL.revokeObjectURL(p.url);
        setPages([]);
        router.refresh();
      }
    } catch {
      setMessage("Die Aufnahme konnte nicht gesendet werden.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-3 rounded-md border border-rule-strong bg-paper px-4 py-4 text-sm">
      <p className="text-ink-soft">Beleg fotografieren: mehrere Seiten werden zu einem PDF zusammengesetzt. Das Foto wird vor dem Senden neu kodiert; Standort und Kameradaten bleiben auf dem Gerät.</p>
      <input
        id="incoming-capture"
        ref={input}
        type="file"
        multiple
        accept="image/jpeg,image/png"
        capture="environment"
        className="sr-only"
        onChange={(e) => pick(e.target.files)}
        disabled={busy}
      />
      <div className="flex flex-wrap items-center gap-3">
        <label htmlFor="incoming-capture" className="cursor-pointer rounded-md border border-rule-strong px-3 py-1.5">
          {pages.length === 0 ? "Foto aufnehmen" : "Seite hinzufügen"}
        </label>
        <label className="flex items-center gap-2">
          Belegtyp
          <select value={docType} onChange={(e) => setDocType(e.target.value)} className="rounded-md border border-rule-strong bg-paper px-2 py-1" disabled={busy}>
            {DOC_TYPE_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        </label>
        <button type="button" onClick={() => void send()} disabled={busy || pages.length === 0} className="rounded-md bg-pen px-3 py-1.5 text-paper disabled:opacity-50">
          {busy ? "Wird gesendet …" : `Beleg senden (${pages.length} ${pages.length === 1 ? "Seite" : "Seiten"})`}
        </button>
      </div>
      {pages.length > 0 ? (
        <ol className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {pages.map((p, i) => (
            <li key={p.id} className="space-y-1">
              {/* eslint-disable-next-line @next/next/no-img-element -- lokale Blob-Vorschau */}
              <img src={p.url} alt={`Seite ${i + 1}`} className="h-32 w-full rounded border border-rule object-contain" />
              <div className="flex items-center justify-between gap-1">
                <span>Seite {i + 1}</span>
                <span className="flex gap-1">
                  <button type="button" aria-label={`Seite ${i + 1} nach vorn`} disabled={busy || i === 0} onClick={() => setPages(movePage(pages, i, i - 1))} className="px-1 disabled:opacity-40">
                    ↑
                  </button>
                  <button type="button" aria-label={`Seite ${i + 1} nach hinten`} disabled={busy || i === pages.length - 1} onClick={() => setPages(movePage(pages, i, i + 1))} className="px-1 disabled:opacity-40">
                    ↓
                  </button>
                  <button type="button" aria-label={`Seite ${i + 1} entfernen`} disabled={busy} onClick={() => drop(i)} className="px-1">
                    ✕
                  </button>
                </span>
              </div>
            </li>
          ))}
        </ol>
      ) : null}
      {message ? <p role="alert" className="text-red-700">{message}</p> : null}
      {outcome ? (
        <p role="status">
          {outcome.kind === "rejected" ? (
            <span className="text-red-700">{outcome.text}</span>
          ) : outcome.kind === "already-present" ? (
            <>
              Dieser Beleg liegt bereits vor. <Link href={`/eingang/${outcome.id}`} className="underline">Öffnen</Link>
            </>
          ) : (
            <>
              Beleg angenommen. <Link href={`/eingang/${outcome.id}`} className="underline">Öffnen</Link>
            </>
          )}
        </p>
      ) : null}
    </div>
  );
}
