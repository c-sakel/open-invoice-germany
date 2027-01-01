import { Suspense } from "react";
import { canAccess } from "@/lib/auth/access-routes";
import { getAccessViewer } from "@/lib/auth/viewer-access";
import { getActiveOrg } from "@/lib/org";
import { REPORT_CATALOG } from "@/components/accounting/report/catalog";
import { berlinDateKey } from "@/lib/berlin-time";
import { dayLabel } from "@/components/accounting/accounting-ui";
import { catalogPreviews, type Preview } from "@/components/accounting/report/catalog-previews";
import { GateNotice } from "@/components/accounting/report/GateNotice";
import { ReportCatalog } from "@/components/accounting/report/ReportCatalog";
import { loadReportContext } from "@/components/accounting/report/report-page";
import { REPORT_KIND_LABEL, periodLabel } from "@/components/accounting/report/report-ui";
import { PageHeader } from "@/components/PageHeader";
import { Card } from "@/components/ui/Card";
import { listSnapshots } from "@/domain/accounting/report/snapshot";

export const dynamic = "force-dynamic";

const SNAPSHOTS = 6;

async function PreviewText({ promise }: { promise: Promise<Preview | null> }) {
  const p = await promise;
  return p === null ? null : (
    <>
      {p.label}: <span className="tabular font-semibold text-ink [overflow-wrap:anywhere]">{p.value}</span>
    </>
  );
}

/** Startseite der Auswertungen: alle an einem Ort, in drei Gruppen, mit einer Zahl je Karte und einer Suche. */
export default async function ReportsOverviewPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const org = await getActiveOrg();
  const ctx = await loadReportContext(org.id, await searchParams);
  // Zahlen aus Bereichen, die das Konto nicht ansehen darf, gehen nicht an den Browser.
  const viewer = await getAccessViewer();
  const allowed = new Set(REPORT_CATALOG.flatMap((g) => g.cards).filter((c) => viewer !== null && canAccess(viewer, c.href)).map((c) => c.key));
  const previews = Object.fromEntries(
    Object.entries(catalogPreviews(org.id, ctx)).filter(([key]) => allowed.has(key)).map(([key, promise]) => [
      key,
      <Suspense key={key} fallback={<span className="text-ink-muted">Wird gerechnet …</span>}>
        <PreviewText promise={promise} />
      </Suspense>,
    ]),
  );
  const snapshots = ctx.enabled ? (await listSnapshots(org.id, {})).slice(-SNAPSHOTS).reverse() : [];

  return (
    <div className="space-y-6">
      <PageHeader title="Auswertungen" subtitle="Wähle aus, was du wissen willst." />
      {ctx.enabled ? null : <GateNotice setUp={ctx.setUp} what="Ein Teil der Auswertungen" />}
      <ReportCatalog previews={previews} accounting={ctx.enabled} />
      {snapshots.length === 0 ? null : (
        <Card title="Als übermittelt markierte Meldungen">
          <ul className="space-y-1 text-sm">
            {snapshots.map((s) => (
              <li key={s.id} data-snapshot={s.id}>
                {`${REPORT_KIND_LABEL[s.kind]}${s.kind === "USTVA" || s.kind === "ZM" ? ` ${periodLabel(s.periodKey)}` : ""} ${s.year}, markiert am ${dayLabel(berlinDateKey(new Date(s.createdAt)))}${s.corrected ? ", Berichtigung" : ""}${s.partial ? ", unvollständig" : ""}`}
              </li>
            ))}
          </ul>
        </Card>
      )}
    </div>
  );
}
