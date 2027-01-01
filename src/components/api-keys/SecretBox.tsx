"use client";

import { useRef, useState } from "react";
import { inputCls } from "@/components/forms/fields";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";

/** Zugangsdaten, die nur einmal zu sehen sind: Feld zum Kopieren und ein klarer Hinweis. */
export function SecretBox({ title, secret, text, onDone }: { title: string; secret: string; text: string; onDone: () => void }) {
  const ref = useRef<HTMLInputElement>(null);
  const [copied, setCopied] = useState(false);
  async function copy() {
    try {
      await navigator.clipboard.writeText(secret);
      setCopied(true);
    } catch {
      // Ohne Zugriff auf die Zwischenablage (http, Berechtigung) bleibt der Text markiert stehen.
      ref.current?.select();
    }
  }
  return (
    <Card title={title}>
      <p className="text-sm text-ink-soft">
        {text} <strong className="font-semibold text-ink">Du siehst ihn nur jetzt.</strong> Gib ihn nicht per E-Mail oder Chat weiter.
      </p>
      <div className="mt-3 flex flex-col gap-2 sm:flex-row">
        <input ref={ref} readOnly aria-label={title} value={secret} onFocus={(e) => e.target.select()} className={`${inputCls} min-w-0 flex-1 font-mono text-[0.8125rem]`} />
        <Button variant="primary" onClick={() => void copy()}>
          {copied ? "Kopiert" : "Kopieren"}
        </Button>
        <Button variant="quiet" onClick={onDone}>
          Fertig
        </Button>
      </div>
    </Card>
  );
}
