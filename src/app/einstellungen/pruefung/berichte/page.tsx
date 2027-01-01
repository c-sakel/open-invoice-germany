import { AcknowledgeReport, CreateReportButton } from "@/components/audit/audit-forms";
import { AuditTabs } from "@/components/settings/AuditTabs";
import { SettingsTabs } from "@/components/SettingsTabs";
import { TonePill } from "@/components/StatusBadge";
import { buttonClass } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { actorNames } from "@/domain/audit/actor-names";
import { listControlReports } from "@/domain/audit/controls/report";
import { reportTitle } from "@/domain/audit/controls/state-text";
import { getActiveOrg } from "@/lib/org";

export const dynamic = "force-dynamic";

const dateTime = new Intl.DateTimeFormat("de-DE", { dateStyle: "medium", timeStyle: "short", timeZone: "Europe/Berlin" });
const LIMIT = 60;

/** Kontrollberichte: Nachweis, dass die Kontrollen laufen und jemand hinsieht. */
export default async function ControlReportsPage() {
  const org = await getActiveOrg();
  const reports = await listControlReports(org.id, LIMIT);
  const name = await actorNames(reports.flatMap((r) => [r.actor, ...r.acks.map((a) => a.actor)]));
  return (
    <div className="space-y-6">
      <SettingsTabs active="pruefung" />
      <h1 className="text-[1.75rem] font-bold leading-tight tracking-[-0.02em]">Prüfung</h1>
      <AuditTabs active="uebersicht" />
      <div className="max-w-3xl space-y-3">
        <div className="space-y-1">
          <h2 className="text-xl font-bold tracking-tight">Kontrollberichte</h2>
          <p className="text-sm text-ink-soft">
            Zu Beginn jedes Monats hält das Programm fest, was die Kontrollen ergeben haben. Ein Bericht lässt sich danach nicht mehr ändern. Bestätige ihn mit „Gesehen“, dann ist auch belegt, dass du hingeschaut hast.
          </p>
        </div>
        <CreateReportButton />
      </div>

      <Card>
        {reports.length === 0 ? (
          <p className="text-sm text-ink-soft">Noch kein Bericht. Der erste entsteht zum nächsten Monatsanfang von selbst.</p>
        ) : (
          <ul className="divide-y divide-rule">
            {reports.map((r) => (
              <li key={r.id} className="space-y-2 py-4 first:pt-0 last:pb-0" data-testid="kontrollbericht">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0 flex-1 basis-60">
                    <p className="font-semibold">{reportTitle(r)}</p>
                    <p className="text-sm text-ink-soft">
                      Stand {dateTime.format(r.createdAt)}, {r.controls} Kontrollen
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <TonePill tone={r.actionCount > 0 ? "stamp" : r.hintCount > 0 ? "seal" : "ledger"}>
                      {r.actionCount > 0 ? `${r.actionCount} offen` : r.hintCount > 0 ? `${r.hintCount} ${r.hintCount === 1 ? "Hinweis" : "Hinweise"}` : "In Ordnung"}
                    </TonePill>
                    <a href={`/api/settings/audit/controls/${r.id}?format=pdf`} download className={buttonClass("quiet", "sm")} aria-label={`${reportTitle(r)} als PDF laden`}>
                      PDF
                    </a>
                    <a href={`/api/settings/audit/controls/${r.id}?format=csv`} download className={buttonClass("quiet", "sm")} aria-label={`${reportTitle(r)} als Tabelle laden`}>
                      Tabelle
                    </a>
                  </div>
                </div>
                {r.acks.map((a) => (
                  <p key={a.createdAt.toISOString()} className="text-sm text-ink-soft [overflow-wrap:anywhere]">
                    <span aria-hidden="true" className="text-ledger">✓ </span>Gesehen am {dateTime.format(a.createdAt)} von {name(a.actor)}
                    {a.note ? `: ${a.note}` : ""}
                  </p>
                ))}
                <AcknowledgeReport reportId={r.id} label={reportTitle(r)} />
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}
