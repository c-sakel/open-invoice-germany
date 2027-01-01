import Link from "next/link";
import type { ReactNode } from "react";
import { PageHeader } from "@/components/PageHeader";
import { SettingsTabs } from "@/components/SettingsTabs";
import { inputCls } from "@/components/forms/fields";
import { AuditTabs } from "@/components/settings/AuditTabs";
import { ChangeLogList } from "@/components/settings/ChangeLogList";
import { buttonClass } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { CsvLink } from "@/components/ui/CsvLink";
import { EmptyState } from "@/components/ui/EmptyState";
import { CHANGE_LOG_CSV_MAX, changeLogActors, listChangeLog } from "@/domain/changelog-view/list";
import { CHANGE_AREAS, CHANGE_KINDS } from "@/domain/changelog-view/labels";
import { CHANGE_LOG_PAGE_SIZE, changeLogQueryString, parseChangeLogQuery, toChangeLogFilter } from "@/lib/changelog-query";
import { pageRights } from "@/lib/auth/viewer-access";
import { getActiveOrg } from "@/lib/org";

export const dynamic = "force-dynamic";

const PATH = "/einstellungen/pruefung/protokoll";
const nf = new Intl.NumberFormat("de-DE");

/** `wide`: auf schmalen Fenstern die ganze Zeile. */
function Field({ label, wide = false, children }: { label: string; wide?: boolean; children: ReactNode }) {
  return (
    <label className={`flex min-w-0 flex-col gap-1 text-sm ${wide ? "max-lg:col-span-2" : ""}`}>
      <span className="font-medium text-ink-soft">{label}</span>
      {children}
    </label>
  );
}

const options = (o: Readonly<Record<string, string>>) =>
  Object.entries(o).map(([k, label]) => (
    <option key={k} value={k}>
      {label}
    </option>
  ));

/** Einstellungen → Prüfung → Änderungsprotokoll: wer hat wann was geändert, mit altem und neuem Wert. Nur lesend. */
export default async function ChangeLogPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const query = parseChangeLogQuery(await searchParams);
  const org = await getActiveOrg();
  const [{ rows, total }, people] = await Promise.all([listChangeLog(org.id, toChangeLogFilter(query), await pageRights()), changeLogActors(org.id)]);
  const filtered = changeLogQueryString(query) !== "";
  const pages = Math.ceil(total / CHANGE_LOG_PAGE_SIZE);
  const link = (seite: number, label: string) => (
    <Link href={`${PATH}${changeLogQueryString(query, { seite })}#liste`} className={buttonClass("secondary", "sm")}>
      {label}
    </Link>
  );

  return (
    <div className="space-y-5">
      <SettingsTabs active="pruefung" />
      <PageHeader title="Änderungsprotokoll" subtitle="Hier steht, wer wann was geändert hat. Kein Eintrag lässt sich ändern oder löschen." />
      <AuditTabs active="protokoll" />

      <Card title="Suchen">
        <form method="get" action={PATH} className="grid grid-cols-2 gap-3 lg:grid-cols-3">
          <Field label="Belegnummer oder Name" wide>
            <input name="q" defaultValue={query.q} minLength={2} maxLength={100} placeholder="z. B. RE-2027-0012" className={inputCls} />
          </Field>
          <Field label="Von">
            <input type="date" name="von" defaultValue={query.von} className={inputCls} />
          </Field>
          <Field label="Bis">
            <input type="date" name="bis" defaultValue={query.bis} className={inputCls} />
          </Field>
          <Field label="Wer" wide>
            <select name="wer" defaultValue={query.wer} className={inputCls}>
              <option value="">Alle</option>
              {people.map((p) => (
                <option key={p.actor} value={p.actor}>
                  {p.who}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Bereich">
            <select name="bereich" defaultValue={query.bereich} className={inputCls}>
              <option value="">Alle</option>
              {options(CHANGE_AREAS)}
            </select>
          </Field>
          <Field label="Was ist passiert?">
            <select name="aktion" defaultValue={query.aktion} className={inputCls}>
              <option value="">Alles</option>
              {options(CHANGE_KINDS)}
            </select>
          </Field>
          <div className="flex flex-wrap items-center gap-2 col-span-2 lg:col-span-3">
            <button className={buttonClass("primary")}>Suchen</button>
            {filtered && (
              <Link href={PATH} className={buttonClass("quiet")}>
                Zurücksetzen
              </Link>
            )}
          </div>
        </form>
      </Card>

      <div id="liste" className="scroll-mt-20">
        <Card title={total === 1 ? "1 Eintrag" : `${nf.format(total)} Einträge`} action={total > 0 && total <= CHANGE_LOG_CSV_MAX ? <CsvLink href={`/api/settings/audit/log${changeLogQueryString(query)}`} what="Änderungsprotokoll" /> : undefined}>
          {total > CHANGE_LOG_CSV_MAX && (
            <p className="mb-4 text-sm text-ink-soft">{`Zum Herunterladen sind es zu viele Einträge. Wähle einen Zeitraum mit höchstens ${nf.format(CHANGE_LOG_CSV_MAX)} Einträgen.`}</p>
          )}
          {rows.length === 0 ? <EmptyState plain text={filtered ? "Dazu gibt es keinen Eintrag. Prüfe die Schreibweise oder wähle einen größeren Zeitraum." : "Noch keine Einträge. Sobald jemand etwas ändert, steht es hier."} /> : <ChangeLogList rows={rows} />}
          {pages > 1 && (
            <nav aria-label="Seiten" className="mt-4 flex flex-wrap items-center justify-between gap-3 text-sm">
              {query.seite > 1 ? link(query.seite - 1, "Neuere") : <span />}
              <span className="text-ink-muted">{`Seite ${nf.format(query.seite)} von ${nf.format(pages)}`}</span>
              {query.seite < pages ? link(query.seite + 1, "Ältere") : <span />}
            </nav>
          )}
        </Card>
      </div>
    </div>
  );
}
