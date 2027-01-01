import Link from "next/link";
import { SettingsTabs } from "@/components/SettingsTabs";
import { AuditTabs } from "@/components/settings/AuditTabs";
import { ApproveForm } from "@/components/settings/procedure-doc/ApproveForm";
import { QuestionStep } from "@/components/settings/procedure-doc/QuestionStep";
import { buttonClass } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { DataTable } from "@/components/ui/DataTable";
import { collectFacts } from "@/domain/procedure-doc/facts";
import { procedureDocStatus, type ProcedureDocStatus } from "@/domain/procedure-doc/status";
import { dayDe, listVersions, loadDraft } from "@/domain/procedure-doc/store";
import { berlinDateKey } from "@/lib/berlin-time";
import { getActiveOrg } from "@/lib/org";
import { suggestAnswers } from "@/lib/procedure-doc/changes";
import { STEPS, openQuestions, resumeStep, stepIndex, visibleQuestions, type Answers } from "@/lib/procedure-doc/questions";

export const dynamic = "force-dynamic";

const BASE = "/einstellungen/pruefung/verfahrensdokumentation";
const API = "/api/settings/procedure-doc";

/** Verfahrensdokumentation: Stand, Fragebogen (`?schritt=`), Entwurf, Freigabe und abgelegte Fassungen. */
export default async function VerfahrensdokumentationPage({ searchParams }: { searchParams: Promise<{ schritt?: string | string[] }> }) {
  const org = await getActiveOrg();
  const { schritt } = await searchParams;
  const index = typeof schritt === "string" ? stepIndex(schritt) : -1;
  const draft = await loadDraft(org.id);
  const answers = draft?.answers ?? {};

  return (
    <div className="space-y-6">
      <SettingsTabs active="pruefung" />
      <h1 className="text-[1.75rem] font-bold leading-tight tracking-[-0.02em] wrap-anywhere hyphens-manual">Verfahrens&shy;dokumentation</h1>
      <AuditTabs active="verfahren" />
      {index >= 0 ? (
        <div className="max-w-3xl">
          <QuestionStep key={index} index={index} answers={answers} suggestions={suggestAnswers(await collectFacts(org.id))} />
        </div>
      ) : (
        <Overview orgId={org.id} owner={org.ownerName ?? ""} answers={answers} started={draft !== null} />
      )}
    </div>
  );
}

const HEADLINE: Record<ProcedureDocStatus["state"], (v: number | null) => string> = {
  none: () => "Noch nicht begonnen",
  draft: () => "Entwurf, noch nicht freigegeben",
  approved: (v) => `Fassung ${v} ist aktuell`,
  outdated: (v) => `Seit Fassung ${v} hat sich etwas geändert`,
};
const TONE: Record<ProcedureDocStatus["state"], string> = { none: "text-stamp", draft: "text-seal", approved: "text-ledger", outdated: "text-seal" };

async function Overview({ orgId, owner, answers, started }: { orgId: string; owner: string; answers: Answers; started: boolean }) {
  const [status, versions] = await Promise.all([procedureDocStatus(orgId), listVersions(orgId)]);
  const open = openQuestions(answers);
  const touched = STEPS.map((s) => visibleQuestions(s, answers).some((q) => answers[q.key] !== undefined));
  const finished = touched.every((t, i) => t || STEPS[i]!.questions.every((q) => q.optional));
  const resume = STEPS[resumeStep(answers)]!;
  const next = (status.version ?? 0) + 1;
  const last = versions[0];

  return (
    <>
      <Card>
        <div className="space-y-4">
          <div>
            <p className={`text-lg font-semibold ${TONE[status.state]}`} data-testid="verfahren-stand">
              {HEADLINE[status.state](status.version)}
            </p>
            <p className="mt-1 max-w-3xl text-sm text-ink-soft">
              {status.state === "none"
                ? "Jeder Betrieb muss aufschreiben, wie Belege ankommen, gebucht und aufbewahrt werden. Danach fragt das Finanzamt bei einer Prüfung. Einstellungen, Benutzer und Technik trägt das Programm selbst ein. Dir stellt es nur die Fragen, die es nicht beantworten kann: zehn kurze Schritte, etwa zehn Minuten."
                : last
                  ? `Gültig ab ${dayDe(last.validFrom)}, freigegeben am ${dayDe(last.approvedAt)} von ${last.approvedBy}.${open.length > 0 ? ` ${open.length === 1 ? "Eine Angabe ist" : `${open.length} Angaben sind`} noch offen.` : ""}`
                  : open.length === 0
                    ? "Alle Fragen sind beantwortet. Sieh dir den Entwurf an und gib ihn frei."
                    : `${open.length === 1 ? "Eine Angabe ist" : `${open.length} Angaben sind`} noch offen.`}
            </p>
          </div>
          {status.changes.length > 0 && (
            <div className="rounded-md bg-seal-tint/12 p-3 text-sm">
              <p className="font-medium text-seal">Seit der letzten Fassung hat sich geändert:</p>
              <ul className="mt-1 list-disc space-y-1 pl-5 text-ink-soft wrap-anywhere">
                {status.changes.map((c) => (
                  <li key={c}>{c}</li>
                ))}
              </ul>
            </div>
          )}
          <div className="flex flex-wrap gap-2">
            {(!finished || open.length > 0) && (
              <Link href={`${BASE}?schritt=${resume.key}`} className={buttonClass(status.state === "approved" ? "secondary" : "primary")}>
                {!started ? "Jetzt beginnen" : status.state === "approved" ? "Offene Angaben ergänzen" : "Fortsetzen"}
              </Link>
            )}
            {finished && (status.state === "draft" || status.state === "outdated") && (
              <a href="#freigeben" className={buttonClass(open.length > 0 ? "secondary" : "primary")}>
                {last ? "Neue Fassung freigeben" : "Freigeben"}
              </a>
            )}
            {status.state === "approved" && (
              <a href={`${API}/${status.version}`} target="_blank" rel="noopener" className={buttonClass("primary")}>
                Fassung {status.version} öffnen
              </a>
            )}
            <a href={`${API}/preview`} target="_blank" rel="noopener" className={buttonClass("secondary")}>
              Entwurf ansehen (PDF)
            </a>
            {started && (
              <a href={`${API}/preview?format=html`} className={buttonClass("quiet")}>
                Text für Word
              </a>
            )}
          </div>
          <p className="max-w-3xl border-t border-rule pt-3 text-xs text-ink-muted">
            Beschreibe, wie es bei euch wirklich läuft, und haltet euch daran. Sonst nützt das beste Dokument nichts. Es ersetzt keine steuerliche Beratung.
          </p>
        </div>
      </Card>

      {started && (
        <Card title="Deine Angaben">
          <ol className="grid gap-x-6 sm:grid-cols-2">
            {STEPS.map((s, i) => {
              const missing = open.filter((x) => x.step.key === s.key);
              const optional = s.questions.every((q) => q.optional);
              const state = optional
                ? { text: s.questions.some((q) => answers[q.key]) ? "Ausgefüllt" : "Freiwillig", tone: "text-ink-muted" }
                : !touched[i]
                  ? { text: "Noch nicht begonnen", tone: "text-ink-muted" }
                  : missing.length > 0
                    ? { text: `${missing.length} offen`, tone: "text-seal" }
                    : { text: "Fertig", tone: "text-ledger" };
              return (
                <li key={s.key}>
                  <Link href={`${BASE}?schritt=${s.key}`} className="-mx-2 block rounded-md px-2 py-2.5 hover:bg-well">
                    <span className="flex items-baseline justify-between gap-3 text-sm">
                      <span className="font-medium text-ink">
                        {i + 1}. {s.title}
                      </span>
                      <span className={`shrink-0 text-xs font-medium ${state.tone}`}>{state.text}</span>
                    </span>
                    {touched[i] && missing.length > 0 && <span className="mt-0.5 block text-xs text-ink-muted">{missing.map((x) => x.question.label).join(" ")}</span>}
                  </Link>
                </li>
              );
            })}
          </ol>
        </Card>
      )}

      {started && finished && (
        <div id="freigeben" className="scroll-mt-24">
          <Card title={last ? "Neue Fassung freigeben" : "Freigeben"}>
            {status.state === "approved" && <p className="text-sm text-ink-soft">Seit Fassung {status.version} hat sich nichts geändert. Eine neue ist nicht nötig.</p>}
            {status.state === "approved" ? (
              <details>
                <summary className="flex min-h-8 cursor-pointer items-center text-sm font-medium text-pen">Trotzdem freigeben</summary>
                <div className="mt-4">
                  <ApproveForm key={next} version={next} name={last?.approvedBy ?? owner} today={berlinDateKey(new Date())} earliest={last ? berlinDateKey(last.validFrom) : null} openAnswers={open.length} />
                </div>
              </details>
            ) : (
              <ApproveForm key={next} version={next} name={last?.approvedBy ?? owner} today={berlinDateKey(new Date())} earliest={last ? berlinDateKey(last.validFrom) : null} openAnswers={open.length} />
            )}
          </Card>
        </div>
      )}

      {versions.length > 0 && (
        <Card title="Abgelegte Fassungen">
          <DataTable
            caption="Abgelegte Fassungen der Verfahrensdokumentation"
            rows={versions}
            rowKey={(v) => String(v.version)}
            empty={{ text: "Noch keine Fassung freigegeben." }}
            columns={[
              { key: "version", header: "Fassung", mobile: "title", cell: (v) => `Fassung ${v.version}` },
              { key: "valid", header: "Gültig", mobile: "meta", cell: (v) => `${dayDe(v.validFrom)} bis ${v.validUntil ? dayDe(v.validUntil) : "heute"}` },
              { key: "by", header: "Freigegeben von", mobile: "meta", cell: (v) => `${v.approvedBy}, ${dayDe(v.approvedAt)}` },
              { key: "reason", header: "Anlass", mobile: "meta", cell: (v) => v.reason },
              {
                key: "file",
                header: "Datei",
                align: "right",
                mobile: "action",
                cell: (v) => (
                  <a href={`${API}/${v.version}`} target="_blank" rel="noopener" className={buttonClass("secondary", "sm")} aria-label={`Fassung ${v.version} als PDF öffnen`}>
                    PDF öffnen
                  </a>
                ),
              },
            ]}
          />
        </Card>
      )}
    </>
  );
}
