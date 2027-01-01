import { AllowedLink } from "@/components/auth/AllowedLink";
import { ExplainGap } from "@/components/audit/audit-forms";
import { AuditTabs } from "@/components/settings/AuditTabs";
import { SettingsTabs } from "@/components/SettingsTabs";
import { Card } from "@/components/ui/Card";
import { actorNames } from "@/domain/audit/actor-names";
import { listGapExplanations } from "@/domain/audit/controls/number-gaps";
import { loadNumberSeries, NUMBERED_DOCS, type NumberedDoc } from "@/domain/audit/controls/number-read";
import { getActiveOrg } from "@/lib/org";

export const dynamic = "force-dynamic";

const day = new Intl.DateTimeFormat("de-DE", { dateStyle: "medium", timeZone: "Europe/Berlin" });
const range = (from: string, to: string): string => (from === to ? from : `${from} bis ${to}`);

/** Luecken und Doppelte je Nummernkreis, mit Erklaerung durch den Inhaber. */
export default async function NumbersPage() {
  const org = await getActiveOrg();
  const [series, explanations] = await Promise.all([loadNumberSeries(org.id), listGapExplanations(org.id)]);
  const name = await actorNames(explanations.map((e) => e.actor));
  const used = series.filter((s) => s.total > 0 || s.gaps.length > 0);
  return (
    <div className="space-y-6">
      <SettingsTabs active="pruefung" />
      <h1 className="text-[1.75rem] font-bold leading-tight tracking-[-0.02em]">Prüfung</h1>
      <AuditTabs active="uebersicht" />
      <div className="max-w-3xl space-y-1">
        <h2 className="text-xl font-bold tracking-tight">Nummern</h2>
        <p className="text-sm text-ink-soft">
          Eine fehlende Nummer ist nicht verboten, du musst sie nur erklären können. Entwürfe ohne Nummer zählen nicht. Hast du die nächste Nummer in den{" "}
          <AllowedLink href="/einstellungen/nummernkreise" className="font-medium text-pen hover:underline">
            Nummernkreisen
          </AllowedLink>{" "}
          selbst vorgestellt, gilt der Sprung als erklärt.
        </p>
      </div>

      {used.length === 0 && <Card>Noch keine Nummer vergeben.</Card>}
      {used.map((s) => (
        <Card key={s.docType} title={NUMBERED_DOCS[s.docType]}>
          <p className="text-sm text-ink-soft">
            {s.total.toLocaleString("de-DE")} {s.total === 1 ? "Nummer" : "Nummern"} vergeben.
            {s.gaps.length === 0 && s.duplicates.length === 0 ? " Alles in Ordnung." : ""}
            {s.explained > 0 ? ` ${s.explained.toLocaleString("de-DE")} fehlende ${s.explained === 1 ? "ist" : "sind"} erklärt.` : ""}
            {s.foreign > 0 ? ` ${s.foreign.toLocaleString("de-DE")} ${s.foreign === 1 ? "stammt" : "stammen"} aus einem anderen Nummernkreis und ${s.foreign === 1 ? "wird" : "werden"} nur auf Doppelte geprüft.` : ""}
          </p>
          {s.duplicates.length > 0 && (
            <ul className="mt-3 space-y-1 text-sm text-stamp">
              {s.duplicates.slice(0, 50).map((d) => (
                <li key={d.number}>
                  {d.number} ist {d.times} Mal vergeben.
                </li>
              ))}
            </ul>
          )}
          {s.gaps.length > 0 && (
            <ul className="mt-3 divide-y divide-rule">
              {s.gaps.slice(0, 100).map((g) => (
                <li key={`${g.seriesKey}-${g.from}`} className="flex flex-wrap items-center justify-between gap-3 py-3 last:pb-0" data-testid="luecke">
                  <div className="min-w-0">
                    <p className="font-semibold [overflow-wrap:anywhere]">{range(g.fromNumber, g.toNumber)}</p>
                    <p className="text-sm text-ink-soft">{g.count === 1 ? "Diese Nummer fehlt." : `${g.count.toLocaleString("de-DE")} Nummern fehlen.`}</p>
                  </div>
                  <ExplainGap docType={s.docType} seriesKey={g.seriesKey} from={g.from} to={g.to} label={range(g.fromNumber, g.toNumber)} />
                </li>
              ))}
              {s.gaps.length > 100 && <li className="py-3 text-sm text-ink-muted">und {s.gaps.length - 100} weitere Lücken</li>}
            </ul>
          )}
        </Card>
      ))}

      {explanations.length > 0 && (
        <Card title="Deine Erklärungen">
          <ul className="divide-y divide-rule text-sm">
            {explanations.map((e) => (
              <li key={e.id} className="py-3 first:pt-0 last:pb-0">
                <p className="font-semibold [overflow-wrap:anywhere]">
                  {NUMBERED_DOCS[e.docType as NumberedDoc] ?? e.docType}: {range(e.fromNumber, e.toNumber)}
                </p>
                <p className="[overflow-wrap:anywhere]">{e.reason}</p>
                <p className="text-ink-muted [overflow-wrap:anywhere]">
                  {day.format(e.createdAt)}, {name(e.actor)}
                </p>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </div>
  );
}
