"use client";

/** Notizen an der Kundenkarte: Text, Datum, auf Wunsch eine Erinnerung. */
import { useMayEdit } from "@/components/auth/RoleProvider";
import { useRef, useState, type FormEvent } from "react";
import { deleteCustomerNoteAction, saveCustomerNoteAction } from "@/app/actions/customer-notes";
import type { CustomerNoteRow } from "@/domain/customer/notes";
import { germanDay } from "@/domain/travel/calc";
import { inputCls } from "@/components/forms/fields";
import { ActionNote } from "@/components/ui/ActionNote";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { ConfirmDialog, type ConfirmDialogHandle } from "@/components/ui/ConfirmDialog";
import { useAction } from "@/components/ui/use-action";

type Draft = { id?: string; day: string; text: string; remindOn: string };

export function NotesCard({ customerId, notes, today }: { customerId: string; notes: CustomerNoteRow[]; today: string }) {
  const mayEdit = useMayEdit();
  const [draft, setDraft] = useState<Draft | null>(null);
  const [toDelete, setToDelete] = useState<CustomerNoteRow | null>(null);
  const dialog = useRef<ConfirmDialogHandle>(null);
  const { run, pending, note } = useAction();
  const set = (patch: Partial<Draft>) => setDraft((d) => (d ? { ...d, ...patch } : d));

  function submit(e: FormEvent) {
    e.preventDefault();
    if (!draft) return;
    run(
      () => saveCustomerNoteAction(customerId, { day: draft.day, text: draft.text, remindOn: draft.remindOn || null }, draft.id),
      (res) => {
        if (res.ok) setDraft(null);
      },
    );
  }

  return (
    <div id="notizen" className="scroll-mt-20">
      <Card
        title="Notizen"
        action={
          draft || !mayEdit ? undefined : (
            <Button variant="secondary" size="sm" className="min-h-9" onClick={() => setDraft({ day: today, text: "", remindOn: "" })}>
              Notiz schreiben
            </Button>
          )
        }
      >
        <div className="space-y-3">
          <ActionNote note={note} />
          {draft && (
            <form onSubmit={submit} className="space-y-3 rounded-[var(--radius-card)] bg-well p-3">
              <label className="flex flex-col gap-1 text-sm">
                <span className="font-medium text-ink-soft">Notiz</span>
                <textarea autoFocus rows={3} maxLength={2000} className={`${inputCls} bg-sheet`} value={draft.text} onChange={(e) => set({ text: e.target.value })} />
              </label>
              <div className="grid grid-cols-2 gap-3">
                <label className="flex min-w-0 flex-col gap-1 text-sm">
                  <span className="font-medium text-ink-soft">Datum</span>
                  <input type="date" required className={`${inputCls} min-w-0 bg-sheet`} value={draft.day} onChange={(e) => set({ day: e.target.value })} />
                </label>
                <label className="flex min-w-0 flex-col gap-1 text-sm">
                  <span className="font-medium text-ink-soft">Erinnern am</span>
                  <input type="date" className={`${inputCls} min-w-0 bg-sheet`} value={draft.remindOn} onChange={(e) => set({ remindOn: e.target.value })} />
                </label>
              </div>
              <div className="flex gap-2">
                <Button type="submit" variant="primary" disabled={pending}>
                  {pending ? "Speichert…" : "Speichern"}
                </Button>
                <Button variant="quiet" onClick={() => setDraft(null)}>
                  Abbrechen
                </Button>
              </div>
            </form>
          )}
          {notes.length === 0 && !draft && <p className="text-sm text-ink-muted">Noch keine Notizen.</p>}
          {notes.length > 0 && (
            <ul className="divide-y divide-rule text-sm">
              {notes.map((n) => (
                <li key={n.id} className="py-3 first:pt-0 last:pb-0">
                  <div className="flex items-center justify-between gap-3">
                    <span className="text-xs text-ink-muted">
                      {germanDay(n.day)}
                      {n.remindOn && <span className={n.remindOn <= today ? "font-medium text-stamp" : ""}> · Erinnerung {germanDay(n.remindOn)}</span>}
                    </span>
                    {mayEdit && (
                      <span className="flex shrink-0 gap-1">
                        <Button variant="quiet" size="sm" className="min-h-9" onClick={() => setDraft({ id: n.id, day: n.day, text: n.text, remindOn: n.remindOn ?? "" })}>
                          Ändern
                        </Button>
                        <Button
                          variant="danger-quiet"
                          size="sm"
                          className="min-h-9"
                          onClick={() => {
                            setToDelete(n);
                            dialog.current?.open();
                          }}
                        >
                          Löschen
                        </Button>
                      </span>
                    )}
                  </div>
                  <p className="mt-1 break-words whitespace-pre-line text-ink">{n.text}</p>
                </li>
              ))}
            </ul>
          )}
        </div>
      </Card>
      <ConfirmDialog
        ref={dialog}
        message="Diese Notiz endgültig löschen?"
        confirmLabel="Löschen"
        tone="danger"
        onConfirm={() => {
          if (toDelete) run(() => deleteCustomerNoteAction(customerId, toDelete.id));
        }}
      />
    </div>
  );
}
