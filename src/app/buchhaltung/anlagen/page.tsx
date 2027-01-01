import { AllowedLink } from "@/components/auth/AllowedLink";
import { IfAllowed } from "@/components/auth/RoleProvider";
import { randomUUID } from "node:crypto";
import { getActiveOrg } from "@/lib/org";
import { berlinDateKey } from "@/lib/berlin-time";
import { listAssetCandidates, listAssets } from "@/domain/accounting/asset/read";
import { AssetTable } from "@/components/accounting/asset/AssetTable";
import { AssetForm } from "@/components/accounting/asset/AssetForm";
import { AssetCandidates } from "@/components/accounting/asset/AssetCandidates";
import { AssetGateNotice } from "@/components/accounting/asset/AssetGate";
import { loadAccountingGate, loadAssetAccounts } from "@/components/accounting/asset/asset-core";
import { ACCOUNTING_DISCLAIMER } from "@/components/accounting/accounting-ui";
import { Card } from "@/components/ui/Card";
import { buttonClass } from "@/components/ui/Button";

export const dynamic = "force-dynamic";

type SearchParams = Record<string, string | string[] | undefined>;

export default async function AssetsPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const org = await getActiveOrg();
  const sp = await searchParams;
  const rawLine = Array.isArray(sp.kandidat) ? sp.kandidat[0] : sp.kandidat;
  const gate = await loadAccountingGate(org.id);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-[1.75rem] font-bold leading-tight tracking-[-0.02em]">Anlagen</h1>
        <AllowedLink hide href="/buchhaltung/anlagen/afa" className={buttonClass("secondary")}>
          AfA-Lauf
        </AllowedLink>
      </div>
      <p className="max-w-3xl text-sm text-ink-soft">
        {ACCOUNTING_DISCLAIMER} Das Anlagenverzeichnis führt Anschaffung, Abschreibung und Abgang. Anschaffungskosten, Datum und Methode sind unveränderlich; zur Korrektur wird das Anlagegut storniert und neu angelegt.
      </p>
      {gate.state !== "ON" ? (
        <AssetGateNotice gate={gate} />
      ) : (
        <AssetsContent orgId={org.id} bookkeepingStart={gate.bookkeepingStart} presetLineId={rawLine ?? null} />
      )}
    </div>
  );
}

async function AssetsContent({ orgId, bookkeepingStart, presetLineId }: { orgId: string; bookkeepingStart: string; presetLineId: string | null }) {
  const [items, candidates, accounts] = await Promise.all([listAssets(orgId), listAssetCandidates(orgId), loadAssetAccounts(orgId)]);
  return (
    <>
      <AssetTable items={items} />
      <IfAllowed>
        <Card title="Buchungszeilen ohne Anlagegut">
          <p className="mb-3 text-sm text-ink-soft">Zeilen auf Anlagekonten, aus denen ein Anlagegut entstehen kann.</p>
          <AssetCandidates candidates={candidates} />
        </Card>
        <Card title="Anlagegut anlegen">
          <AssetForm key={presetLineId ?? "neu"} accounts={accounts} candidates={candidates} presetLineId={presetLineId} today={berlinDateKey(new Date())} bookkeepingStart={bookkeepingStart} initialKey={randomUUID()} enabled />
        </Card>
      </IfAllowed>
    </>
  );
}
