import { berlinYear } from "@/lib/berlin-time";
import { getActiveOrg } from "@/lib/org";
import { listNumberRanges } from "@/domain/numbering/ranges";
import { SettingsTabs } from "@/components/SettingsTabs";
import { NumberRangesEditor } from "@/components/settings/NumberRangesEditor";

export const dynamic = "force-dynamic";

export default async function NumberRangesPage() {
  const org = await getActiveOrg();
  const year = berlinYear(new Date());
  const ranges = await listNumberRanges(org.id, year);

  return (
    <div className="space-y-6">
      <SettingsTabs active="nummernkreise" />
      <h1 className="text-[1.75rem] font-bold leading-tight tracking-[-0.02em]">Nummernkreise</h1>
      <p className="text-sm text-ink-soft">
        Präfix, Muster und nächste Nummer je Belegtyp sowie Kunden-/Artikelnummern ({year}). Nummern können nie zurückgedreht werden (§14 Abs. 4 Nr. 4 UStG).
      </p>
      <NumberRangesEditor initialRanges={ranges} />
    </div>
  );
}
