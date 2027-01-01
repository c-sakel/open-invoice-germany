import type { ReactNode } from "react";
import { PageHeader } from "@/components/PageHeader";
import { SettingsTabs } from "@/components/SettingsTabs";
import { AuditPackagePanel } from "@/components/settings/AuditPackagePanel";
import { AuditTabs } from "@/components/settings/AuditTabs";
import { AuditorAccessPanel } from "@/components/settings/AuditorAccessPanel";
import { Card } from "@/components/ui/Card";
import { listAuditorViews } from "@/domain/audit/auditor-log";
import { auditorViewLabels } from "@/domain/audit/auditor-view-label";
import { auditDataYears } from "@/domain/audit/data-years";
import { PACKAGE_KEEP_DAYS, listAuditPackages } from "@/domain/audit/packages";
import { listInvitations } from "@/domain/auth/invitations";
import { listUsers } from "@/domain/auth/users";
import { berlinDateKey } from "@/lib/berlin-time";
import { dbInternal } from "@/lib/db";
import { getActiveOrg } from "@/lib/org";

export const dynamic = "force-dynamic";

const VIEWS_SHOWN = 20;

/** Einstellungen → Prüfung → Daten für die Prüfung. `?jahr=2026` (Jahreswechsel) wählt das Jahr vor. Nur fuer Inhaber. */
export default async function AuditExportPage({ searchParams }: { searchParams: Promise<{ jahr?: string | string[] }> }) {
  const org = await getActiveOrg();
  const { jahr } = await searchParams;
  const [packages, years, users, invitations, mail] = await Promise.all([
    listAuditPackages(org.id),
    auditDataYears(org.id),
    listUsers(org.id),
    listInvitations(org.id),
    dbInternal.mailSettings.findUnique({ where: { orgId: org.id }, select: { orgId: true } }),
  ]);
  const accounts = await Promise.all(
    users
      .filter((u) => u.role === "PRUEFUNG")
      .map(async (u) => {
        const { rows, total } = await listAuditorViews(org.id, u.id, VIEWS_SHOWN);
        const labels = await auditorViewLabels(org.id, rows.map((r) => r.path));
        return { ...u, viewCount: total, views: rows.map((r, i) => ({ ...r, what: labels[i]! })) };
      }),
  );
  const wanted = typeof jahr === "string" ? Number(jahr) : NaN;
  // Ohne Angabe das letzte abgeschlossene Jahr, wenn es dazu Daten gibt.
  const initialYear = years.includes(wanted) ? wanted : (years[1] ?? years[0]!);

  return (
    <div className="space-y-6">
      <SettingsTabs active="pruefung" />
      <PageHeader title="Daten für die Prüfung" subtitle="Hier stellst du dem Finanzamt bereit, was es bei einer Prüfung verlangen darf: ein Paket mit allen Daten und einen Zugang nur zum Ansehen." />
      <AuditTabs active="export" />

      <Card title="Paket für das Finanzamt">
        <div className="space-y-4">
          <p className="text-sm text-ink-soft">
            Das Paket enthält alle Rechnungen, Belege, Buchungen und Stammdaten der gewählten Jahre als Tabellen, dazu die Originale als PDF und XML. Die Prüfsoftware der Finanzverwaltung kann die Tabellen direkt einlesen. Deine internen Notizen und Zugangsdaten sind nicht dabei. Die Datei liegt {PACKAGE_KEEP_DAYS} Tage bereit.
          </p>
          <AuditPackagePanel packages={packages} years={years} initialYear={initialYear} today={berlinDateKey(new Date())} />
        </div>
      </Card>

      <Card title="Zugang für die Prüfung im Betrieb">
        <div className="space-y-4">
          <div className="space-y-2 text-sm text-ink-soft">
            <p>Der Prüfer sieht Belege, Buchungen und Auswertungen der Jahre, die geprüft werden. Er kann suchen, sortieren und herunterladen, aber nichts ändern. Einstellungen und interne Notizen bleiben verborgen. Jede Anmeldung und jede geöffnete Seite wird festgehalten.</p>
            <p>
              <strong className="font-semibold text-ink">Nur am Arbeitsplatz in deinem Betrieb.</strong> Ein Zugriff von außen durch die Behörde ist nicht vorgesehen (GoBD, Randziffer 165). Stell dafür einen Computer bereit und gib den Zugang nicht für zu Hause oder das Amt heraus.
            </p>
          </div>
          <AuditorAccessPanel accounts={accounts} invitations={invitations.filter((i) => i.role === "PRUEFUNG")} mailReady={mail !== null} today={berlinDateKey(new Date())} />
          <details className="text-sm text-ink-soft">
            <summary className="inline-flex min-h-8 cursor-pointer items-center font-medium hover:text-ink">Was nicht auf die Jahre begrenzt ist</summary>
            <ul className="mt-1 list-disc space-y-1 pl-5">
              <li>Kundenliste, Produkte, Anlagen und die Liste der Kassenbücher zeigen den heutigen Stand.</li>
              <li>Auf der Bankseite steht der Kontostand von heute, die Umsätze sind begrenzt.</li>
              <li>Auswertungen mit Vergleich zeigen auch die Zahlen des Vorjahres.</li>
              <li>Offene Posten zeigen zum Stichtag auch ältere Rechnungen, die noch nicht bezahlt sind.</li>
            </ul>
          </details>
        </div>
      </Card>

      <Card title="Diese drei Wege darf das Finanzamt wählen">
        <dl className="space-y-4 text-sm">
          <Way name="Selbst ansehen (Z1)">Der Prüfer sitzt bei dir und schaut selbst ins Programm. Dafür ist der Zugang oben da.</Way>
          <Way name="Du wertest für ihn aus (Z2)">Der Prüfer sagt, was er sehen will, und du oder dein Steuerbüro erstellt die Liste. Alle Auswertungen und Listen lassen sich als Tabelle herunterladen.</Way>
          <Way name="Daten mitnehmen (Z3)">Der Prüfer bekommt alle Daten als Datei. Dafür ist das Paket oben da. Übergib es verschlüsselt, zum Beispiel auf einem USB-Stick mit Passwort oder über das Portal der Behörde.</Way>
        </dl>
        <p className="mt-4 text-sm text-ink-muted">Der Prüfer darf auch mehrere Wege verlangen. Sprich im Zweifel zuerst mit deinem Steuerbüro.</p>
      </Card>
    </div>
  );
}

function Way({ name, children }: { name: string; children: ReactNode }) {
  return (
    <div>
      <dt className="font-semibold text-ink">{name}</dt>
      <dd className="mt-0.5 text-ink-soft">{children}</dd>
    </div>
  );
}
