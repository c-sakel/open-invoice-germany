"use client";

import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { useMayEdit } from "@/components/auth/RoleProvider";
import { ActionNote } from "@/components/ui/ActionNote";
import { Button } from "@/components/ui/Button";
import type { ActionNote as Note } from "@/components/ui/use-action";
import { deniedText } from "@/lib/auth/messages";

/** Umsatzsteuer-Transaktionsbericht hochladen. Dieselbe Datei noch einmal schadet nicht. */
export function AmazonUpload({ id }: { id: string }) {
  const mayEdit = useMayEdit();
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<Note | null>(null);
  if (!mayEdit) return null;

  async function upload(file: File) {
    setBusy(true);
    setNote(null);
    try {
      const body = new FormData();
      body.set("file", file);
      const res = await fetch(`/api/shops/${encodeURIComponent(id)}/file`, { method: "POST", body });
      const data = (await res.json().catch(() => ({}))) as { message?: string; error?: string };
      setNote(res.ok ? { ok: true, text: data.message ?? "Eingelesen." } : { ok: false, text: data.error ?? "Das hat nicht geklappt." });
      if (res.ok) router.refresh();
    } catch (e) {
      setNote({ ok: false, text: deniedText(e) ?? "Keine Verbindung. Bitte noch einmal versuchen." });
    } finally {
      setBusy(false);
      if (input.current) input.current.value = "";
    }
  }

  return (
    <div className="space-y-3 rounded-[var(--radius-card)] border border-dashed border-rule-strong bg-sheet p-4 text-center text-sm sm:py-6">
      <p className="text-ink-soft">Umsatzsteuer-Transaktionsbericht aus Amazon Seller Central</p>
      <Button variant="primary" disabled={busy} onClick={() => input.current?.click()}>
        {busy ? "Wird eingelesen…" : "Datei auswählen"}
      </Button>
      <input ref={input} type="file" accept=".txt,.csv,.tsv,text/plain,text/csv,text/tab-separated-values" aria-label="Bericht von Amazon auswählen" tabIndex={-1} className="hidden" onChange={(e) => e.target.files?.[0] && void upload(e.target.files[0])} />
      <p className="text-xs text-ink-muted">Ein Monat je Datei, bis 20 MB. Dieselbe Datei noch einmal schadet nicht.</p>
      <ActionNote note={note} />
    </div>
  );
}
