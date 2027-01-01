"use client";

/** Laufende Uhr in der Kopfleiste (Handy) und oben im Menü (Computer): sehen, hinspringen, anhalten. Ohne Uhr nichts. */
import Link from "next/link";
import { useEffect } from "react";
import { stopTimerAction } from "@/app/actions/time";
import { NavIcon } from "@/components/shell/NavIcons";
import { useAction } from "@/components/ui/use-action";
import { dotClass } from "@/components/project/project-ui";
import { useElapsed } from "./use-elapsed";

export interface ShellTimer {
  /** Projekt, sonst Kunde. */
  label: string;
  activity: string;
  color: string | null;
  elapsedMs: number;
}

const NOTE_MS = 6000;

export function RunningTimer({ timer, variant }: { timer: ShellTimer | null; variant: "bar" | "side" | "mini" }) {
  const { run, pending, note, setNote } = useAction();
  useEffect(() => {
    if (!note?.ok) return;
    const t = setTimeout(() => setNote(null), NOTE_MS);
    return () => clearTimeout(t);
  }, [note, setNote]);

  if (note && (!note.ok || timer === null)) {
    return (
      <Link href="/zeiten" role={note.ok ? "status" : "alert"} onClick={() => setNote(null)} className={`flex min-h-10 items-center rounded-md px-2.5 py-1 text-[0.8125rem] font-medium ${note.ok ? "bg-pen-wash text-pen" : "bg-stamp-tint/12 text-stamp"}`}>
        {variant === "mini" ? (note.ok ? "✓" : "!") : note.text}
      </Link>
    );
  }
  if (timer === null) return null;
  return <Running timer={timer} variant={variant} pending={pending} onStop={() => run(() => stopTimerAction())} />;
}

function Running({ timer, variant, pending, onStop }: { timer: ShellTimer; variant: "bar" | "side" | "mini"; pending: boolean; onStop: () => void }) {
  const time = useElapsed(timer.elapsedMs);
  const what = `${timer.label}: ${timer.activity}`;
  const dot = <span aria-hidden="true" className={`h-2 w-2 shrink-0 rounded-full motion-safe:animate-pulse ${dotClass(timer.color ?? "green")}`} />;
  return (
    <div className={`flex items-center rounded-md bg-pen-wash text-pen ${variant === "mini" ? "flex-col gap-0.5 p-1" : "gap-1 p-1 pl-2.5"}`} data-testid="running-timer">
      <Link href="/zeiten" title={what} aria-label={`Uhr läuft für ${what}. Zu den Zeiten`} className="flex min-h-8 min-w-0 flex-1 items-center gap-2">
        {variant !== "mini" && dot}
        <span className="min-w-0">
          <span className={`tabular block font-semibold leading-tight ${variant === "mini" ? "text-[0.6875rem]" : "text-sm"}`}>{variant === "mini" ? time.split(":").slice(0, 2).join(":") : time}</span>
          {variant === "side" && <span className="block truncate text-xs text-ink-soft">{timer.label}</span>}
        </span>
      </Link>
      <button type="button" disabled={pending} onClick={onStop} aria-label="Uhr anhalten und Zeit eintragen" title="Anhalten und eintragen" className="grid h-9 w-9 shrink-0 place-items-center rounded-md bg-pen-fill text-on-accent transition-colors hover:bg-pen-fill-hover disabled:opacity-50">
        <NavIcon name="stop" className="h-5 w-5 fill-current" />
      </button>
    </div>
  );
}
