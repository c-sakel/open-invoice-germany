"use client";

/** Frisch erstellter Einladungslink: nur jetzt zu sehen, gespeichert ist allein seine Prüfsumme. */
import { useEffect, useRef, useState } from "react";
import { inputCls } from "@/components/forms/fields";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";

export interface NewInvitation {
  url: string;
  email: string;
  mailed: boolean;
}

export function InvitationLink({ link, onDone }: { link: NewInvitation; onDone: () => void }) {
  const [copied, setCopied] = useState(false);
  const ref = useRef<HTMLInputElement>(null);

  async function copy() {
    try {
      await navigator.clipboard.writeText(link.url);
      setCopied(true);
    } catch {
      // Ohne Zugriff auf die Zwischenablage (http, Berechtigung) bleibt der Link markiert stehen.
      ref.current?.select();
    }
  }
  // Ohne Mail liegt der Link gleich in der Zwischenablage.
  useEffect(() => {
    if (link.mailed) return;
    const field = ref.current;
    navigator.clipboard?.writeText(link.url).then(
      () => setCopied(true),
      () => field?.select(),
    );
  }, [link]);

  return (
    <Card title={link.mailed ? "Einladung ist verschickt" : "Einladung ist fertig"}>
      <p className="text-sm text-ink-soft">
        {link.mailed ? `${link.email} bekommt den Link per E-Mail. Du kannst ihn auch selbst weitergeben.` : `Schick diesen Link an ${link.email}.`} Er gilt 7 Tage und nur einmal. Du siehst ihn nur jetzt, später kannst du aber einen neuen erstellen.
      </p>
      <div className="mt-3 flex flex-col gap-2 sm:flex-row">
        <input ref={ref} readOnly aria-label="Einladungslink" value={link.url} onFocus={(e) => e.target.select()} className={`${inputCls} min-w-0 flex-1`} />
        <Button variant="primary" onClick={() => void copy()}>
          {copied ? "Kopiert" : "Link kopieren"}
        </Button>
        <Button variant="quiet" onClick={onDone}>
          Fertig
        </Button>
      </div>
    </Card>
  );
}
