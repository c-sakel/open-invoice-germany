import Link from "next/link";
import { getCurrentUserId } from "@/lib/auth/server";
import { dbInternal } from "@/lib/db";
import { getActiveOrg } from "@/lib/org";
import { dashboardSummary } from "@/domain/dashboard/summary";
import { accountingScope, dashboardTodo } from "@/domain/dashboard/todo";
import { monthlyRevenue } from "@/domain/reporting/revenue";
import { monthlyCashIn } from "@/domain/reporting/cash-in";
import { quoteOutcome } from "@/domain/reporting/quote-outcome";
import { loadDocumentSettings } from "@/domain/document/settings";
import { ossThreshold } from "@/domain/reporting/oss";
import { kuThreshold } from "@/domain/reporting/ku";
import { topCustomers } from "@/domain/reporting/customers";
import { DashboardWidgets } from "@/components/dashboard/DashboardWidgets";
import { TodoList } from "@/components/dashboard/TodoList";
import { IfAllowed } from "@/components/auth/RoleProvider";
import { HeroCard } from "@/components/dashboard/HeroCard";
import { heroMonths } from "@/components/dashboard/hero-data";
import { MonthStrip } from "@/components/dashboard/MonthStrip";
import { monthStrip, type MonthStripData } from "@/components/dashboard/month-strip";
import { OpenInvoicesCard, StartTasks, VatCard } from "@/components/dashboard/StartCards";
import { PageContainer } from "@/components/PageContainer";
import { PageHeader } from "@/components/PageHeader";
import { PrivacyToggle } from "@/components/shell/ViewToggles";
import { buttonClass } from "@/components/ui/Button";
import { listPeriods } from "@/domain/accounting/period";
import { financeOverview } from "@/domain/reporting/finance-overview";
import { openTasks } from "@/domain/task/tasks";
import { SOURCE_URL } from "@/domain/settings/brand";
import { berlinParts, berlinYear } from "@/lib/berlin-time";

export const dynamic = "force-dynamic";

const FEATURES = [
  {
    title: "E-Rechnung-Pflicht 2025–2028",
    body: "XRechnung (UBL/CII) & ZUGFeRD/Factur-X nach EN 16931 — empfangen heute, versenden ab 2027/2028. PDF allein zählt nicht mehr.",
  },
  {
    title: "GoBD-konform",
    body: "Festschreibung statt Bearbeiten, lückenlose Nummernkreise, append-only Audit-Hash-Chain. Festgeschriebene Belege sind unveränderbar.",
  },
  {
    title: "Alle Rechnungstypen",
    body: "Standard, Kleinbetrag (§ 33), Kleinunternehmer (§ 19), Reverse Charge (§ 13b), ig. Lieferung, Differenzbesteuerung (§ 25a).",
  },
  {
    title: "Self-hosted & DSGVO",
    body: "Läuft komplett bei dir — SQLite-Solo ohne Server oder PostgreSQL via Docker. Keine Cloud-Pflicht, keine Vendor-Locks.",
  },
];

function MarketingPage() {
  return (
    <div className="space-y-16">
      <section className="space-y-6">
        <span className="inline-block rounded-full bg-pen-wash px-3 py-1 text-xs font-medium text-pen">
          Open Source · AGPL-3.0 · kostenlos
        </span>
        <h1 className="max-w-3xl text-4xl font-bold leading-tight tracking-tight text-ink sm:text-5xl">
          Rechtssichere Rechnungen für Deutschland —{" "}
          <span className="text-pen">für immer kostenlos.</span>
        </h1>
        <p className="max-w-2xl text-lg text-ink-soft">
          OpenInvoice Germany ist eine freie, self-hostbare Rechnungssoftware mit E-Rechnung, GoBD und allen
          umsatzsteuerlichen Pflichtangaben. Damit kein Selbstständiger und kein KMU mehr für rechtskonforme
          Rechnungen zahlen muss.
        </p>
        <div className="flex flex-wrap gap-3">
          <Link
            href="/login"
            className="rounded-md bg-pen-fill px-5 py-2.5 font-medium text-on-accent hover:bg-pen-fill-hover"
          >
            Anmelden
          </Link>
          <a
            href={SOURCE_URL}
            className="rounded-md bg-sheet shadow-card ring-1 ring-inset ring-rule px-5 py-2.5 font-medium text-ink-soft hover:bg-paper"
          >
            Quellcode auf GitHub
          </a>
        </div>
      </section>

      <section className="grid gap-4 sm:grid-cols-2">
        {FEATURES.map((f) => (
          <div key={f.title} className="card p-5">
            <h3 className="font-semibold text-ink">{f.title}</h3>
            <p className="mt-1.5 text-sm leading-relaxed text-ink-soft">{f.body}</p>
          </div>
        ))}
      </section>

      <section className="rounded-lg bg-seal-tint/12 p-5 text-sm text-seal">
        <strong>Hinweis:</strong> Diese Software ist keine Steuer- oder Rechtsberatung. GoBD-Konformität erfordert
        zusätzlich eine Verfahrensdokumentation des Anwenders. Alle rechtlichen Grundlagen mit Quellen findest du in
        der Datei <code className="font-mono">COMPLIANCE.md</code>.
      </section>
    </div>
  );
}

/** Monatsleiste, nur mit eingeschalteter Buchhaltung. Im Januar zaehlt noch das alte Jahr, es ist dann selten fertig. */
async function loadMonthStrip(orgId: string, now: Date): Promise<MonthStripData | null> {
  const { on, start } = await accountingScope(orgId);
  if (!on) return null;
  const today = berlinParts(now);
  const from = start ? berlinParts(start) : null;
  const year = today.month === 1 && (!from || from.year < today.year) ? today.year - 1 : today.year;
  const [periods, undated] = await Promise.all([
    listPeriods(orgId, { year }),
    // Dieselbe Auswahl wie bei den ungebuchten Belegen je Monat, nur ohne Datum aus Datei oder Erfassung.
    dbInternal.incomingInvoice.count({ where: { orgId, bookedEntryId: null, status: { not: "REJECTED" }, docType: { not: "OTHER" }, duplicateOfId: null, issueDate: null, manualJson: null } }),
  ]);
  return monthStrip(periods, year, today, from, undated);
}

/**
 * Task 4 (Facts): angemeldet -> Dashboard, sonst die bestehende Login-/Marketingseite —
 * ueber den bestehenden Auth-Helfer (src/lib/auth/server), kein Route-Group-Umbau.
 */
export default async function Home() {
  const userId = await getCurrentUserId();
  if (!userId) return <MarketingPage />;

  const org = await getActiveOrg();
  const now = new Date();
  const year = berlinYear(now);
  const settings = await loadDocumentSettings(org.id);
  const currency = settings.defaultCurrency;
  const [todo, tasks, strip, finance, financeBefore, summary, revenue24, cashIn, quotes, top, oss, smallBusiness] = await Promise.all([
    dashboardTodo(org.id, now),
    openTasks(org.id, now),
    loadMonthStrip(org.id, now),
    financeOverview(org.id, { year }, now),
    financeOverview(org.id, { year: year - 1 }, now),
    dashboardSummary(org.id, now, { currency }),
    monthlyRevenue(org.id, { months: 24, currency }),
    monthlyCashIn(org.id),
    quoteOutcome(org.id),
    topCustomers(org.id, { currency }),
    ossThreshold(org.id, year),
    kuThreshold(org.id, year, { quickIfNotApplicable: true }),
  ]);

  return (
    <PageContainer width="wide">
      <PageHeader
        title="Guten Tag"
        subtitle={new Intl.DateTimeFormat("de-DE", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "Europe/Berlin" }).format(now)}
        actions={
          <>
            <PrivacyToggle withText className="hidden min-h-10 items-center gap-2 rounded-md px-3 text-sm text-ink-soft hover:bg-well hover:text-ink sm:inline-flex" />
            <IfAllowed>
            <Link href="/eingang?scan=1" className={buttonClass("secondary")}>
              Beleg erfassen
            </Link>
            <Link href="/rechnungen/neu" className={buttonClass("primary")}>
              Rechnung schreiben
            </Link>
            </IfAllowed>
          </>
        }
      />
      <div className="space-y-5">
        <HeroCard months={heroMonths(financeBefore, finance, berlinParts(now).month)} />
        <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1.65fr)_minmax(17.5rem,1fr)]">
          <div className="space-y-5">
            <TodoList items={todo} />
            {strip && <MonthStrip data={strip} />}
            <StartTasks tasks={tasks} />
          </div>
          <div className="space-y-5">
            <OpenInvoicesCard summary={summary} currency={currency} />
            <VatCard finance={finance} />
          </div>
        </div>
        <DashboardWidgets
          summary={summary}
          revenue24={revenue24}
          cashIn={cashIn}
          quotes={quotes}
          top={top}
          currency={currency}
          notices={[]}
          oss={oss}
          smallBusiness={smallBusiness}
        />
      </div>
    </PageContainer>
  );
}
