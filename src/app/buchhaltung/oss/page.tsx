import { AllowedLink } from "@/components/auth/AllowedLink";
import { getActiveOrg } from "@/lib/org";
import { berlinDateKey } from "@/lib/berlin-time";
import { countryName } from "@/lib/countries";
import { formatCents } from "@/lib/money";
import { formatIsoDayDe } from "@/lib/iso-day";
import { formatTaxRate } from "@/lib/tax-rate";
import { buttonClass } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { DataTable } from "@/components/ui/DataTable";
import { Kpi } from "@/components/ui/Kpi";
import { OssDecideList } from "@/components/oss/OssDecide";
import { OssSubmit } from "@/components/oss/OssSubmit";
import { loadOssConfig } from "@/domain/oss/config";
import { OSS_KIND_LABEL } from "@/domain/oss/classify";
import { ossPortalBlock } from "@/domain/oss/csv";
import { ossQuarters, quarterIndex, quarterLabel, quarterRange, type OssQuarter } from "@/domain/oss/quarters";
import { getOssReport, openOssReturns, type OssReport } from "@/domain/oss/report";
import { ossReturnQuerySchema } from "@/schemas/oss";

export const dynamic = "force-dynamic";

const BASE = "/buchhaltung/oss";
const PORTAL = "https://www.elster.de/bportal/start";
const BIG = "min-h-11 w-full sm:w-auto";

const href = (q: OssQuarter): string => `${BASE}?year=${q.year}&quarter=${q.quarter}`;
const land = (code: string): string => countryName(code) ?? code;
const rate = (basisPoints: number): string => `${formatTaxRate(basisPoints / 100)} %`;

function Header({ children }: { children?: React.ReactNode }) {
  return (
    <header className="space-y-1">
      <h1 className="text-[1.75rem] font-bold leading-tight tracking-[-0.02em]">OSS-Meldung</h1>
      {children}
    </header>
  );
}

/** Ohne Angabe: die Meldung mit der ältesten offenen Frist, sonst das laufende Quartal. */
async function pickQuarter(orgId: string, sp: Record<string, string | string[] | undefined>, quarters: readonly OssQuarter[], now: Date): Promise<OssQuarter | undefined> {
  const q = ossReturnQuerySchema.safeParse(sp);
  if (q.success) return quarters.find((x) => quarterIndex(x) === quarterIndex(q.data));
  const [open] = await openOssReturns(orgId, now);
  return open ?? quarters[0];
}

export default async function OssReturnPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const org = await getActiveOrg();
  const now = new Date();
  const { since } = await loadOssConfig(org.id);

  if (since === null || since > now) {
    return (
      <div className="mx-auto max-w-3xl space-y-5">
        <Header />
        <Card>
          <div className="space-y-3 text-sm">
            {since === null ? (
              <p>Verkaufst du an Privatkunden in anderen EU-Ländern und bist beim One-Stop-Shop (OSS) angemeldet? Dann trage ein, seit wann. Danach stehen hier die Zahlen für deine Meldung, einmal je Quartal.</p>
            ) : (
              <p>Dein One-Stop-Shop beginnt am {formatIsoDayDe(berlinDateKey(since))}. Ab dann stehen hier die Zahlen für deine Meldung.</p>
            )}
            <AllowedLink hide href="/einstellungen/buchhaltung#oss" className={`${buttonClass(since === null ? "primary" : "secondary")} ${BIG}`}>
              {since === null ? "One-Stop-Shop einstellen" : "Zur Einstellung"}
            </AllowedLink>
          </div>
        </Card>
      </div>
    );
  }

  const quarters = ossQuarters(since, now);
  const current = (await pickQuarter(org.id, await searchParams, quarters, now)) ?? quarters[0]!;
  const report = (await getOssReport(org.id, current, now))!;
  const overdue = report.submission === null && report.dueOn < berlinDateKey(now);

  return (
    <div className="mx-auto max-w-3xl space-y-5">
      <Header>
        <p className="text-ink-soft">
          <span className="font-medium text-ink">{quarterLabel(current)}</span> ·{" "}
          {report.submission !== null ? (
            <span className="font-medium text-ledger">Abgegeben</span>
          ) : overdue ? (
            <span className="font-medium text-stamp">Frist war am {formatIsoDayDe(report.dueOn)}</span>
          ) : (
            `Abgabe bis ${formatIsoDayDe(report.dueOn)}`
          )}
        </p>
        <details className="text-sm">
          <summary className="min-h-8 cursor-pointer py-1 font-medium text-pen">Anderen Zeitraum wählen</summary>
          <nav aria-label="Zeitraum" className="flex flex-wrap gap-2 pb-1 pt-1">
            {quarters.map((q) => (
              <AllowedLink hide key={quarterIndex(q)} href={href(q)} aria-current={quarterIndex(q) === quarterIndex(current) ? "page" : undefined} className={buttonClass(quarterIndex(q) === quarterIndex(current) ? "primary" : "secondary", "sm")}>
                {quarterLabel(q)}
              </AllowedLink>
            ))}
          </nav>
        </details>
      </Header>

      {!report.ended && (
        <p role="status" className="rounded-[var(--radius-card)] bg-well px-4 py-3 text-sm">
          Dieses Quartal läuft noch bis {formatIsoDayDe(berlinDateKey(new Date(quarterRange(current).to.getTime() - 1)))}. Abgeben geht erst danach.
        </p>
      )}

      {report.undecided.length > 0 && (
        <Card title={report.undecided.length === 1 ? "Eine Rechnung braucht eine Antwort" : `${report.undecided.length} Rechnungen brauchen eine Antwort`}>
          <OssDecideList rows={report.undecided.map((u) => ({ id: u.id, title: `${u.number}, ${formatIsoDayDe(u.day)}, ${land(u.countryCode)}, ${rate(u.rateBasisPoints)}` }))} />
        </Card>
      )}

      <Figures report={report} />
      <Submit report={report} />
    </div>
  );
}

function Figures({ report: r }: { report: OssReport }) {
  const notices = r.notices.filter((n) => n.code !== "NOT_ENDED" && n.code !== "UNDECIDED");
  return (
    <Card title="Deine Zahlen">
      <div className="space-y-5">
        <div className="grid gap-4 sm:grid-cols-3">
          <Kpi label="Du zahlst" value={<span data-oss-payable={r.payableCents}>{formatCents(r.payableCents)}</span>} />
          <Kpi label="Umsatz ohne Steuer" value={formatCents(r.netCents)} />
          <Kpi label="Steuer der anderen Länder" value={formatCents(r.taxCents)} />
        </div>
        {notices.length > 0 && (
          <ul className="space-y-1 text-sm">
            {notices.map((n, i) => (
              <li key={`${n.code}-${i}`} className="rounded bg-well px-3 py-1.5" data-notice={n.code}>
                {n.text}
              </li>
            ))}
          </ul>
        )}
        <DataTable
          caption="Umsätze je Land und Steuersatz"
          rows={r.rows}
          rowKey={(x) => `${x.countryCode}-${x.kind}-${x.rateBasisPoints}`}
          empty={{ text: "Keine Umsätze an Privatkunden in anderen EU-Ländern." }}
          columns={[
            { key: "land", header: "Land", mobile: "title", cell: (x) => land(x.countryCode) },
            { key: "art", header: "Art", mobile: "meta", cell: (x) => OSS_KIND_LABEL[x.kind] },
            { key: "satz", header: "Steuersatz", align: "right", mobile: "meta", cell: (x) => `${rate(x.rateBasisPoints)}${x.rateType === "REDUCED" ? " (ermäßigt)" : ""}` },
            { key: "netto", header: "Netto", align: "right", mobile: "meta", cell: (x) => formatCents(x.netCents), mobileCell: (x) => `Netto ${formatCents(x.netCents)}` },
            { key: "steuer", header: "Steuer", align: "right", mobile: "amount", cell: (x) => formatCents(x.taxCents) },
            { key: "summe", header: "Summe", align: "right", mobile: "hidden", cell: (x) => formatCents(x.netCents + x.taxCents) },
          ]}
        />
        {r.corrections.length > 0 && (
          <div>
            <h3 className="mb-1 font-semibold">Berichtigungen früherer Quartale</h3>
            <p className="mb-2 text-sm text-ink-soft">Gutschriften und Stornos zu Rechnungen, die du schon gemeldet hast.</p>
            <DataTable
              caption="Berichtigungen je Zeitraum und Land"
              rows={r.corrections}
              rowKey={(c) => `${c.year}-${c.quarter}-${c.countryCode}`}
              empty={{ text: "Keine Berichtigungen." }}
              columns={[
                { key: "zeitraum", header: "Zeitraum", mobile: "title", cell: (c) => quarterLabel(c) },
                { key: "land", header: "Land", mobile: "meta", cell: (c) => land(c.countryCode) },
                { key: "bisher", header: "Steuer bisher", align: "right", mobile: "meta", cell: (c) => formatCents(c.beforeTaxCents), mobileCell: (c) => `bisher ${formatCents(c.beforeTaxCents)}` },
                { key: "neu", header: "Steuer neu", align: "right", mobile: "meta", cell: (c) => formatCents(c.afterTaxCents), mobileCell: (c) => `neu ${formatCents(c.afterTaxCents)}` },
                { key: "diff", header: "Unterschied", align: "right", mobile: "amount", cell: (c) => formatCents(c.diffTaxCents) },
              ]}
            />
          </div>
        )}
      </div>
    </Card>
  );
}

function Submit({ report: r }: { report: OssReport }) {
  const csv = `${BASE}/csv?year=${r.year}&quarter=${r.quarter}`;
  const portalBlock = ossPortalBlock(r);
  const block = !r.ended ? "Abgeben geht erst nach dem Ende des Quartals." : r.undecided.length > 0 ? "Beantworte zuerst die offenen Rechnungen." : null;
  return (
    <Card title="Abgeben">
      <div className="space-y-4 text-sm">
        <p className="rounded-md bg-well px-3 py-2">
          <strong>Dieses Programm sendet nichts.</strong> Lade die Datei im Portal des Bundeszentralamts für Steuern hoch (One-Stop-Shop, EU-Regelung) oder tippe die Zahlen dort ein. Überweise die Steuer danach mit dem Verwendungszweck,
          den das Portal dir nennt.
        </p>
        {r.submission !== null && (
          <p className={r.submission.changed ? "text-stamp" : "text-ledger"} data-oss-submitted>
            {r.submission.changed
              ? `Als abgegeben markiert am ${formatIsoDayDe(berlinDateKey(new Date(r.submission.at)))}. Seitdem haben sich die Zahlen geändert. Prüfe, ob du die Meldung im Portal berichtigen musst.`
              : `Als abgegeben markiert am ${formatIsoDayDe(berlinDateKey(new Date(r.submission.at)))}.`}
          </p>
        )}
        <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
          {portalBlock === null && (
            <a href={`${csv}&datei=portal`} className={`${buttonClass("primary")} ${BIG}`}>
              Datei für das Portal laden
            </a>
          )}
          <a href={PORTAL} target="_blank" rel="noopener noreferrer" className={`${buttonClass("secondary")} ${BIG}`}>
            Portal öffnen
          </a>
          <a href={csv} className={`${buttonClass("secondary")} ${BIG}`}>
            Übersicht als CSV
          </a>
        </div>
        {portalBlock !== null && r.ended && <p className="text-ink-muted">{portalBlock}</p>}
        <OssSubmit key={`${r.year}-${r.quarter}`} year={r.year} quarter={r.quarter} valuesSha256={r.valuesSha256} submitted={r.submission !== null} blockText={block} />
        <p className="text-xs text-ink-muted">Hinweis zur Orientierung, keine steuerliche Beratung.</p>
      </div>
    </Card>
  );
}
