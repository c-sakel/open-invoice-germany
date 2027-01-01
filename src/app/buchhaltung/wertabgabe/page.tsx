import { randomUUID } from "node:crypto";
import { getActiveOrg } from "@/lib/org";
import { berlinDateKey } from "@/lib/berlin-time";
import { WithdrawalForm } from "@/components/accounting/asset/WithdrawalForm";
import { AssetGateNotice } from "@/components/accounting/asset/AssetGate";
import { loadAccountingGate, loadWithdrawalCategories } from "@/components/accounting/asset/asset-core";
import { ACCOUNTING_DISCLAIMER } from "@/components/accounting/accounting-ui";
import { Card } from "@/components/ui/Card";

export const dynamic = "force-dynamic";

export default async function WithdrawalPage() {
  const org = await getActiveOrg();
  const gate = await loadAccountingGate(org.id);
  return (
    <div className="space-y-6">
      <h1 className="text-[1.75rem] font-bold leading-tight tracking-[-0.02em]">Wertabgabe</h1>
      <p className="max-w-3xl text-sm text-ink-soft">{ACCOUNTING_DISCLAIMER} Unentgeltliche Wertabgaben (Entnahme von Waren, private Nutzung von Betriebsvermögen und Leistungen) werden hier gebucht.</p>
      {gate.state !== "ON" ? (
        <AssetGateNotice gate={gate} />
      ) : (
        <WithdrawalContent orgId={org.id} />
      )}
    </div>
  );
}

async function WithdrawalContent({ orgId }: { orgId: string }) {
  const categories = await loadWithdrawalCategories(orgId);
  if (categories.length === 0) {
    return <p className="rounded-[var(--radius-card)] bg-well px-4 py-3 text-sm">Es gibt keine Kategorie für Wertabgaben. Bitte unter Einstellungen, Buchhaltung die neuen Standardkonten übernehmen.</p>;
  }
  return (
    <Card title="Wertabgabe buchen">
      <WithdrawalForm categories={categories} today={berlinDateKey(new Date())} initialKey={randomUUID()} enabled />
    </Card>
  );
}
