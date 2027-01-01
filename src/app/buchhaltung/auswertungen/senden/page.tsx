import { AllowedLink } from "@/components/auth/AllowedLink";
import { IfAllowed, IfDenied } from "@/components/auth/RoleProvider";
import { AdvisorSendForm } from "@/components/accounting/report/AdvisorSendForm";
import { AdvisorSettingsForm } from "@/components/accounting/report/AdvisorSettingsForm";
import { PeriodPicker } from "@/components/accounting/report/PeriodPicker";
import { ReportNav } from "@/components/accounting/report/ReportNav";
import { firstParam } from "@/components/accounting/report/report-page";
import { loadResultContext } from "@/components/accounting/report/result-page";
import { PageHeader } from "@/components/PageHeader";
import { buttonClass } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { listSentReports, planAdvisorFiles } from "@/domain/accounting/report/advisor/send";
import { getAdvisorSettings, nextAutoSend } from "@/domain/accounting/report/advisor/settings";
import { SENDABLE_KINDS, type SendableKind } from "@/domain/accounting/report/files/kinds";
import { loadMailSettings } from "@/domain/email/settings";
import { getActiveOrg } from "@/lib/org";

export const dynamic = "force-dynamic";

const BASE = "/buchhaltung/auswertungen/senden";
const SETTINGS = "/einstellungen/buchhaltung";
const MAIL_SETTINGS = "/einstellungen/email";

const when = (d: Date): string => new Intl.DateTimeFormat("de-DE", { dateStyle: "medium", timeStyle: "short", timeZone: "Europe/Berlin" }).format(d);

/** Auswertungen an die Steuerberatung senden: einmal die Adresse hinterlegen, dann Zeitraum wählen, ansehen, senden. */
export default async function SendReportsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const org = await getActiveOrg();
  const sp = await searchParams;
  const ctx = await loadResultContext(org.id, sp);
  const [settings, mail, plan, sent] = await Promise.all([
    getAdvisorSettings(org.id),
    loadMailSettings(org.id),
    planAdvisorFiles(org.id, { kinds: SENDABLE_KINDS, year: ctx.year, period: ctx.period }, ctx.now),
    listSentReports(org.id),
  ]);
  const wanted = firstParam(sp, "bericht");
  const only = SENDABLE_KINDS.find((k) => k === wanted);
  const preselected: SendableKind[] = only === undefined ? settings.kinds : SENDABLE_KINDS.filter((k) => k === only || settings.kinds.includes(k));
  const form = <AdvisorSettingsForm initial={{ email: settings.email, kinds: settings.kinds, includeCsv: settings.includeCsv, autoEnabled: settings.autoEnabled, autoDay: settings.autoDay, next: nextAutoSend(settings, ctx.now) }} />;

  return (
    <div className="space-y-6">
      <div>
        <ReportNav />
        <PageHeader title="An Steuerberatung senden" subtitle="Auswertungen als PDF und CSV per E-Mail schicken. Du siehst vorher alles." />
      </div>
      {mail !== null ? null : (
        <section role="status" className="card max-w-3xl space-y-3 p-4 sm:p-5.5" data-notice="mail">
          <h2 className="text-[1.0625rem] font-semibold tracking-tight text-ink">Der E-Mail-Versand fehlt noch</h2>
          <p className="text-sm text-ink-soft">Damit das Programm E-Mails senden kann, braucht es einmal die Zugangsdaten deines Postfachs. Die PDF- und CSV-Dateien kannst du auch ohne das laden.</p>
          <IfAllowed href={MAIL_SETTINGS}>
            <AllowedLink hide href={MAIL_SETTINGS} className={buttonClass("primary")}>E-Mail-Versand einrichten</AllowedLink>
          </IfAllowed>
          <IfDenied href={MAIL_SETTINGS}><p className="text-sm text-ink-soft">Einrichten kann das nur, wer den Inhaber-Zugang hat.</p></IfDenied>
        </section>
      )}
      {settings.email === null ? (
        <Card title="Wohin sollen die Auswertungen gehen?">
          <IfAllowed href={SETTINGS}>{form}</IfAllowed>
          <IfDenied href={SETTINGS}><p className="text-sm text-ink-soft">Es ist noch keine Adresse hinterlegt. Eintragen kann sie nur, wer den Inhaber-Zugang hat.</p></IfDenied>
        </Card>
      ) : (
        <>
          <Card title="Was willst du senden?" className="max-w-3xl">
            <div className="space-y-5">
              <PeriodPicker base={BASE} years={ctx.years} year={ctx.year} period={ctx.period} extra={only === undefined ? undefined : { bericht: only }} />
              <AdvisorSendForm
                company={org.legalName}
                to={settings.email}
                year={ctx.year}
                period={ctx.period}
                files={plan.files.map((f) => ({ kind: f.kind, label: f.label, query: { year: f.request.year, period: f.request.period, asOf: f.request.asOf } }))}
                missing={plan.missing.map(({ kind, reason }) => ({ kind, reason }))}
                preselected={preselected}
                includeCsv={settings.includeCsv}
                ready={mail !== null}
              />
            </div>
          </Card>
          <IfAllowed href={SETTINGS}>
            <Card title="Adresse und monatlicher Versand" className="max-w-3xl">
              <details>
                <summary className="inline-flex min-h-9 cursor-pointer items-center text-sm font-medium text-pen hover:underline">{settings.autoEnabled ? `Jeden Monat am ${settings.autoDay}. automatisch. Ändern` : "Automatischer Versand ist aus. Ändern"}</summary>
                <div className="pt-3">{form}</div>
              </details>
            </Card>
          </IfAllowed>
        </>
      )}
      {sent.length === 0 ? null : (
        <Card title="Zuletzt gesendet" className="max-w-3xl">
          <ul className="divide-y divide-rule text-sm">
            {sent.map((m) => (
              <li key={m.id}>
                <AllowedLink href={`/emails/${m.id}`} className="flex min-h-11 flex-wrap items-center justify-between gap-x-4 py-2 hover:underline">
                  <span className="min-w-0 font-medium text-ink [overflow-wrap:anywhere]">{m.subject}</span>
                  <span className={m.status === "FAILED" ? "text-stamp" : "text-ink-muted"}>{m.status === "FAILED" ? "Nicht gesendet" : m.status === "SENT" ? "Gesendet" : "Unterwegs"}, {when(m.at)}</span>
                </AllowedLink>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </div>
  );
}
