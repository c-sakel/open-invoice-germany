import { randomUUID } from "node:crypto";
import { AllowedLink } from "@/components/auth/AllowedLink";
import { notFound } from "next/navigation";
import { getActiveOrg } from "@/lib/org";
import { formatCents } from "@/lib/money";
import { berlinDateKey } from "@/lib/berlin-time";
import { NotFoundError } from "@/domain/errors";
import { getAsset } from "@/domain/accounting/asset/read";
import { AssetDisposeDialog, AssetCancelButton } from "@/components/accounting/asset/AssetDisposeDialog";
import { AssetGateNotice } from "@/components/accounting/asset/AssetGate";
import { loadAccountingGate } from "@/components/accounting/asset/asset-core";
import { DISPOSAL_KIND_LABEL, EVENT_KIND_LABEL, GROUP_LABEL, METHOD_LABEL, SOURCE_LABEL, STATUS_LABEL } from "@/components/accounting/asset/asset-ui";
import { ACCOUNTING_DISCLAIMER, dayLabel } from "@/components/accounting/accounting-ui";
import { Card } from "@/components/ui/Card";

export const dynamic = "force-dynamic";

export default async function AssetDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const org = await getActiveOrg();
  const gate = await loadAccountingGate(org.id);
  if (gate.state !== "ON") {
    return (
      <div className="space-y-6">
        <h1 className="text-[1.75rem] font-bold leading-tight tracking-[-0.02em]">Anlagegut</h1>
        <AssetGateNotice gate={gate} />
      </div>
    );
  }
  let asset;
  try {
    asset = await getAsset(org.id, id);
  } catch (e) {
    if (e instanceof NotFoundError) notFound();
    throw e;
  }
  const today = berlinDateKey(new Date());

  return (
    <div className="space-y-6">
      <p className="text-sm">
        <AllowedLink href="/buchhaltung/anlagen" className="font-medium text-pen hover:underline">
          Zurück zu den Anlagen
        </AllowedLink>
      </p>
      <h1 className="text-[1.75rem] font-bold leading-tight tracking-[-0.02em]">{`${asset.number} ${asset.name}`}</h1>
      <p className="max-w-3xl text-sm text-ink-soft">{ACCOUNTING_DISCLAIMER}</p>
      <Card title="Stammdaten">
        <dl className="grid gap-x-4 gap-y-1 text-sm sm:grid-cols-[14rem_1fr]">
          <dt className="text-ink-muted">Status</dt>
          <dd>{STATUS_LABEL[asset.status]}</dd>
          <dt className="text-ink-muted">Gruppe</dt>
          <dd>{GROUP_LABEL[asset.group]}</dd>
          <dt className="text-ink-muted">Methode</dt>
          <dd>{`${METHOD_LABEL[asset.method]}${asset.usefulLifeMonths !== null ? `, ${asset.usefulLifeMonths} Monate` : ""}`}</dd>
          <dt className="text-ink-muted">Quelle</dt>
          <dd>{SOURCE_LABEL[asset.source]}</dd>
          <dt className="text-ink-muted">Anschaffung</dt>
          <dd>{dayLabel(asset.acquisitionDate)}</dd>
          <dt className="text-ink-muted">Anschaffungskosten</dt>
          <dd className="tabular-nums">{formatCents(asset.costCents)}</dd>
          <dt className="text-ink-muted">Buchwert</dt>
          <dd className="tabular-nums">{formatCents(asset.bookValueCents)}</dd>
          <dt className="text-ink-muted">Anlagekonto</dt>
          <dd>{`${asset.accountNumber} ${asset.accountName}`}</dd>
          {asset.source === "OPENING" && (
            <>
              <dt className="text-ink-muted">Altbestand</dt>
              <dd>
                {`Restbuchwert ${formatCents(asset.openingBookValueCents ?? 0)}, ${asset.openingRemainingMonths ?? 0} Restmonate ab ${asset.openingDate ? dayLabel(asset.openingDate) : "–"}`}
              </dd>
            </>
          )}
          {asset.disposal && (
            <>
              <dt className="text-ink-muted">Abgang</dt>
              <dd>{`${dayLabel(asset.disposal.date)}${asset.disposal.kind ? `, ${DISPOSAL_KIND_LABEL[asset.disposal.kind]}` : ""}, Restbuchwert ${formatCents(asset.disposal.bookValueCents)}`}</dd>
            </>
          )}
        </dl>
      </Card>
      <Card title="Abschreibungsplan">
        {asset.plan.length === 0 ? (
          <p className="text-sm text-ink-muted">Kein Plan: die Eröffnungsbuchung des Altbestands fehlt oder das Anlagegut ist storniert.</p>
        ) : (
          <div className="overflow-x-auto" tabIndex={0}>
            <table className="w-full max-w-xl text-left text-sm">
              <caption className="sr-only">Abschreibungsplan</caption>
              <thead className="border-b border-rule text-xs text-ink-muted">
                <tr>
                  <th className="py-1 font-medium">Jahr</th>
                  <th className="py-1 text-right font-medium">Plan</th>
                  <th className="py-1 text-right font-medium">Gebucht</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-rule">
                {asset.plan.map((p) => (
                  <tr key={p.year}>
                    <td className="py-1 tabular-nums">{p.year}</td>
                    <td className="py-1 text-right tabular-nums">{formatCents(p.plannedCents)}</td>
                    <td className="py-1 text-right tabular-nums">{formatCents(p.bookedCents)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      <Card title="Ereignisse">
        {asset.events.length === 0 ? (
          <p className="text-sm text-ink-muted">Noch keine Ereignisse.</p>
        ) : (
          <div className="overflow-x-auto" tabIndex={0}>
            <table className="w-full text-left text-sm">
              <caption className="sr-only">Ereignisse</caption>
              <thead className="border-b border-rule text-xs text-ink-muted">
                <tr>
                  <th className="py-1 font-medium">Tag</th>
                  <th className="py-1 font-medium">Ereignis</th>
                  <th className="py-1 text-right font-medium">Betrag</th>
                  <th className="py-1 font-medium">Hinweis</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-rule">
                {asset.events.map((e) => (
                  <tr key={e.id} className={e.reversed ? "text-ink-muted line-through" : undefined}>
                    <td className="py-1">{dayLabel(e.date)}</td>
                    <td className="py-1">{`${EVENT_KIND_LABEL[e.kind]}${e.year !== null ? ` ${e.year}` : ""}`}</td>
                    <td className="py-1 text-right tabular-nums">{formatCents(e.amountCents)}</td>
                    <td className="py-1">{e.reversed ? "gegengebucht" : (e.reason ?? "")}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      {asset.status === "ACTIVE" && (
        <div className="grid gap-4 lg:grid-cols-2">
          <AssetDisposeDialog assetId={asset.id} today={today} initialKey={randomUUID()} enabled />
          {!asset.events.some((e) => e.kind === "DEPRECIATION" && !e.reversed) && <AssetCancelButton assetId={asset.id} initialKey={randomUUID()} enabled />}
        </div>
      )}
    </div>
  );
}
