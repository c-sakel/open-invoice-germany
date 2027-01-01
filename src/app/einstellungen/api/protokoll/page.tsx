import Link from "next/link";
import { ApiHead } from "@/components/api-keys/ApiHead";
import { CallsChart } from "@/components/api-keys/CallsChart";
import { LogSettings } from "@/components/api-keys/LogSettings";
import { StatusChip } from "@/components/api-keys/StatusChip";
import { inputCls } from "@/components/forms/fields";
import { buttonClass } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { chipClass } from "@/components/ui/chip";
import { CsvLink } from "@/components/ui/CsvLink";
import { DataTable, nameCellCls } from "@/components/ui/DataTable";
import { Kpi } from "@/components/ui/Kpi";
import { dateTime } from "@/components/users/user-ui";
import { apiCallerNames } from "@/domain/api-log/callers";
import { listApiRequestLogs } from "@/domain/api-log/list";
import { loadApiSettings } from "@/domain/api-log/settings";
import { apiLogStats } from "@/domain/api-log/stats";
import { LOG_METHODS, LOG_PAGE_SIZE, LOG_STATUSES, SLOW_MS, logQueryString, parseLogQuery, toLogFilter } from "@/lib/api-log-query";
import { getActiveOrg } from "@/lib/org";
import { toolTitle } from "@/mcp/http/tools";

export const dynamic = "force-dynamic";

const PATH = "/einstellungen/api/protokoll";
const nf = new Intl.NumberFormat("de-DE");
const shortPath = (p: string) => p.replace(/^\/api\/v1/, "");

export default async function ApiLogPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const query = parseLogQuery(await searchParams);
  const org = await getActiveOrg();
  const settings = await loadApiSettings(org.id);
  const days = Math.min(30, Math.max(7, settings.retentionDays));
  const [{ rows, total }, stats, names] = await Promise.all([listApiRequestLogs(org.id, toLogFilter(query)), apiLogStats(org.id, days), apiCallerNames(org.id)]);
  const filtered = logQueryString(query) !== "";
  const nameOf = (r: { apiKeyId: string | null; connectionId: string | null }) => names.get(r.connectionId ?? r.apiKeyId ?? "") ?? "Gelöscht";
  const pages = Math.ceil(total / LOG_PAGE_SIZE);
  const callers = [...names].sort((a, b) => a[1].localeCompare(b[1], "de"));
  const toggle = (label: string, active: boolean, change: Parameters<typeof logQueryString>[1]) => (
    <Link href={`${PATH}${logQueryString(query, change)}#liste`} aria-pressed={active} role="button" className={chipClass(active)}>
      {label}
    </Link>
  );

  return (
    <div className="space-y-5">
      <ApiHead active="protokoll" />

      {!settings.logRequests && <LogSettings initial={settings} />}
      {stats.total > 0 && (
        <Card title={`Letzte ${days} Tage`}>
          <div className="mb-4 grid grid-cols-3 gap-3">
            <Kpi label="Aufrufe" value={nf.format(stats.total)} />
            <Kpi label="Fehler" value={nf.format(stats.errors)} tone={stats.errors > 0 ? "stamp" : "default"} />
            <Kpi label="Übliche Dauer" value={`${nf.format(stats.medianMs ?? 0)} ms`} />
          </div>
          <CallsChart days={stats.days} />
          <div className="mt-5 grid gap-x-8 gap-y-5 md:grid-cols-2">
            <div>
              <h3 className="text-sm font-semibold text-ink">Wer ruft ab?</h3>
              <ul className="mt-1 divide-y divide-rule text-sm">
                {stats.keys.slice(0, 5).map((k) => (
                  <li key={k.connectionId ?? k.apiKeyId ?? "-"} className="flex items-baseline justify-between gap-3 py-2">
                    <span className={nameCellCls}>{nameOf(k)}</span>
                    <span className="shrink-0 tabular-nums text-ink-soft">
                      {nf.format(k.total)}
                      {k.errors > 0 && <span className="text-stamp">{`, ${nf.format(k.errors)} Fehler`}</span>}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
            <div>
              <h3 className="text-sm font-semibold text-ink">Am langsamsten</h3>
              <ul className="mt-1 divide-y divide-rule text-sm">
                {stats.slowest.map((s) => (
                  <li key={`${s.method} ${s.path}`} className="flex items-baseline justify-between gap-3 py-2">
                    <span className="min-w-0 font-mono text-[0.8125rem] [overflow-wrap:anywhere]">{`${s.method} ${shortPath(s.path)}`}</span>
                    <span className="shrink-0 tabular-nums text-ink-soft">{nf.format(s.medianMs)} ms</span>
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </Card>
      )}

      <div id="liste" className="scroll-mt-20">
        <Card title="Anfragen" action={total > 0 ? <CsvLink href={`/api/settings/api-log/csv${logQueryString(query)}`} what="Protokoll" /> : undefined}>
          {(filtered || stats.total > 0 || rows.length > 0) && (
            <form method="get" action={PATH} className="mb-4 space-y-3">
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <label className="flex flex-col gap-1 text-sm sm:col-span-2">
                  <span className="font-medium text-ink-soft">Suche</span>
                  <input name="q" defaultValue={query.q} placeholder="Adresse oder Kennung, z. B. Invoice" className={inputCls} />
                </label>
                <label className="flex flex-col gap-1 text-sm">
                  <span className="font-medium text-ink-soft">Von</span>
                  <input type="date" name="from" defaultValue={query.from} className={inputCls} />
                </label>
                <label className="flex flex-col gap-1 text-sm">
                  <span className="font-medium text-ink-soft">Bis</span>
                  <input type="date" name="to" defaultValue={query.to} className={inputCls} />
                </label>
                <label className="flex flex-col gap-1 text-sm">
                  <span className="font-medium text-ink-soft">Wer</span>
                  <select name="key" defaultValue={query.key} className={inputCls}>
                    <option value="">Alle</option>
                    <option value="mcp">Alle KI-Assistenten</option>
                    {callers.map(([id, name]) => (
                      <option key={id} value={id}>
                        {name}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="flex flex-col gap-1 text-sm">
                  <span className="font-medium text-ink-soft">Ergebnis</span>
                  <select name="status" defaultValue={query.status} className={inputCls}>
                    <option value="">Alle</option>
                    {Object.entries(LOG_STATUSES).map(([k, label]) => (
                      <option key={k} value={k}>
                        {label} ({k})
                      </option>
                    ))}
                  </select>
                </label>
                <label className="flex flex-col gap-1 text-sm">
                  <span className="font-medium text-ink-soft">Methode</span>
                  <select name="method" defaultValue={query.method} className={inputCls}>
                    <option value="">Alle</option>
                    {LOG_METHODS.map((m) => (
                      <option key={m}>{m}</option>
                    ))}
                  </select>
                </label>
                <div className="flex items-end gap-2">
                  {query.errors && <input type="hidden" name="errors" value="1" />}
                  {query.slow && <input type="hidden" name="slow" value="1" />}
                  <button className={buttonClass("secondary")}>Filtern</button>
                  {filtered && (
                    <Link href={PATH} className={buttonClass("quiet")}>
                      Zurücksetzen
                    </Link>
                  )}
                </div>
              </div>
              <div className="flex flex-wrap gap-2">
                {toggle("Nur Fehler", query.errors, { errors: !query.errors })}
                {toggle(`Langsam (über ${SLOW_MS / 1000} Sekunde)`, query.slow, { slow: !query.slow })}
              </div>
            </form>
          )}
          <DataTable
            caption="Anfragen an die Schnittstelle"
            rows={rows}
            rowKey={(r) => r.id}
            rowHref={(r) => `${PATH}/${r.id}`}
            empty={{ text: filtered ? "Keine Anfrage passt zu diesem Filter." : settings.logRequests ? "Noch keine Anfragen." : "Das Protokoll ist aus. Schalte es oben ein, dann siehst du hier jede Anfrage." }}
            columns={[
              { key: "what", header: "Anfrage", mobile: "title", cell: (r) => <span className={`[overflow-wrap:anywhere] ${r.tool ? "" : "font-mono text-[0.8125rem]"}`}>{r.tool ? `KI: ${toolTitle(r.tool)}` : `${r.method} ${shortPath(r.path)}`}</span> },
              { key: "status", header: "Ergebnis", mobile: "amount", align: "left", cell: (r) => <StatusChip status={r.status} /> },
              { key: "ms", header: "Dauer", align: "right", mobile: "meta", cell: (r) => <span className={r.durationMs >= SLOW_MS ? "font-semibold text-seal" : ""}>{nf.format(r.durationMs)} ms</span> },
              { key: "who", header: "Von", mobile: "meta", cell: (r) => <span className={nameCellCls}>{nameOf(r)}</span> },
              { key: "at", header: "Zeit", mobile: "meta", cell: (r) => <span className="whitespace-nowrap text-ink-soft">{dateTime(r.createdAt.toISOString())}</span> },
            ]}
          />
          {pages > 1 && (
            <nav aria-label="Seiten" className="mt-4 flex items-center justify-between gap-3 text-sm">
              {query.page > 1 ? (
                <Link href={`${PATH}${logQueryString(query, { page: query.page - 1 })}#liste`} className={buttonClass("secondary", "sm")}>
                  Neuere
                </Link>
              ) : (
                <span />
              )}
              <span className="text-ink-muted">{`Seite ${query.page} von ${pages}, ${nf.format(total)} Anfragen`}</span>
              {query.page < pages ? (
                <Link href={`${PATH}${logQueryString(query, { page: query.page + 1 })}#liste`} className={buttonClass("secondary", "sm")}>
                  Ältere
                </Link>
              ) : (
                <span />
              )}
            </nav>
          )}
        </Card>
      </div>

      {settings.logRequests && <LogSettings initial={settings} />}
    </div>
  );
}
