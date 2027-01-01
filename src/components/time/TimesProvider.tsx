"use client";

/**
 * Gemeinsamer Rahmen für Zeiten (Seite „Zeiten“ und Projektseite): ein Formular, eine Rückfrage, eine Meldung. Listen und
 * Tabellen darunter öffnen das Formular über `edit`, `TimesPanel` zeigt es.
 */
import { useSearchParams } from "next/navigation";
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import type { ActionResult } from "@/app/actions/result";
import { ConfirmDialog, type ConfirmDialogHandle } from "@/components/ui/ConfirmDialog";
import { useAction, type ActionNote } from "@/components/ui/use-action";
import { proposedRate, type ProjectOption } from "@/domain/project/label";
import { clockDuration } from "@/domain/time/calc";
import type { TimeRow } from "@/domain/time/entries";
import type { Person } from "@/domain/time/people";
import { fromCents } from "@/lib/editor/parse";

export interface TimesConfig {
  /** Alle Projekte; zur Auswahl stehen nur aktive und das schon gewählte. */
  projects: ProjectOption[];
  /** Zuletzt benutzter Stundensatz je Kunde; unter `""` der zuletzt überhaupt benutzte. */
  rates: Record<string, number>;
  /** Zuletzt eingetragene Tätigkeiten als Vorschläge. */
  activities: string[];
  people: Person[];
  /** Kennung des angemeldeten Benutzers. */
  me: string;
  today: string;
  /** Vorbelegung auf der Projektseite. */
  projectId?: string;
}

export interface TimeDraft {
  id?: string;
  projectId: string;
  customerId: string | null;
  day: string;
  startTime: string;
  endTime: string;
  duration: string;
  activity: string;
  rate: string;
  billable: boolean;
  person: string;
}

export type Run = (call: () => Promise<ActionResult>, done?: (res: ActionResult) => ActionNote | null | void) => void;

interface Times extends TimesConfig {
  run: Run;
  pending: boolean;
  note: ActionNote | null;
  draft: { key: number; value: TimeDraft } | null;
  open: (patch?: Partial<TimeDraft>) => void;
  edit: (row: TimeRow) => void;
  close: () => void;
  ask: (text: string, label: string, call: () => void) => void;
  /** Uhr-Formular auf der Projektseite aufgeklappt. */
  clock: boolean;
  setClock: (open: boolean) => void;
  panelRef: React.RefObject<HTMLDivElement | null>;
  rateFor: (projectId: string, customerId: string | null) => string;
}

const TimesContext = createContext<Times | null>(null);
export function useTimes(): Times {
  const v = useContext(TimesContext);
  if (!v) throw new Error("useTimes ohne TimesProvider");
  return v;
}

export function TimesProvider({ config, children }: { config: TimesConfig; children: ReactNode }) {
  const { run, pending, note, setNote } = useAction();
  // „Zeit eintragen“ aus dem Plus-Menü: `?neu=1` öffnet das Formular einmal und verschwindet dann aus der Adresse.
  const wanted = useSearchParams()?.get("neu") === "1";
  const [seen, setSeen] = useState(wanted);
  useEffect(() => {
    if (wanted) window.history.replaceState(null, "", window.location.pathname);
  }, [wanted]);
  const rateFor = (projectId: string, customerId: string | null): string => {
    const cents = proposedRate(config.projects.find((p) => p.id === projectId), customerId, config.rates);
    return cents === undefined || cents === 0 ? "" : fromCents(cents);
  };
  const blank = (): TimeDraft => {
    const project = config.projects.find((p) => p.id === config.projectId);
    const customerId = project?.customerId ?? null;
    return { projectId: project?.id ?? "", customerId, day: config.today, startTime: "", endTime: "", duration: "", activity: "", rate: rateFor(project?.id ?? "", customerId), billable: project?.rateCents !== 0, person: config.me };
  };
  const [draft, setDraft] = useState<Times["draft"]>(() => (wanted ? { key: 1, value: blank() } : null));
  const [clock, setClock] = useState(false);
  const [confirm, setConfirm] = useState<{ text: string; label: string; call: () => void } | null>(null);
  const dialog = useRef<ConfirmDialogHandle>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  if (seen !== wanted) {
    setSeen(wanted);
    if (wanted) setDraft((d) => ({ key: (d?.key ?? 0) + 1, value: blank() }));
  }

  function show(value: TimeDraft) {
    setNote(null);
    setClock(false);
    setDraft((d) => ({ key: (d?.key ?? 0) + 1, value }));
    requestAnimationFrame(() => panelRef.current?.scrollIntoView({ block: "start", behavior: "smooth" }));
  }
  const value: Times = {
    ...config, run, pending, note, draft, clock, panelRef, rateFor,
    open: (patch) => show({ ...blank(), ...patch }),
    edit: (r) =>
      show({
        id: r.id, projectId: r.projectId ?? "", customerId: r.customerId, day: r.day, startTime: r.startTime ?? "", endTime: r.endTime ?? "", duration: clockDuration(r.minutes), activity: r.activity,
        rate: r.rateCents > 0 ? fromCents(r.rateCents) : "", billable: r.billable, person: r.person,
      }),
    close: () => setDraft(null),
    ask: (text, label, call) => {
      setConfirm({ text, label, call });
      dialog.current?.open();
    },
    setClock: (v) => {
      setNote(null);
      setDraft(null);
      setClock(v);
      if (v) requestAnimationFrame(() => panelRef.current?.scrollIntoView({ block: "start", behavior: "smooth" }));
    },
  };
  return (
    <TimesContext.Provider value={value}>
      {children}
      <ConfirmDialog ref={dialog} message={confirm?.text ?? ""} confirmLabel={confirm?.label ?? ""} tone="danger" onConfirm={() => confirm?.call()} />
    </TimesContext.Provider>
  );
}
