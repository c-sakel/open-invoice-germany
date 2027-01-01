"use client";

/** Projekt anlegen oder ändern: Name, Kunde, Satz und Budget sofort, der Rest unter „Weitere Angaben“. */
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState, type FormEvent } from "react";
import { deleteProjectAction, saveProjectAction } from "@/app/actions/projects";
import { CustomerSelect, fieldCls, Labeled } from "@/components/travel/fields";
import { ActionNote } from "@/components/ui/ActionNote";
import { Button, buttonClass } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { ConfirmDialog, type ConfirmDialogHandle } from "@/components/ui/ConfirmDialog";
import { useAction } from "@/components/ui/use-action";
import { parseDuration } from "@/domain/time/calc";
import { PROJECT_STATUS_LABEL } from "@/domain/project/label";
import { toCents, toMilli } from "@/lib/editor/parse";
import { PROJECT_COLORS, PROJECT_NAME_MAX, PROJECT_NOTE_MAX, PROJECT_NUMBER_MAX, PROJECT_STATUSES, type ProjectColor, type ProjectFormInput, type ProjectStatus } from "@/schemas/project";
import { COLOR_LABEL } from "./project-ui";
import { ProjectDot } from "./ProjectDot";

export interface ProjectFormValues {
  name: string;
  customerId: string | null;
  number: string;
  color: ProjectColor;
  status: ProjectStatus;
  startOn: string;
  endOn: string;
  budgetHours: string;
  budgetEuro: string;
  rate: string;
  note: string;
}

/** Budget in Stunden als Minuten: „40“, „12,5“, „12:30“ und vierstellige Zahlen. */
function budgetMinutesOf(v: string): number | null {
  const milli = toMilli(v);
  return parseDuration(v) ?? (milli === null ? null : Math.round((milli * 60) / 1000));
}

export function ProjectForm({ id, initial, deletable = false }: { id?: string; initial: ProjectFormValues; /** Noch nirgends benutzt. */ deletable?: boolean }) {
  const router = useRouter();
  const { run, pending, note } = useAction();
  const dialog = useRef<ConfirmDialogHandle>(null);
  const [v, setV] = useState(initial);
  const set = (patch: Partial<ProjectFormValues>) => setV((old) => ({ ...old, ...patch }));
  const more = initial.number !== "" || initial.startOn !== "" || initial.endOn !== "" || initial.note !== "" || id !== undefined;

  function input(): ProjectFormInput | string {
    const budgetMinutes = v.budgetHours.trim() === "" ? null : budgetMinutesOf(v.budgetHours);
    if (v.budgetHours.trim() !== "" && budgetMinutes === null) return "Bitte die Stunden so eingeben: 40 oder 12,5.";
    const budgetCents = v.budgetEuro.trim() === "" ? null : toCents(v.budgetEuro);
    if (v.budgetEuro.trim() !== "" && budgetCents === null) return "Bitte das Budget so eingeben: 2500 oder 2500,00.";
    const rateCents = v.rate.trim() === "" ? null : toCents(v.rate);
    if (v.rate.trim() !== "" && rateCents === null) return "Bitte den Stundensatz so eingeben: 90 oder 90,50.";
    return {
      name: v.name, customerId: v.customerId, number: v.number.trim() || null, color: v.color, status: v.status, startOn: v.startOn || null, endOn: v.endOn || null,
      budgetMinutes: budgetMinutes === 0 ? null : budgetMinutes, budgetCents: budgetCents === 0 ? null : budgetCents, rateCents, note: v.note.trim() || null,
    };
  }
  function submit(e: FormEvent) {
    e.preventDefault();
    run(
      async (): Promise<{ ok: boolean; error?: string; projectId?: string }> => {
        const data = input();
        return typeof data === "string" ? { ok: false, error: data } : saveProjectAction(data, id);
      },
      (res) => {
        if (res.ok) router.push(`/projekte/${res.projectId}`);
      },
    );
  }

  return (
    <form onSubmit={submit} className="space-y-5">
      <Card>
        <div className="grid gap-4 sm:grid-cols-2">
          <Labeled label="Name" className="sm:col-span-2">
            <input required autoFocus={id === undefined} maxLength={PROJECT_NAME_MAX} autoComplete="off" placeholder="z. B. Badsanierung Obergeschoss" className={fieldCls} value={v.name} onChange={(e) => set({ name: e.target.value })} />
          </Labeled>
          <div className="sm:col-span-2">
            <CustomerSelect optional value={v.customerId} onChange={(customerId) => set({ customerId })} />
          </div>
          <Labeled label="Budget in Stunden (freiwillig)">
            <input className={fieldCls} inputMode="decimal" autoComplete="off" placeholder="z. B. 40" value={v.budgetHours} onChange={(e) => set({ budgetHours: e.target.value })} />
          </Labeled>
          <Labeled label="Budget in Euro, netto (freiwillig)">
            <input className={fieldCls} inputMode="decimal" autoComplete="off" placeholder="z. B. 5000" value={v.budgetEuro} onChange={(e) => set({ budgetEuro: e.target.value })} />
          </Labeled>
          <div>
            <Labeled label="Stundensatz in Euro (freiwillig)">
              <input className={fieldCls} inputMode="decimal" autoComplete="off" placeholder="wie zuletzt beim Kunden" value={v.rate} onChange={(e) => set({ rate: e.target.value })} />
            </Labeled>
            <p className="mt-1 text-xs text-ink-muted">0 heißt: Die Stunden werden nicht berechnet.</p>
          </div>
          {id !== undefined && (
            <Labeled label="Status">
              <select className={fieldCls} value={v.status} onChange={(e) => set({ status: PROJECT_STATUSES.find((s) => s === e.target.value) ?? "ACTIVE" })}>
                {PROJECT_STATUSES.map((s) => (
                  <option key={s} value={s}>
                    {PROJECT_STATUS_LABEL[s]}
                  </option>
                ))}
              </select>
            </Labeled>
          )}
        </div>
      </Card>

      <details className="card p-4 sm:p-5.5" open={more || undefined}>
        <summary className="min-h-8 cursor-pointer content-center text-sm font-semibold text-ink">Weitere Angaben</summary>
        <div className="mt-4 grid gap-4 sm:grid-cols-2">
          <Labeled label="Nummer oder Kürzel">
            <input maxLength={PROJECT_NUMBER_MAX} autoComplete="off" placeholder="z. B. P-2027-01" className={fieldCls} value={v.number} onChange={(e) => set({ number: e.target.value })} />
          </Labeled>
          <fieldset className="min-w-0 text-sm">
            <legend className="mb-1 font-medium text-ink-soft">Farbe</legend>
            <div className="flex flex-wrap gap-1">
              {PROJECT_COLORS.map((c) => (
                <label key={c} title={COLOR_LABEL[c]} className="flex size-10 cursor-pointer items-center justify-center rounded-full ring-pen has-checked:bg-well has-checked:ring-2 has-focus-visible:outline has-focus-visible:outline-2 has-focus-visible:outline-pen">
                  <input type="radio" name="farbe" className="sr-only" checked={v.color === c} onChange={() => set({ color: c })} aria-label={COLOR_LABEL[c]} />
                  <ProjectDot color={c} className="size-6" />
                </label>
              ))}
            </div>
          </fieldset>
          <Labeled label="Anfang">
            <input type="date" className={fieldCls} value={v.startOn} onChange={(e) => set({ startOn: e.target.value })} />
          </Labeled>
          <Labeled label="Ende">
            <input type="date" className={fieldCls} value={v.endOn} onChange={(e) => set({ endOn: e.target.value })} />
          </Labeled>
          <Labeled label="Notiz" className="sm:col-span-2">
            <textarea rows={3} maxLength={PROJECT_NOTE_MAX} className={fieldCls} value={v.note} onChange={(e) => set({ note: e.target.value })} />
          </Labeled>
        </div>
      </details>

      <ActionNote note={note} />
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" variant="primary" disabled={pending} className="min-h-12 text-base sm:px-8">
          {pending ? "Speichert…" : id === undefined ? "Projekt anlegen" : "Speichern"}
        </Button>
        <Link href={id === undefined ? "/projekte" : `/projekte/${id}`} className={`${buttonClass("quiet")} min-h-12`}>
          Abbrechen
        </Link>
        {id !== undefined && deletable && (
          <Button variant="danger-quiet" className="ml-auto min-h-12" disabled={pending} onClick={() => dialog.current?.open()}>
            Projekt löschen
          </Button>
        )}
      </div>
      {id !== undefined && (
        <ConfirmDialog ref={dialog} message={`„${initial.name}“ löschen?`} confirmLabel="Löschen" tone="danger" onConfirm={() => run(() => deleteProjectAction(id), (res) => void (res.ok && router.push("/projekte")))} />
      )}
    </form>
  );
}
