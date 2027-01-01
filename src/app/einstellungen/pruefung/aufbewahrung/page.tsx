import { RetentionHoldForm } from "@/components/audit/audit-forms";
import { AuditTabs } from "@/components/settings/AuditTabs";
import { SettingsTabs } from "@/components/SettingsTabs";
import { TonePill } from "@/components/StatusBadge";
import { Card } from "@/components/ui/Card";
import { actorNames } from "@/domain/audit/actor-names";
import { retentionOverview, type RetentionRow } from "@/domain/audit/retention";
import { formatIsoDayDe } from "@/lib/iso-day";
import { getActiveOrg } from "@/lib/org";

export const dynamic = "force-dynamic";

const day = new Intl.DateTimeFormat("de-DE", { dateStyle: "medium", timeZone: "Europe/Berlin" });

function endText(r: RetentionRow): string {
  if (r.oldestYear === null) return "Noch nichts vorhanden.";
  if (r.held) return `Ältestes Jahr ${r.oldestYear}: Die Frist läuft weiter, bis du sie freigibst.`;
  if (r.over) return `Ältestes Jahr ${r.oldestYear}: Die Frist endete am ${formatIsoDayDe(r.earliestEnd ?? "")}.`;
  return `Ältestes Jahr ${r.oldestYear}: aufbewahren mindestens bis ${formatIsoDayDe(r.earliestEnd ?? "")}.`;
}

/** Aufbewahrungsfristen je Unterlagenart und Ablaufhemmung je Jahr. */
export default async function RetentionPage() {
  const org = await getActiveOrg();
  const view = await retentionOverview(org.id);
  const name = await actorNames(view.years.flatMap((y) => (y.hold ? [y.hold.actor] : [])));
  return (
    <div className="space-y-6">
      <SettingsTabs active="pruefung" />
      <h1 className="text-[1.75rem] font-bold leading-tight tracking-[-0.02em]">Prüfung</h1>
      <AuditTabs active="uebersicht" />
      <div className="max-w-3xl space-y-1">
        <h2 className="text-xl font-bold tracking-tight">Aufbewahrung</h2>
        <p className="text-sm text-ink-soft">So lange musst du deine Unterlagen behalten. Das Programm löscht nichts von selbst, auch nach Ablauf der Frist nicht.</p>
      </div>

      <Card title="Fristen">
        <ul className="divide-y divide-rule">
          {view.rows.map((r) => (
            <li key={r.key} className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2 py-3 first:pt-0 last:pb-0" data-testid={`frist-${r.key}`}>
              <div className="min-w-0 flex-1 basis-60">
                <p className="font-semibold">{r.label}</p>
                <p className="text-sm text-ink-soft">{r.hint}</p>
                <p className="text-sm">{endText(r)}</p>
              </div>
              <TonePill tone="neutral">{r.years} Jahre</TonePill>
            </li>
          ))}
        </ul>
        <details className="group mt-3 text-sm">
          <summary className="inline-flex min-h-8 cursor-pointer items-center text-ink-muted hover:text-ink">Warum so lange?</summary>
          <p className="max-w-2xl text-ink-soft">
            Die Frist beginnt am Ende des Jahres, in dem der letzte Eintrag gemacht wurde oder der Beleg entstanden ist. Sie endet nicht, solange die Unterlagen für eine Steuer wichtig sind, die noch nicht endgültig feststeht. (§ 147 AO, GoBD Rz. 113 bis 135)
          </p>
        </details>
      </Card>

      <Card title="Frist läuft weiter">
        <p className="max-w-3xl text-sm text-ink-soft">Läuft für ein Jahr eine Prüfung oder ein Einspruch, darf nichts weg, auch wenn die Frist sonst vorbei wäre. Halte das hier fest. Jeder Eintrag bleibt mit Datum und Grund stehen.</p>
        {view.years.length === 0 ? (
          <p className="mt-3 text-sm text-ink-soft">Noch keine Unterlagen vorhanden.</p>
        ) : (
          <ul className="mt-3 divide-y divide-rule">
            {view.years.map(({ year, hold }) => (
              <li key={year} className="flex flex-wrap items-center justify-between gap-3 py-3 last:pb-0" data-testid={`jahr-${year}`}>
                <div className="min-w-0 flex-1 basis-60">
                  <p className="font-semibold">
                    {year} {hold?.active && <TonePill tone="seal">Frist läuft weiter</TonePill>}
                  </p>
                  {hold && (
                    <p className="text-sm text-ink-soft [overflow-wrap:anywhere]">
                      {hold.active ? "" : "Freigegeben: "}
                      {hold.reason} ({day.format(hold.createdAt)}, {name(hold.actor)})
                    </p>
                  )}
                </div>
                <RetentionHoldForm year={year} active={hold?.active === true} />
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}
