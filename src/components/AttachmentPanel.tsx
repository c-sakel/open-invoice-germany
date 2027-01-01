"use client";

/**
 * Anhaenge-Panel (Phase 4b, §38): Upload (multipart, Fortschritt via Busy-Status),
 * Liste, Download (GET /api/attachments/[id]), Loeschen ueber ein <dialog>-Confirm. An einem festgeschriebenen Beleg
 * (`keepsFiles`) heisst es „Entfernen“: die Datei bleibt aufbewahrt, der Inhaber sieht sie unter „Entfernte Anhänge“.
 * Verwendbar auf Rechnung/Dokument/Lieferschein — docType kommt aus DocRefType.
 */
import { useMayEdit } from "@/components/auth/RoleProvider";
import { useRef, useState } from "react";
import { ConfirmDialog, type ConfirmDialogHandle } from "@/components/ui/ConfirmDialog";
import { useRouter } from "next/navigation";

const REMOVED_DAY = new Intl.DateTimeFormat("de-DE", { day: "2-digit", month: "2-digit", year: "numeric", timeZone: "Europe/Berlin" });

export interface AttachmentItem {
  id: string;
  filename: string;
  mime: string;
  sizeBytes: number;
}

/** Entfernt, aber aufbewahrt; nur fuer den Inhaber gefuellt. */
export interface RemovedAttachmentItem {
  id: string;
  filename: string;
  sizeBytes: number;
  removedAt: string;
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function AttachmentPanel({
  docType,
  title = "Anhänge",
  docId,
  initial,
  ensureDocId,
  onCountChange,
  keepsFiles = false,
  removed = [],
}: {
  docType: "QUOTE" | "INVOICE" | "RECURRING" | "DELIVERY_NOTE" | "DUNNING" | "CUSTOMER";
  /** Ueberschrift, Standard „Anhänge“. */
  title?: string;
  /** Phase 13b, Task 6: im Neuanlage-Editor VOR dem ersten Speichern leer (""). */
  docId: string;
  initial: AttachmentItem[];
  /** Neuanlage: speichert den Entwurf ueber den bestehenden Weg (kein Parallelpfad) und
   *  liefert die neue Id — oder `null` bei fehlgeschlagener Validierung. Fehlt `docId`
   *  UND `ensureDocId` (z. B. weil der Aufrufer keine Neuanlage kennt), bricht der
   *  Upload mit der bisherigen Fehlermeldung ab. */
  ensureDocId?: () => Promise<string | null>;
  /** Neue Anzahl nach Hochladen oder Löschen, z. B. fuer den Titel eines zugeklappten Abschnitts. */
  onCountChange?: (count: number) => void;
  /** Festgeschriebener Beleg: Entfernen blendet nur aus. */
  keepsFiles?: boolean;
  removed?: readonly RemovedAttachmentItem[];
}) {
  const mayEdit = useMayEdit();
  const router = useRouter();
  const [items, setItems] = useState<AttachmentItem[]>(initial);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pendingDelete, setPendingDelete] = useState<AttachmentItem | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [dragging, setDragging] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const dialogRef = useRef<ConfirmDialogHandle>(null);
  // Re-Entrancy-Guard (Fix-Welle, Review Task 6): `disabled={uploading}` am Datei-Input
  // greift erst nach dem naechsten Render — Drag&Drop hat gar keinen State-Schutz. Ein
  // schneller zweiter Trigger (z. B. Drop waehrend ein vorheriger Upload noch laeuft)
  // wuerde sonst OHNE `docId` ein zweites Mal `ensureDocId()` ausloesen und einen
  // zweiten Entwurf anlegen. `uploadingRef` greift synchron beim Funktionsaufruf, ein
  // State-Update kaeme zu spaet.
  const uploadingRef = useRef(false);

  async function upload(files: FileList | null) {
    if (!files || files.length === 0) return;
    if (uploadingRef.current) return;
    uploadingRef.current = true;
    setUploading(true);
    setError(null);
    try {
      // Phase 13b: im Neuanlage-Editor gibt es noch keine docId — der Aufrufer speichert den
      // Entwurf ueber seinen bestehenden Speicherweg und liefert die neue Id. Schlaegt das fehl
      // (Validierung), bricht der Upload ab: kein Beleg, kein Anhang, keine zweite Route.
      const targetId = docId || (ensureDocId ? await ensureDocId() : null);
      if (!targetId) {
        setError("Bitte zuerst die Pflichtfelder ausfüllen — der Entwurf konnte nicht gespeichert werden.");
        setUploading(false);
        return;
      }
      const fd = new FormData();
      fd.set("docType", docType);
      fd.set("docId", targetId);
      for (const f of Array.from(files)) fd.append("files", f);
      const res = await fetch("/api/attachments", { method: "POST", body: fd });
      const j = await res.json();
      if (!res.ok) {
        setError(j.error ?? "Upload fehlgeschlagen.");
        return;
      }
      // 201 (alle gespeichert) oder 207 (Teilerfolg) — saved uebernehmen, failed als
      // Warnung anzeigen, statt den gesamten Mehrfach-Upload an einer fehlerhaften
      // Datei scheitern zu lassen (Fix-Runde 1).
      const saved = (j.saved ?? []) as AttachmentItem[];
      const failed = (j.failed ?? []) as { filename: string; error: string }[];
      setItems((prev) => [...prev, ...saved]);
      onCountChange?.(items.length + saved.length);
      if (failed.length > 0) {
        setError(failed.map((f) => `${f.filename}: ${f.error}`).join(" · "));
      }
    } catch {
      setError("Upload fehlgeschlagen.");
    } finally {
      uploadingRef.current = false;
      setUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  }

  function askDelete(item: AttachmentItem) {
    setPendingDelete(item);
    dialogRef.current?.open();
  }
  async function confirmDelete() {
    if (!pendingDelete) return;
    const id = pendingDelete.id;
    setDeleting(true);
    try {
      const res = await fetch(`/api/attachments/${id}`, { method: "DELETE" });
      if (res.ok) {
        setItems((prev) => prev.filter((a) => a.id !== id));
        onCountChange?.(items.filter((a) => a.id !== id).length);
        // Die entfernte Datei steht danach unter „Entfernte Anhänge“.
        if (keepsFiles) router.refresh();
      } else {
        const j = await res.json().catch(() => ({}));
        setError(j.error ?? "Das hat nicht geklappt. Bitte versuch es noch einmal.");
      }
    } finally {
      setDeleting(false);
      setPendingDelete(null);
      dialogRef.current?.close();
    }
  }

  // Drag-and-Drop-Upload (Ruling docs/K1): dieselbe upload()-Funktion wie der Datei-
  // Dialog, nur ueber DataTransfer.files statt eines <input>. dragging steuert
  // ausschliesslich das visuelle Feedback (Rahmenfarbe), keine eigene Logik.
  function onDragOver(e: React.DragEvent<HTMLDivElement>) {
    e.preventDefault();
    setDragging(true);
  }
  function onDragLeave(e: React.DragEvent<HTMLDivElement>) {
    if (e.currentTarget === e.target) setDragging(false);
  }
  function onDrop(e: React.DragEvent<HTMLDivElement>) {
    e.preventDefault();
    setDragging(false);
    void upload(e.dataTransfer.files);
  }

  return (
    <div
      {...(mayEdit ? { onDragOver, onDragLeave, onDrop } : {})}
      className={`space-y-3 rounded-[var(--radius-card)] border p-4 transition-colors ${dragging ? "border-pen/30 bg-pen-wash" : "border-rule bg-sheet"}`}
    >
      <div className="flex items-center justify-between">
        <h2 className="font-semibold text-ink">{title}</h2>
        {mayEdit && (
          <label className="cursor-pointer text-sm font-medium text-pen hover:underline">
            {uploading ? "Lädt hoch…" : "+ Datei hochladen"}
            <input ref={fileInputRef} type="file" multiple className="hidden" disabled={uploading} onChange={(e) => void upload(e.target.files)} />
          </label>
        )}
      </div>

      {error && <div className="rounded-md bg-stamp-tint/12 p-2 text-sm text-stamp">{error}</div>}

      {items.length === 0 ? (
        <p className="text-sm text-ink-muted">{docType === "CUSTOMER" ? "Noch keine Dateien." : "Keine Anhänge."}</p>
      ) : (
        <ul className="divide-y divide-rule text-sm">
          {items.map((a) => (
            <li key={a.id} className="flex items-center justify-between gap-3 py-2">
              <a href={`/api/attachments/${a.id}`} className="truncate text-pen hover:underline" download>
                {a.filename}
              </a>
              <div className="flex shrink-0 items-center gap-3">
                <span className="text-xs text-ink-muted">{formatSize(a.sizeBytes)}</span>
                {mayEdit && (
                  <button type="button" onClick={() => askDelete(a)} className="inline-flex min-h-8 items-center px-1 text-xs font-medium text-stamp hover:underline">
                    {keepsFiles ? "Entfernen" : "Löschen"}
                  </button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}

      {removed.length > 0 && (
        <details className="border-t border-rule pt-2 text-sm">
          <summary className="min-h-8 w-fit cursor-pointer content-center text-ink-muted">Entfernte Anhänge ({removed.length})</summary>
          <p className="text-xs text-ink-muted">Diese Dateien gehören zu einem fertigen Beleg und bleiben deshalb aufbewahrt. Nur du als Inhaber siehst sie.</p>
          <ul className="divide-y divide-rule">
            {removed.map((a) => (
              <li key={a.id} className="flex items-center justify-between gap-3 py-2">
                <a href={`/api/attachments/${a.id}`} className="min-w-0 truncate text-pen hover:underline" download>
                  {a.filename}
                </a>
                <span className="shrink-0 text-xs text-ink-muted">entfernt am {REMOVED_DAY.format(new Date(a.removedAt))}</span>
              </li>
            ))}
          </ul>
        </details>
      )}

      <ConfirmDialog
        ref={dialogRef}
        message={
          keepsFiles ? (
            <>
              <span className="font-medium">{pendingDelete?.filename}</span> vom Beleg entfernen? Der Beleg ist schon fertig, deshalb bleibt die Datei aufbewahrt. Der Inhaber kann sie weiter ansehen.
            </>
          ) : (
            <>
              Anhang <span className="font-medium">{pendingDelete?.filename}</span> wirklich löschen?
            </>
          )
        }
        confirmLabel={keepsFiles ? "Entfernen" : "Löschen"}
        tone="danger"
        busy={deleting}
        onConfirm={() => void confirmDelete()}
      />
    </div>
  );
}
