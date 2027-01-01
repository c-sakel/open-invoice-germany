import { randomUUID } from "node:crypto";
import { AllowedLink } from "@/components/auth/AllowedLink";
import { getActiveOrg } from "@/lib/org";
import { berlinYear } from "@/lib/berlin-time";
import { DECEMBER_REOPEN_HINT, previewDepreciation } from "@/domain/accounting/asset/depreciation-run";
import { DepreciationPreview } from "@/components/accounting/asset/DepreciationPreview";
import { AssetGateNotice } from "@/components/accounting/asset/AssetGate";
import { loadAccountingGate, loadBookedDepreciation } from "@/components/accounting/asset/asset-core";
import { ACCOUNTING_DISCLAIMER } from "@/components/accounting/accounting-ui";
import { buttonClass } from "@/components/ui/Button";

export const dynamic = "force-dynamic";

type SearchParams = Record<string, string | string[] | undefined>;

export default async function DepreciationPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const org = await getActiveOrg();
  const sp = await searchParams;
  const raw = Array.isArray(sp.year) ? sp.year[0] : sp.year;
  const current = berlinYear(new Date());
  const parsed = raw !== undefined && /^\d{4}$/.test(raw) ? Number(raw) : current;
  const year = parsed >= 2000 && parsed <= 2999 ? parsed : current;
  const gate = await loadAccountingGate(org.id);

  return (
    <div className="space-y-6">
      <h1 className="text-[1.75rem] font-bold leading-tight tracking-[-0.02em]">AfA-Lauf</h1>
      <p className="max-w-3xl text-sm text-ink-soft">
        {ACCOUNTING_DISCLAIMER} Der Lauf bucht die Abschreibung eines Jahres zum 31.12., frühestens ab dem 30.12., je Anlagegut genau einmal. Die Vorschau zeigt, was gebucht wird und was aus welchem Grund ausgelassen wird.
      </p>
      {gate.state !== "ON" ? (
        <AssetGateNotice gate={gate} />
      ) : (
        <>
          <nav aria-label="Jahr" className="flex flex-wrap gap-2">
            {yearsFrom(Number(gate.bookkeepingStart.slice(0, 4)), Math.max(current, year)).map((y) => (
              <AllowedLink hide key={y} href={`/buchhaltung/anlagen/afa?year=${y}`} aria-current={y === year ? "page" : undefined} className={buttonClass(y === year ? "primary" : "secondary", "sm")}>
                {y}
              </AllowedLink>
            ))}
          </nav>
          <PreviewSection orgId={org.id} year={year} />
        </>
      )}
    </div>
  );
}

function yearsFrom(first: number, last: number): number[] {
  const out: number[] = [];
  for (let y = Math.max(2000, first); y <= last && out.length < 30; y++) out.push(y);
  return out;
}

async function PreviewSection({ orgId, year }: { orgId: string; year: number }) {
  const [preview, booked] = await Promise.all([previewDepreciation(orgId, year), loadBookedDepreciation(orgId, year)]);
  return <DepreciationPreview preview={preview} booked={booked} initialKey={randomUUID()} enabled reopenHint={DECEMBER_REOPEN_HINT} />;
}
