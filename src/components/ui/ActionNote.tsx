"use client";

import { AllowedLink } from "@/components/auth/AllowedLink";
import { useEffect, useRef } from "react";
import type { ActionNote as Note } from "./use-action";

/** Ergebnis einer Aktion: Erfolg ruhig, Fehler deutlich; rueckt ins Bild, wenn der Knopf weiter unten stand. */
export function ActionNote({ note }: { note: Note | null }) {
  const ref = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (note) ref.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [note]);
  if (!note) return null;
  return (
    <p ref={ref} role={note.ok ? "status" : "alert"} className={`scroll-my-24 rounded-md p-3 text-sm ${note.ok ? "bg-pen-wash text-ink" : "bg-stamp-tint/12 text-stamp"}`}>
      {note.text}
      {note.link && (
        <>
          {" "}
          <AllowedLink href={note.link.href} className="font-medium text-pen hover:underline">
            {note.link.label}
          </AllowedLink>
        </>
      )}
    </p>
  );
}
