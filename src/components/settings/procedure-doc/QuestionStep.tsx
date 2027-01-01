"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { saveProcedureAnswersAction } from "@/app/actions/procedure-doc";
import { inputCls } from "@/components/forms/fields";
import { ActionNote } from "@/components/ui/ActionNote";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { useAction } from "@/components/ui/use-action";
import { LONG_MAX, STEPS, TEXT_MAX, effectiveAnswers, visibleQuestions, type Answer, type Answers, type Question } from "@/lib/procedure-doc/questions";

const BASE = "/einstellungen/pruefung/verfahrensdokumentation";
/** Ab so vielen Möglichkeiten ein Auswahlfeld statt einzelner Knöpfe. */
const SELECT_FROM = 6;
const UNKNOWN = "?";

interface Props {
  index: number;
  answers: Answers;
  /** Vorschläge aus dem, was das Programm weiß; gespeichert wird erst mit „Weiter“. */
  suggestions: Record<string, string | string[]>;
}

/** Ein Schritt des Fragebogens. Jeder Wechsel speichert. */
export function QuestionStep({ index, answers, suggestions }: Props) {
  const step = STEPS[index]!;
  const router = useRouter();
  const { run, pending, note } = useAction();
  const [own, setOwn] = useState<Record<string, Answer>>({});

  const suggested = Object.fromEntries(step.questions.filter((q) => answers[q.key] === undefined && suggestions[q.key] !== undefined).map((q) => [q.key, suggestions[q.key]!]));
  const values = effectiveAnswers({ ...suggested, ...answers, ...own });
  const questions = visibleQuestions(step, values);
  const last = index === STEPS.length - 1;
  const set = (key: string, v: Answer) => setOwn((o) => ({ ...o, [key]: v }));

  /** Weiter bestätigt den ganzen Schritt (auch Vorschläge, Leeres bleibt offen); Zurück und Später sichern nur eigene Eingaben. */
  function go(href: string, confirm: boolean) {
    const data = confirm ? Object.fromEntries(questions.map((q) => [q.key, values[q.key] ?? (q.optional ? "" : null)])) : own;
    if (Object.keys(data).length === 0) return router.push(href);
    run(
      () => saveProcedureAnswersAction(data),
      (r) => {
        if (r.ok) router.push(href);
      },
    );
  }

  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        go(last ? BASE : `${BASE}?schritt=${STEPS[index + 1]!.key}`, true);
      }}
    >
      <div>
        <p className="text-sm font-medium text-ink-muted">
          Schritt {index + 1} von {STEPS.length}
        </p>
        <div role="progressbar" aria-label="Fortschritt" aria-valuemin={1} aria-valuemax={STEPS.length} aria-valuenow={index + 1} className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-well">
          <div className="h-full rounded-full bg-pen-fill" style={{ width: `${((index + 1) / STEPS.length) * 100}%` }} />
        </div>
      </div>
      <Card title={step.title}>
        <p className="-mt-2 mb-5 text-sm text-ink-soft">{step.intro}</p>
        <div className="space-y-6">
          {questions.map((q) => (
            <QuestionField key={q.key} q={q} value={values[q.key]} suggested={own[q.key] === undefined && suggested[q.key] !== undefined} note={q.note?.(values) ?? null} onChange={(v) => set(q.key, v)} />
          ))}
        </div>
      </Card>
      <ActionNote note={note} />
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" variant="primary" disabled={pending} className="order-last ml-auto">
          {pending ? "Speichern…" : last ? "Fertig" : "Weiter"}
        </Button>
        {index > 0 && (
          <Button variant="secondary" disabled={pending} onClick={() => go(`${BASE}?schritt=${STEPS[index - 1]!.key}`, false)}>
            Zurück
          </Button>
        )}
        <Button variant="quiet" disabled={pending} onClick={() => go(BASE, false)}>
          Später weiter
        </Button>
      </div>
    </form>
  );
}

interface FieldProps {
  q: Question;
  value: Answer | undefined;
  suggested: boolean;
  note: string | null;
  onChange: (v: Answer) => void;
}

const optionCls = (on: boolean): string =>
  `flex min-h-11 cursor-pointer items-center gap-2.5 rounded-[var(--radius-control)] px-3 py-2 text-sm ring-1 ring-inset has-focus-visible:outline-2 has-focus-visible:outline-focus ${on ? "bg-pen-wash font-medium text-ink ring-pen" : "text-ink-soft ring-rule-strong hover:bg-well"}`;

function QuestionField({ q, value, suggested, note, onChange }: FieldProps) {
  const hintId = q.hint ? `${q.key}-hint` : undefined;
  const head = (
    <>
      <span className="font-medium text-ink">{q.label}</span>
      {suggested && <span className="ml-2 inline-block rounded-full bg-seal-tint/12 px-2 py-0.5 text-xs font-medium text-seal">Vorschlag, bitte prüfen</span>}
      {value === null && q.kind !== "choice" && q.kind !== "multi" && <span className="ml-2 text-xs text-ink-muted">bleibt offen</span>}
    </>
  );
  const below = (
    <>
      {note && (
        <p role="status" className="mt-2 rounded-md bg-seal-tint/12 p-3 text-sm text-seal">
          {note}
        </p>
      )}
    </>
  );

  if (q.kind === "choice" && q.options!.length >= SELECT_FROM) {
    return (
      <div>
        <label className="grid items-center gap-1.5 text-sm sm:grid-cols-[1fr_16rem] sm:gap-4">
          <span>
            {head}
            {q.hint && <span className="block text-xs text-ink-muted">{q.hint}</span>}
          </span>
          <select className={`${inputCls} w-full`} value={value === null ? UNKNOWN : typeof value === "string" ? value : ""} onChange={(e) => onChange(e.target.value === UNKNOWN ? null : e.target.value)}>
            {value === undefined && <option value="">Bitte wählen</option>}
            {q.options!.map((x) => (
              <option key={x.value} value={x.value}>
                {x.label}
              </option>
            ))}
            <option value={UNKNOWN}>Weiß ich nicht</option>
          </select>
        </label>
        {below}
      </div>
    );
  }

  if (q.kind === "choice" || q.kind === "multi") {
    const multi = q.kind === "multi";
    const picked = Array.isArray(value) ? value : [];
    return (
      <fieldset aria-describedby={hintId}>
        <legend className="mb-2 text-sm">{head}</legend>
        {q.hint && (
          <p id={hintId} className="-mt-1 mb-2 text-xs text-ink-muted">
            {q.hint}
          </p>
        )}
        {multi && <p className="-mt-1 mb-2 text-xs text-ink-muted">Mehrere möglich.</p>}
        <div className="grid gap-2 sm:grid-cols-2">
          {q.options!.map((x) => {
            const on = multi ? picked.includes(x.value) : value === x.value;
            return (
              <label key={x.value} className={optionCls(on)}>
                <input
                  type={multi ? "checkbox" : "radio"}
                  name={q.key}
                  value={x.value}
                  checked={on}
                  onChange={() => onChange(multi ? (on ? picked.filter((v) => v !== x.value) : [...picked, x.value]) : x.value)}
                  className="h-4 w-4 shrink-0"
                />
                {x.label}
              </label>
            );
          })}
          <label className={optionCls(value === null)}>
            <input type={multi ? "checkbox" : "radio"} name={q.key} value={UNKNOWN} checked={value === null} onChange={() => onChange(null)} className="h-4 w-4 shrink-0" />
            Weiß ich nicht
          </label>
        </div>
        {below}
      </fieldset>
    );
  }

  const text = typeof value === "string" ? value : "";
  const common = { className: `${inputCls} w-full`, value: text, placeholder: q.placeholder, "aria-describedby": hintId, onChange: (e: { target: { value: string } }) => onChange(e.target.value) };
  return (
    <div>
      <label className="flex flex-col gap-1.5 text-sm">
        <span>{head}</span>
        {q.kind === "long" ? <textarea rows={3} maxLength={LONG_MAX} {...common} /> : q.kind === "date" ? <input type="date" {...common} className={`${inputCls} w-full sm:w-52`} /> : <input type="text" maxLength={TEXT_MAX} {...common} />}
      </label>
      <div className="mt-1 flex flex-wrap items-center justify-between gap-x-3">
        <p id={hintId} className="text-xs text-ink-muted">
          {q.hint}
        </p>
        {!q.optional && value !== null && (
          <button type="button" className="min-h-8 text-xs font-medium text-pen hover:underline" aria-label={`Weiß ich nicht: ${q.label}`} onClick={() => onChange(null)}>
            Weiß ich nicht
          </button>
        )}
      </div>
      {below}
    </div>
  );
}
