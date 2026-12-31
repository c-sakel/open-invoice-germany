"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { deniedText } from "@/lib/auth/messages";

export interface ActionNote {
  ok: boolean;
  text: string;
  link?: { href: string; label: string };
}

/** Server-Aktion ausfuehren, Ergebnis als Hinweis behalten, bei Erfolg die Seite neu laden. Fehlende Rechte und Verbindungsabbruch werden gemeldet. */
export function useAction() {
  const router = useRouter();
  const [note, setNote] = useState<ActionNote | null>(null);
  const [pending, start] = useTransition();
  function run<R extends { ok: boolean; error?: string; message?: string }>(call: () => Promise<R>, done?: (res: R) => ActionNote | null | void) {
    if (pending) return;
    start(async () => {
      let res: R;
      try {
        res = await call();
      } catch (e) {
        return setNote({ ok: false, text: deniedText(e) ?? "Keine Verbindung. Bitte noch einmal versuchen." });
      }
      if (!res.ok) setNote({ ok: false, text: res.error ?? "Das hat nicht geklappt." });
      else router.refresh();
      const own = done?.(res);
      if (own !== undefined) setNote(own ?? null);
      else if (res.ok) setNote(res.message ? { ok: true, text: res.message } : null);
    });
  }
  return { run, pending, note, setNote };
}
