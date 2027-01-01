import { AllowedLink } from "@/components/auth/AllowedLink";
import { IfAllowed } from "@/components/auth/RoleProvider";
import { getActiveOrg } from "@/lib/org";
import { berlinDateKey, berlinMonthKey } from "@/lib/berlin-time";
import { ACCOUNTING_DISCLAIMER, dayLabel, monthName } from "@/components/accounting/accounting-ui";
import { AssetGateNotice } from "@/components/accounting/asset/AssetGate";
import { loadAccountingGate } from "@/components/accounting/asset/asset-core";
import { loadBatchHistory, loadBatchPage, type BatchMonthDto, type BatchPageDto } from "@/components/accounting/datev/batch-core";
import { BatchPanel } from "@/components/accounting/datev/BatchPanel";
import { CreditorForm } from "@/components/accounting/datev/CreditorForm";
import { DatevHistory } from "@/components/datev/DatevHistory";
import { buttonClass } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";

export const dynamic = "force-dynamic";

const STATE_LABEL: Record<BatchMonthDto["state"], string> = {
  RUNNING: "läuft noch",
  NOT_CLOSED: "nicht geschlossen",
  READY: "bereit zur Übergabe",
  HANDED_OVER: "an Kanzlei übergeben",
  SUPPLEMENT: "übergeben, Nachtrag offen",
  PARTIAL: "Geschäftsjahr unvollständig, keine Übergabe",
  EMPTY: "geschlossen, nichts zu übergeben",
};

type SearchParams = Record<string, string | string[] | undefined>;

export default async function DatevBatchPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const org = await getActiveOrg();
  const raw = (await searchParams).year;
  const now = new Date();
  const [gate, history] = await Promise.all([loadAccountingGate(org.id), loadBatchHistory(org.id)]);
  const [y, m] = berlinMonthKey(now).split("-").map(Number);
  const previous = m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`;
  const year = typeof raw === "string" && /^20\d{2}$/.test(raw) ? Number(raw) : Number(previous.slice(0, 4));
  const page = gate.state === "ON" ? await loadBatchPage(org.id, year, now) : null;

  return (
    <div className="space-y-6">
      <h1 className="text-[1.75rem] font-bold leading-tight tracking-[-0.02em]">DATEV-Stapel</h1>
      <p className="max-w-3xl text-sm text-ink-soft">
        {ACCOUNTING_DISCLAIMER} Der Stapel enthält alle Buchungen des Journals eines Monats als Datei. Es gibt keine Verbindung zu DATEV. Beraternummer, Mandantennummer, Debitoren und Festschreibekennzeichen stehen unter{" "}
        <AllowedLink href="/einstellungen/datev" className="font-medium text-pen hover:underline">
          Einstellungen, DATEV
        </AllowedLink>
        .
      </p>
      {gate.state !== "ON" ? <AssetGateNotice gate={gate} /> : page && <Content page={page} year={year} thisYear={y} startYear={Number(gate.bookkeepingStart.slice(0, 4))} defaultMonth={previous} />}
      {(gate.state === "ON" || history.length > 0) && (
        <Card title="Protokoll">
          <DatevHistory rows={history} receipts />
        </Card>
      )}
    </div>
  );
}

function Content({ page, year, thisYear, startYear, defaultMonth }: { page: BatchPageDto; year: number; thisYear: number; startYear: number; defaultMonth: string }) {
  const years: number[] = [];
  for (let y = Math.min(startYear, year); y <= Math.max(thisYear, year); y++) years.push(y);
  return (
    <>
      <IfAllowed>
        <Card title="Übergabe">
          <BatchPanel defaultMonth={defaultMonth} />
        </Card>
      </IfAllowed>
      <Card title="Übergabestand">
        <div className="space-y-3">
          <nav aria-label="Jahr" className="flex flex-wrap gap-2">
            {years.map((y) => (
              <AllowedLink hide key={y} href={`/buchhaltung/datev?year=${y}`} aria-current={y === year ? "page" : undefined} className={buttonClass(y === year ? "primary" : "secondary", "sm")}>
                {y}
              </AllowedLink>
            ))}
          </nav>
          <div className="overflow-x-auto" tabIndex={0}>
            <table className="w-full min-w-[32rem] text-left text-sm">
              <caption className="sr-only">{`Übergabestand ${year}`}</caption>
              <thead className="border-b border-rule text-xs text-ink-muted">
                <tr>
                  <th className="py-2 pr-4 font-medium">Monat</th>
                  <th className="py-2 pr-4 font-medium">Stand</th>
                  <th className="py-2 pr-4 font-medium">Übergeben am</th>
                  <th className="py-2 text-right font-medium">Noch nicht im Stapel</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-rule">
                {page.months.map((r) => (
                  <tr key={r.month}>
                    <td className="py-2 pr-4 font-medium">{monthName(r.month)}</td>
                    <td className="py-2 pr-4">
                      <span className={r.state === "SUPPLEMENT" ? "font-medium text-stamp" : undefined}>{STATE_LABEL[r.state]}</span>
                      {r.state === "HANDED_OVER" && r.exportId === null && <span className="text-ink-muted"> (von Hand)</span>}
                    </td>
                    <td className="py-2 pr-4">{r.handedOverAt ? dayLabel(berlinDateKey(new Date(r.handedOverAt))) : ""}</td>
                    <td className="py-2 text-right tabular-nums">{r.openEntries}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </Card>
      <IfAllowed>
        <Card title="Kreditoren">
          <CreditorForm key={`${page.settings.creditorMode}|${page.settings.collectiveCreditorAccount ?? ""}`} mode={page.settings.creditorMode} collective={page.settings.collectiveCreditorAccount} suppliers={page.suppliers} supplierTotal={page.supplierTotal} />
        </Card>
      </IfAllowed>
    </>
  );
}
