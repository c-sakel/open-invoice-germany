"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { answerZeroRateQuestionAction } from "@/app/actions/accounting";
import { useRole } from "@/components/auth/RoleProvider";
import { ErrorBanner } from "@/components/forms/fields";
import { Button } from "@/components/ui/Button";
import type { OpenZeroRateQuestion, ZeroRateCategory, ZeroRateChoice } from "@/domain/accounting/zero-rate";

interface Text {
  title: (n: string) => string;
  choices: readonly { value: ZeroRateChoice; label: string; hint: string }[];
}

const TEXT: Readonly<Record<ZeroRateCategory, Text>> = {
  G: {
    title: (n) => `${n} ohne Umsatzsteuer an Kunden außerhalb der EU: Was hast du verkauft?`,
    choices: [
      { value: "SERVICE", label: "Dienstleistungen", hint: "zum Beispiel Hosting, Software oder Beratung" },
      { value: "GOODS", label: "Waren", hint: "die du dorthin verschickt hast" },
    ],
  },
  AE: {
    title: (n) => `${n} ohne Umsatzsteuer, die Steuer schuldet der Kunde: Wer sind diese Kunden?`,
    choices: [
      { value: "SERVICE", label: "Firmen in anderen EU-Ländern", hint: "denen du Dienstleistungen verkauft hast" },
      { value: "DOMESTIC", label: "Firmen in Deutschland", hint: "zum Beispiel Bauleistungen nach § 13b" },
    ],
  },
};

/** Fragt einmal je Steuerfall nach, statt eine Kontonummer zu verlangen; ohne offene Frage erscheint nichts. */
export function ZeroRateQuestions({ questions }: { questions: readonly OpenZeroRateQuestion[] }) {
  const router = useRouter();
  const role = useRole();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);

  function answer(category: ZeroRateCategory, choice: ZeroRateChoice) {
    setError(null);
    setInfo(null);
    start(async () => {
      const r = await answerZeroRateQuestionAction({ category, choice });
      if (r.ok) setInfo(`Gespeichert (Konto ${r.data.account}). Wartende Rechnungen werden jetzt gebucht, ältere mit „Bestand aufbauen“ in den Einstellungen der Buchhaltung.`);
      else setError(r.error);
      router.refresh();
    });
  }

  // Die Zuordnung darf nur der Inhaber ändern.
  if (role !== "INHABER") return null;
  if (questions.length === 0 && info === null && error === null) return null;
  return (
    <div className="space-y-3">
      <ErrorBanner message={error ?? undefined} />
      {info && <p className="rounded-md bg-well px-3 py-2 text-sm text-ink-soft" role="status">{info}</p>}
      {questions.map((q) => {
        const t = TEXT[q.category];
        const n = q.count === 1 ? "1 Rechnung" : `${q.count.toLocaleString("de-DE")} Rechnungen`;
        return (
          <fieldset key={q.category} disabled={pending} className="rounded-[var(--radius-card)] bg-well px-4 py-4">
            <legend className="sr-only">{t.title(n)}</legend>
            <p aria-hidden className="font-medium">{t.title(n)}</p>
            <p className="mt-1 text-sm text-ink-soft">Davon hängen Konto und Umsatzsteuer-Voranmeldung ab. Deine Antwort gilt auch für künftige Rechnungen. Hast du beides verkauft, frag vorher deine Steuerberatung.</p>
            <div className="mt-3 flex flex-wrap gap-3">
              {t.choices.map((c) => (
                <div key={c.value} className="flex max-w-xs flex-col gap-1">
                  <Button variant="secondary" disabled={pending} onClick={() => answer(q.category, c.value)}>
                    {c.label}
                  </Button>
                  <span className="text-xs text-ink-muted">{c.hint}</span>
                </div>
              ))}
            </div>
          </fieldset>
        );
      })}
    </div>
  );
}
