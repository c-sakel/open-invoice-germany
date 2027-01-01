import { getActiveOrg } from "@/lib/org";
import { SettingsTabs } from "@/components/SettingsTabs";
import { listDunningStages } from "@/domain/dunning/stages";
import { loadDunningSettings } from "@/domain/dunning/settings";
import { listBaseRates, missingBaseRateHalfYear, publishedBaseRateHint, rateForDate } from "@/domain/dunning/base-rate";
import { DunningStagesEditor } from "@/components/dunning/DunningStagesEditor";
import { DunningSettingsForm } from "@/components/dunning/DunningSettingsForm";
import { BaseRateTable } from "@/components/dunning/BaseRateTable";

export const dynamic = "force-dynamic";

export default async function DunningSettingsPage() {
  const org = await getActiveOrg();
  const [stages, settings, baseRates] = await Promise.all([listDunningStages(org.id), loadDunningSettings(org.id), listBaseRates(org.id)]);

  const missing = missingBaseRateHalfYear(baseRates, new Date());
  const lastRatePercent = baseRates.length > 0 ? (rateForDate(baseRates, new Date()).rateBp / 100).toFixed(2).replace(".", ",") : null;

  return (
    <div className="space-y-6">
      <SettingsTabs active="mahnwesen" />
      <h1 className="text-[1.75rem] font-bold leading-tight tracking-[-0.02em]">Mahnwesen</h1>

      <section className="space-y-3">
        <h2 className="text-sm font-semibold text-ink">Einstellungen</h2>
        <DunningSettingsForm initial={settings} />
      </section>

      <section className="space-y-3">
        <h2 className="text-sm font-semibold text-ink">Basiszinssatz-Historie (§ 288 Abs. 1 Satz 2 BGB)</h2>
        {missing && (
          <p role="alert" className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900">
            Für das {missing.label} ist kein Basiszinssatz hinterlegt.
            {lastRatePercent ? ` Bis zur Eingabe wird mit dem letzten Satz (${lastRatePercent} %) gerechnet.` : ""}
            {publishedBaseRateHint(missing.validFrom)}
          </p>
        )}
        <BaseRateTable initial={baseRates.map((r) => ({ id: r.id, validFrom: r.validFrom.toISOString().slice(0, 10), rateBp: r.rateBp, source: r.source }))} />
      </section>

      <section className="space-y-3">
        <h2 className="text-sm font-semibold text-ink">Mahnstufen</h2>
        <DunningStagesEditor initialStages={stages} />
      </section>
    </div>
  );
}
