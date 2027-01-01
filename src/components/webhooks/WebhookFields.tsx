"use client";

import { inputCls } from "@/components/forms/fields";
import { WEBHOOK_EVENT_GROUPS } from "@/lib/webhook-labels";

export interface WebhookDraft {
  url: string;
  events: string[];
}

/** Zieladresse und Ereignisse eines Webhooks, beim Anlegen und Aendern dieselben. */
export function WebhookFields({ value, onChange }: { value: WebhookDraft; onChange: (v: WebhookDraft) => void }) {
  const set = (names: string[], on: boolean) => onChange({ ...value, events: on ? [...new Set([...value.events, ...names])] : value.events.filter((e) => !names.includes(e)) });
  return (
    <div className="space-y-5">
      <label className="flex max-w-xl flex-col gap-1 text-sm">
        <span className="font-medium text-ink-soft">Zieladresse</span>
        <input type="url" required pattern="https://.*" title="Die Adresse muss mit https:// beginnen." className={inputCls} value={value.url} placeholder="https://beispiel.example/webhook" onChange={(e) => onChange({ ...value, url: e.target.value })} />
        <span className="text-xs text-ink-muted">Diese Adresse nennt dir das andere Programm. Sie beginnt mit https.</span>
      </label>
      <fieldset>
        <legend className="mb-2 text-sm font-medium text-ink-soft">Wann soll es Bescheid bekommen?</legend>
        <div className="grid gap-x-8 gap-y-4 sm:grid-cols-2">
          {WEBHOOK_EVENT_GROUPS.map((g) => {
            const names = Object.keys(g.events);
            const all = names.every((n) => value.events.includes(n));
            return (
              <div key={g.label}>
                <label className="flex min-h-8 items-center gap-2 text-sm font-semibold text-ink">
                  <input type="checkbox" className="h-4 w-4" checked={all} ref={(el) => void (el && (el.indeterminate = !all && names.some((n) => value.events.includes(n))))} onChange={() => set(names, !all)} />
                  {g.label}
                </label>
                <div className="ml-6">
                  {Object.entries(g.events).map(([name, label]) => (
                    <label key={name} className="flex min-h-8 items-center gap-2 text-sm text-ink">
                      <input type="checkbox" className="h-4 w-4" checked={value.events.includes(name)} onChange={(e) => set([name], e.target.checked)} />
                      {label}
                    </label>
                  ))}
                </div>
              </div>
            );
          })}
        </div>
      </fieldset>
    </div>
  );
}
