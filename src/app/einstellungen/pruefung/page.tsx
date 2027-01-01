import { redirect } from "next/navigation";
import { AllowedLink } from "@/components/auth/AllowedLink";
import { ControlGroups, ControlHeadline } from "@/components/audit/ControlList";
import { RestoreTestForm } from "@/components/audit/RestoreTestForm";
import { AuditChainPanel } from "@/components/settings/AuditChainPanel";
import { AuditTabs } from "@/components/settings/AuditTabs";
import { SettingsTabs } from "@/components/SettingsTabs";
import { Card } from "@/components/ui/Card";
import { DataTable } from "@/components/ui/DataTable";
import { runControls } from "@/domain/audit/controls/run";
import { latestRestoreTest } from "@/domain/audit/restore-test";
import { listChainVerifications } from "@/domain/audit/verify-chain";
import { externalArchiveStatus } from "@/domain/external-archive/status";
import { diskAdvice, diskLabel, formatBytes, isDiskLow, ownUsageText } from "@/domain/system/disk";
import { loadDisks, readBackupStatus } from "@/domain/system/storage-status";
import { dbInternal } from "@/lib/db";
import { berlinDateKey } from "@/lib/berlin-time";
import { getActiveOrg } from "@/lib/org";

export const dynamic = "force-dynamic";

const BASE = "/einstellungen/pruefung";
const dateTime = new Intl.DateTimeFormat("de-DE", { dateStyle: "medium", timeStyle: "short", timeZone: "Europe/Berlin" });
const day = new Intl.DateTimeFormat("de-DE", { dateStyle: "medium", timeZone: "Europe/Berlin" });

const TRIGGER: Readonly<Record<string, string>> = { UI: "von Hand", API: "Schnittstelle", MCP: "KI-Assistent", SCHEDULER: "von selbst", CLI: "Betrieb", EXPORT: "beim Export" };

const MORE = [
  { href: `${BASE}/berichte`, title: "Kontrollberichte", text: "Was jeden Monat geprüft wurde, als Nachweis" },
  { href: `${BASE}/aufbewahrung`, title: "Aufbewahrung", text: "Wie lange du was behalten musst" },
  { href: `${BASE}/archiv`, title: "Zweites Archiv", text: "Belege zusätzlich in einem S3-Speicher, vor dem Löschen geschützt" },
  { href: `${BASE}/nummern`, title: "Nummern", text: "Lücken ansehen und erklären" },
  { href: `${BASE}/export`, title: "Daten für die Prüfung", text: "Alles, was das Finanzamt verlangen kann" },
] as const;

export default async function PruefungSettingsPage({ searchParams }: { searchParams?: Promise<{ jahr?: string | string[] }> } = {}) {
  // Alter Link der Checkliste zum Jahreswechsel: der Export hat eine eigene Seite.
  const jahr = (await searchParams)?.jahr;
  if (typeof jahr === "string" && /^2\d{3}$/.test(jahr)) redirect(`${BASE}/export?jahr=${jahr}`);

  const org = await getActiveOrg();
  const now = new Date();
  const issued = { orgId: org.id, status: { not: "DRAFT" }, number: { not: null } };
  const [overview, verifications, total, archived, backup, disks, restore, external] = await Promise.all([
    runControls(org.id, { now }),
    listChainVerifications(org.id, 20),
    dbInternal.invoice.count({ where: issued }),
    dbInternal.invoice.count({ where: { ...issued, archivedDocuments: { some: {} } } }),
    readBackupStatus(),
    loadDisks("always"),
    latestRestoreTest(org.id),
    externalArchiveStatus(org.id),
  ]);

  return (
    <div className="space-y-6">
      <SettingsTabs active="pruefung" />
      <h1 className="text-[1.75rem] font-bold leading-tight tracking-[-0.02em]">Prüfung</h1>
      <AuditTabs active="uebersicht" />

      <ControlHeadline overview={overview} />

      <nav aria-label="Mehr zur Prüfung" className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
        {MORE.map((m) => (
          <AllowedLink key={m.href} href={m.href} className="card block p-4 hover:bg-well">
            <span className="block font-semibold">{m.title}</span>
            <span className="block text-sm text-ink-soft">{m.text}</span>
          </AllowedLink>
        ))}
      </nav>

      <ControlGroups rows={overview.rows} />

      <div id="protokoll-pruefen" className="scroll-mt-24">
        <Card title="Änderungsprotokoll prüfen">
          <div className="space-y-3">
            <p className="max-w-3xl text-sm text-ink-soft">Das Programm prüft das Protokoll jede Woche von selbst. Du kannst die Prüfung auch jetzt starten.</p>
            <AuditChainPanel />
            <details>
              <summary className="inline-flex min-h-8 cursor-pointer items-center text-sm font-medium text-pen">Letzte Prüfungen ansehen</summary>
              <div className="mt-2">
                <DataTable
                  caption="Letzte Prüfungen des Änderungsprotokolls"
                  rows={verifications}
                  rowKey={(v) => v.id}
                  empty={{ text: "Noch keine Prüfung durchgeführt." }}
                  columns={[
                    { key: "at", header: "Zeitpunkt", mobile: "title", cell: (v) => dateTime.format(v.checkedAt) },
                    {
                      key: "result",
                      header: "Ergebnis",
                      mobile: "meta",
                      cell: (v) => <span className={`font-medium ${v.valid ? "text-ledger" : "text-stamp"}`}>{v.valid ? "unverändert" : v.reason === "DATABASE_OLDER" ? "älter als der letzte Prüfstand" : v.brokenEntryId === null ? "Abweichung" : `Abweichung bei Eintrag ${v.brokenEntryId}`}</span>,
                    },
                    { key: "entries", header: "Einträge", align: "right", mobile: "amount", cell: (v) => v.entries.toLocaleString("de-DE") },
                    { key: "trigger", header: "Gestartet", mobile: "meta", cell: (v) => TRIGGER[v.trigger] ?? v.trigger },
                  ]}
                />
              </div>
            </details>
          </div>
        </Card>
      </div>

      <div id="sicherung" className="scroll-mt-24">
        <Card title="Archiv, Sicherung und Speicherplatz">
          <div className="space-y-2 text-sm" data-testid="betrieb-status">
            <p data-testid="archive-status">
              Belegarchiv: {archived.toLocaleString("de-DE")} Rechnungen abgelegt{total > archived ? `, ${(total - archived).toLocaleString("de-DE")} folgen mit dem nächtlichen Lauf` : ""}
            </p>
            <p data-testid="external-archive-status">
              Zweites Archiv: {external === null ? "nicht eingerichtet" : external.paused ? "angehalten" : `${external.stored.toLocaleString("de-DE")} Dateien kopiert`}{" "}
              <AllowedLink href={`${BASE}/archiv`} className="font-medium text-pen hover:underline">
                {external === null ? "Einrichten" : "Ansehen"}
              </AllowedLink>
            </p>
            <p data-testid="backup-status">Letzte Sicherung: {backup ? dateTime.format(new Date(backup.lastOkAt)) : process.env.BACKUP_STATUS_FILE ? "nicht feststellbar" : "wird dem Programm nicht gemeldet"}</p>
            {disks.length === 0 && <p>Freier Speicherplatz: nicht feststellbar</p>}
            {disks.map((disk) => {
              const low = isDiskLow(disk);
              return (
                <div key={disk.volumes.join("+")}>
                  <p>
                    {diskLabel(disk)}:{" "}
                    <span className={`font-medium ${low ? "text-stamp" : "text-ledger"}`}>
                      {formatBytes(disk.freeBytes)} von {formatBytes(disk.totalBytes)} frei{low ? ", knapp" : ""}
                    </span>
                  </p>
                  <p className="text-ink-soft">
                    {ownUsageText(disk)} {low && diskAdvice(disk)}
                  </p>
                </div>
              );
            })}
            <div id="ruecksicherung" className="scroll-mt-24 space-y-2 pt-2">
              <p data-testid="restore-status">
                Letzte Probe der Rücksicherung: {restore === null ? "noch keine festgehalten" : `${day.format(restore.at)}, ${restore.ok ? "hat geklappt" : "hat nicht geklappt"}${restore.source === "MANUAL" ? " (von Hand eingetragen)" : ""}`}
              </p>
              <RestoreTestForm today={berlinDateKey(now)} />
            </div>
          </div>
        </Card>
      </div>
    </div>
  );
}
