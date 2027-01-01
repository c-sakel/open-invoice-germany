import { AllowedLink } from "@/components/auth/AllowedLink";
import { buttonClass } from "@/components/ui/Button";
import { pageRights } from "@/lib/auth/viewer-access";
import { IfAllowed } from "@/components/auth/RoleProvider";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getActiveOrg } from "@/lib/org";
import { effectiveTaxScheme } from "@/lib/small-business";
import { dbInternal } from "@/lib/db";
import { CONTACT_ROLE_LABEL, loadContactRoles } from "@/domain/customer/roles";
import { customerOverview } from "@/domain/customer/overview";
import { NotFoundError } from "@/domain/errors";
import { monthlyRevenue } from "@/domain/reporting/revenue";
import { contactTotals } from "@/domain/reporting/contact-totals";
import { paymentBehaviour } from "@/domain/reporting/payment-behaviour";
import { CustomerTabs } from "@/components/customers/CustomerTabs";
import { VatCheckPanel } from "@/components/customers/VatCheckPanel";
import { listVatIdChecks } from "@/domain/customer/vat-check";
import { loadDocumentSettings } from "@/domain/document/settings";
import { resolveBuyerEndpoint } from "@/lib/einvoice/eas";
import { StatusBadge } from "@/components/StatusBadge";
import { StackedBar, type StackedSegment } from "@/components/charts/StackedBar";
import { CHART_COLORS } from "@/components/charts/types";
import { ResponsiveBarChart } from "@/components/dashboard/ResponsiveBarChart";
import { revenueWithPriorYear } from "@/components/dashboard/chart-data";
import { DataTable } from "@/components/ui/DataTable";
import { Card } from "@/components/ui/Card";
import { CsvLink } from "@/components/ui/CsvLink";
import { Kpi } from "@/components/ui/Kpi";
import { ContactTotalsCards } from "@/components/customers/ContactTotalsCards";
import { MandateInfo, hasMandate } from "@/components/customers/MandateInfo";
import { formatCents } from "@/lib/money";
import { PortalLinkCard } from "@/components/customers/PortalLinkCard";
import { normalizePostalCode, postalLockState } from "@/domain/portal/postal";
import { loadPortalSettings } from "@/domain/portal/settings";
import { getPortalLinkStatus } from "@/domain/portal/link";
import { listPortalEvents } from "@/domain/portal/access";
import { labelPortalEvents } from "@/domain/portal/event-labels";
import { AttachmentPanel } from "@/components/AttachmentPanel";
import { NotesCard } from "@/components/customers/NotesCard";
import { TasksCard } from "@/components/task/TasksCard";
import { openTasksFor } from "@/domain/task/tasks";
import { taskWhere } from "@/domain/user-access/visible";
import { listAttachments } from "@/domain/attachment/manage";
import { listCustomerNotes } from "@/domain/customer/notes";
import { ProjectCard } from "@/components/project/ProjectCard";
import { projectFigures } from "@/domain/project/figures";
import { listProjects } from "@/domain/project/manage";
import { durationLabel } from "@/domain/time/calc";
import { openTimes } from "@/domain/time/entries";
import { berlinDateKey } from "@/lib/berlin-time";

export const dynamic = "force-dynamic";

function deDate(d: Date) {
  return new Intl.DateTimeFormat("de-DE", { dateStyle: "medium", timeZone: "Europe/Berlin" }).format(d);
}

/**
 * Kunden-Detailseite (Phase 8b, Task 4, Facts): `/kunden/[id]` ist ab jetzt die
 * Uebersicht (KPIs + Belegtabs), die 8a-Stammdatenformulare wandern nach
 * `/kunden/[id]/bearbeiten`.
 */
export default async function KundeDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  // Stammdaten sieht, wer Kunden ansehen darf. Umsatz und Belege gehoeren zu Rechnungen, Belegen und Zeiten.
  const may = await pageRights();
  const sales = may.read("RECHNUNGEN");
  const org = await getActiveOrg();
  const isSmallBusiness = effectiveTaxScheme(org) === "KLEINUNTERNEHMER";
  const amountHeader = isSmallBusiness ? "Betrag" : "Brutto";

  let overview;
  try {
    overview = await customerOverview(org.id, id, undefined, { withDocuments: sales });
  } catch (e) {
    if (e instanceof NotFoundError) notFound();
    throw e;
  }

  const docSettings = await loadDocumentSettings(org.id);
  const currency = docSettings.defaultCurrency;
  const [revenue, behaviour] = await Promise.all([
    sales ? monthlyRevenue(org.id, { customerId: id, months: 24, currency }) : [],
    sales ? paymentBehaviour(org.id, { customerId: id }) : null,
  ]);

  const portal = may.write("KUNDEN", "RECHNUNGEN")
    ? await (async () => {
        const [settings, status, events, address] = await Promise.all([
          loadPortalSettings(org.id),
          getPortalLinkStatus(org.id, id),
          listPortalEvents(org.id, id, { limit: 10 }),
          dbInternal.customer.findFirst({ where: { id, orgId: org.id }, select: { postalCode: true } }),
        ]);
        return { settings, status, events: await labelPortalEvents(org.id, events.items), postalCodeMissing: settings.requirePostalCode && normalizePostalCode(address?.postalCode ?? "") === "" };
      })()
    : null;

  const { customer } = overview;
  const [totals, roleOf, incomingCount] = await Promise.all([sales ? contactTotals(org.id, [id]).then((m) => m.get(id) ?? []) : [], loadContactRoles(org.id, [id]), may.read("BELEGE") ? dbInternal.incomingInvoice.count({ where: { orgId: org.id, supplierContactId: id } }) : 0]);
  const [notes, tasks, files, times] = await Promise.all([listCustomerNotes(org.id, id), openTasksFor(org.id, { type: "CUSTOMER", id }, taskWhere(may)), listAttachments(org.id, "CUSTOMER", id), may.read("PROJEKTE") ? openTimes(org.id, id) : []]);
  const { rows: projects, total: projectTotal } = may.read("PROJEKTE") ? await listProjects(org.id, { customerId: id, limit: 6 }) : { rows: [], total: 0 };
  const projectNumbers = await projectFigures(org.id, projects.map((p) => p.id));
  const hasVatId = Boolean(customer.vatId?.trim());
  const vatChecks = hasVatId ? await listVatIdChecks(org.id, id, 10) : [];
  const { current, prior } = revenueWithPriorYear(revenue);
  // Puenktlich/verspaetet als Anzahl bezahlter Rechnungen (onTimeShare ist ein Anteil 0..1).
  const onTime = !behaviour || behaviour.onTimeShare === null ? 0 : Math.round(behaviour.onTimeShare * behaviour.paidCount);
  const punctuality: StackedSegment[] =
    !behaviour || behaviour.onTimeShare === null
      ? []
      : [
          { key: "ontime", label: "Pünktlich", value: onTime, valueLabel: String(onTime), color: CHART_COLORS.ledger },
          { key: "late", label: "Verspätet", value: behaviour.paidCount - onTime, valueLabel: String(behaviour.paidCount - onTime), color: CHART_COLORS.due },
        ];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 flex-wrap items-center gap-3">
          <div className="basis-full">
          <Link href="/kunden" className="text-sm text-ink-muted hover:text-ink">
            ← Kunden
          </Link>
          </div>
          <h1 className="min-w-0 break-words text-[1.75rem] font-bold leading-tight tracking-[-0.02em]">{customer.name}</h1>
          {customer.customerNumber && <span className="text-sm text-ink-muted">{customer.customerNumber}</span>}
          <span className="rounded bg-well px-1.5 py-0.5 text-xs font-medium text-ink-soft">{CONTACT_ROLE_LABEL[roleOf(id)]}</span>
          {customer.isArchived && <StatusBadge status="ARCHIVED" />}
        </div>
        <IfAllowed>
          <Link href={`/kunden/${id}/bearbeiten`} className={buttonClass("secondary")}>
            Bearbeiten
          </Link>
        </IfAllowed>
      </div>

      {sales && <ContactTotalsCards totals={totals} smallBusiness={isSmallBusiness} supplier={incomingCount > 0} contactName={customer.name} />}

      {incomingCount > 0 && (
        <p className="text-sm text-ink-soft">
          Lieferant:{" "}
          <Link href={`/eingang?kontakt=${id}`} className="font-medium text-pen hover:underline">
            {incomingCount === 1 ? "1 Eingangsbeleg" : `${incomingCount} Eingangsbelege`} anzeigen
          </Link>
        </p>
      )}

      {times.length > 0 && (
        <p className="text-sm text-ink-soft">
          Noch nicht berechnet:{" "}
          <Link href={`/zeiten?ansicht=liste&kunde=${id}&status=open`} className="font-medium text-pen hover:underline">
            {durationLabel(times.reduce((s, t) => s + t.minutes, 0))} ansehen
          </Link>
        </p>
      )}

      {projects.length > 0 && (
        <section aria-label="Projekte" className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-[1.0625rem] font-semibold tracking-tight text-ink">Projekte</h2>
            <div className="flex flex-wrap gap-2">
              {projectTotal > projects.length && (
                <Link href={`/projekte?status=alle&kunde=${id}`} className={buttonClass("quiet", "sm")}>
                  Alle {projectTotal} ansehen
                </Link>
              )}
              <IfAllowed href="/projekte/neu">
                <Link href={`/projekte/neu?kunde=${id}`} className={buttonClass("secondary", "sm")}>
                  Projekt anlegen
                </Link>
              </IfAllowed>
            </div>
          </div>
          <ul className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
            {projects.map((p) => (
              <ProjectCard key={p.id} project={p} figures={projectNumbers.get(p.id)!} money={sales && may.read("BELEGE")} />
            ))}
          </ul>
        </section>
      )}

      <div className="grid items-start gap-4 lg:grid-cols-2">
        <NotesCard customerId={id} notes={notes} today={berlinDateKey(new Date())} />
        <TasksCard link={{ type: "CUSTOMER", id }} tasks={tasks} today={berlinDateKey(new Date())} />
        <AttachmentPanel docType="CUSTOMER" title="Dateien" docId={id} initial={files.map((f) => ({ id: f.id, filename: f.filename, mime: f.mime, sizeBytes: f.sizeBytes }))} />
      </div>

      {resolveBuyerEndpoint(customer) === null && roleOf(id) !== "LIEFERANT" && (
        <p className="text-sm text-ink-soft">Für XRechnung E-Mail, Leitweg-ID oder Peppol-ID hinterlegen.</p>
      )}

      {hasVatId && docSettings && (
        <Card title="USt-IdNr. prüfen (VIES)">
          <VatCheckPanel
            customerId={id}
            vatId={customer.vatId ?? ""}
            enabled={docSettings.viesCheckEnabled}
            checks={vatChecks.map((c) => ({
              id: c.id,
              status: c.status,
              errorCode: c.errorCode,
              requestIdentifier: c.requestIdentifier,
              trigger: c.trigger,
              checkedAtLabel: new Intl.DateTimeFormat("de-DE", { dateStyle: "medium", timeStyle: "short", timeZone: "Europe/Berlin" }).format(c.checkedAt),
            }))}
          />
        </Card>
      )}

      {hasMandate(customer) && (
        <Card title="SEPA-Lastschriftmandat">
          <MandateInfo customer={customer} />
        </Card>
      )}

      {portal && (
        <Card title="Kundenportal">
          <PortalLinkCard
            customerId={id}
            portalEnabled={portal.settings.enabled}
            customerArchived={customer.isArchived}
            link={
              portal.status
                ? {
                    active: portal.status.active,
                    createdAt: portal.status.createdAt.toISOString(),
                    expiresAt: portal.status.expiresAt.toISOString(),
                    revokedAt: portal.status.revokedAt?.toISOString() ?? null,
                    lastViewedAt: portal.status.lastViewedAt?.toISOString() ?? null,
                    viewCount: portal.status.viewCount,
                    postalLock: portal.settings.requirePostalCode ? postalLockState(portal.status) : null,
                  }
                : null
            }
            events={portal.events.map((e) => ({ id: e.id, at: e.at.toISOString(), kind: e.kind, fileKind: e.fileKind, docNumber: e.docNumber }))}
            postalCodeMissing={portal.postalCodeMissing}
            defaultRecipient={customer.invoiceEmail?.trim() || customer.email?.trim() || ""}
          />
        </Card>
      )}

      {behaviour && (
        <Card title="Zahlungsverhalten">
          <div className="grid gap-4 sm:grid-cols-[auto_1fr] sm:items-center sm:gap-8">
            <Kpi
              label="Ø Tage bis zur Zahlung"
              value={behaviour.avgDaysToPay === null ? "—" : `${behaviour.avgDaysToPay} Tage`}
              hint={behaviour.paidCount === 0 ? "keine bezahlten Rechnungen" : `${behaviour.paidCount} bezahlte Rechnung(en)`}
            />
            {punctuality.length > 0 ? (
              <StackedBar title="Pünktlich bezahlt" segments={punctuality} totalLabel={`${Math.round((behaviour.onTimeShare ?? 0) * 100)} %`} />
            ) : (
              <p className="text-sm text-ink-soft">Noch keine Zahlungen, aus denen sich ein Verhalten ableiten lässt.</p>
            )}
          </div>
        </Card>
      )}

      {sales && (
        <Card title={isSmallBusiness ? "Umsatz je Monat mit Vorjahr" : "Umsatz je Monat (netto) mit Vorjahr"} action={<CsvLink href={`/api/reports/revenue.csv?months=24&customerId=${encodeURIComponent(id)}&currency=${encodeURIComponent(currency)}`} what="Umsatz dieses Kunden" />}>
          <ResponsiveBarChart
            title={isSmallBusiness ? "Umsatz je Monat (12 Monate)" : "Umsatz je Monat (netto, 12 Monate)"}
            data={current}
            compare={prior}
            compareLabel="Vorjahr"
            emptyMessage="Noch keine Umsätze im Zeitraum."
          />
        </Card>
      )}

      {sales && (
        <CustomerTabs
          tabs={[
            {
              key: "rechnungen",
              label: `Rechnungen (${overview.invoices.length})`,
              content: (
                <DocTable
                  amountHeader={amountHeader}
                  caption="Rechnungen"
                  emptyText="Keine Rechnungen."
                  rows={overview.invoices.map((r) => ({
                    id: r.id,
                    href: `/rechnungen/${r.id}`,
                    title: r.number ?? "Entwurf",
                    date: deDate(r.issueDate),
                    amount: formatCents(r.grossTotalCents),
                    status: r.effectiveStatus,
                  }))}
                />
              ),
            },
            {
              key: "angebote",
              label: `Angebote (${overview.quotes.length})`,
              content: (
                <DocTable
                  amountHeader={amountHeader}
                  caption="Angebote"
                  emptyText="Keine Angebote."
                  rows={overview.quotes.map((q) => ({
                    id: q.id,
                    href: `/dokumente/${q.id}`,
                    title: q.number ?? "Entwurf",
                    date: deDate(q.issueDate),
                    amount: formatCents(q.grossTotalCents),
                    status: q.effectiveStatus,
                  }))}
                />
              ),
            },
            {
              key: "lieferscheine",
              label: `Lieferscheine (${overview.deliveryNotes.length})`,
              content: (
                <DocTable
                  amountHeader={amountHeader}
                  caption="Lieferscheine"
                  emptyText="Keine Lieferscheine."
                  rows={overview.deliveryNotes.map((n) => ({
                    id: n.id,
                    href: `/lieferscheine/${n.id}`,
                    title: n.number ?? "Entwurf",
                    date: deDate(n.issueDate),
                    amount: null,
                    status: n.status,
                  }))}
                />
              ),
            },
            {
              key: "abos",
              label: `Abos (${overview.recurring.length})`,
              content: (
                <DocTable
                  amountHeader={amountHeader}
                  caption="Abos"
                  emptyText="Keine Abos."
                  dateHeader="Nächste Ausführung"
                  rows={overview.recurring.map((r) => ({
                    id: r.id,
                    href: `/abos/${r.id}`,
                    title: r.title,
                    date: deDate(r.nextRunDate),
                    amount: null,
                    status: r.status,
                  }))}
                />
              ),
            },
          ]}
        />
      )}
    </div>
  );
}

interface DocRow {
  id: string;
  href: string;
  title: string;
  date: string;
  amount: string | null;
  status: string;
}

/** Belegliste eines Kunden-Tabs: Tabelle ab `sm`, darunter Karten (DataTable). */
function DocTable({ rows, caption, emptyText, dateHeader = "Datum", amountHeader }: { rows: DocRow[]; caption: string; emptyText: string; dateHeader?: string; amountHeader: string }) {
  return (
    <div className="card p-2 sm:p-3">
      <DataTable
        caption={caption}
        rows={rows}
        rowKey={(r) => r.id}
        empty={{ text: emptyText }}
        columns={[
          {
            key: "title",
            header: "Nummer",
            mobile: "title",
            cell: (r) => (
              <AllowedLink href={r.href} className="break-words font-medium text-pen hover:underline">
                {r.title}
              </AllowedLink>
            ),
          },
          { key: "date", header: dateHeader, mobile: "meta", cell: (r) => <span className="text-ink-muted">{r.date}</span> },
          { key: "amount", header: amountHeader, mobile: "amount", cell: (r) => r.amount ?? "" },
          { key: "status", header: "Status", mobile: "meta", cell: (r) => <StatusBadge status={r.status} /> },
        ]}
      />
    </div>
  );
}
