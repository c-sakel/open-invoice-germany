import { Avatar } from "@/components/ui/Avatar";
import type { ComponentProps } from "react";
import { IfAllowed } from "@/components/auth/RoleProvider";
import Link from "next/link";
import { cookies } from "next/headers";
import { PageHeader } from "@/components/PageHeader";
import { CsvLink } from "@/components/ui/CsvLink";
import { getActiveOrg } from "@/lib/org";
import { effectiveTaxScheme } from "@/lib/small-business";
import { dbInternal } from "@/lib/db";
import { listInvoices, invoiceStatusTabCounts, invoiceListHeadline, type InvoiceListRow } from "@/domain/invoice/list";
import { availableActions } from "@/domain/document/actions";
import { applyCustomerComboFilter, loadComboCustomer } from "@/domain/customer/list";
import { listPaymentMethods } from "@/domain/payment-method/manage";
import { listTags } from "@/domain/tag/manage";
import { costCenterFilterOptions } from "@/domain/cost-center/manage";
import { costCenterField } from "@/components/cost-center/cost-center-ui";
import { tagsForDocuments } from "@/domain/tag/list";
import { TagChips } from "@/components/tags/TagChips";
import { resolveDefaultPaymentMethodCode } from "@/domain/payment-method/default";
import { loadDocumentSettings } from "@/domain/document/settings";
import { formatCents } from "@/lib/money";
import { buttonClass } from "@/components/ui/Button";
import { StatusBadge } from "@/components/StatusBadge";
import { statusLabel } from "@/lib/status-label";
import { FilterBar, type FilterField } from "@/components/list/FilterBar";
import { Pagination } from "@/components/list/Pagination";
import { RowActionsMenu } from "@/components/list/RowActionsMenu";
import { StatusTabs } from "@/components/list/StatusTabs";
import { DocumentSplit, type DocumentPreviewItem } from "@/components/list/DocumentSplit";
import { ListSelectionProvider, SelectionCheckbox } from "@/components/list/ListSelection";
import { InvoiceSelectionBar } from "@/components/invoices/InvoiceSelectionBar";
import { DataTable, nameCellCls, type DataColumn } from "@/components/ui/DataTable";
import { StackedBar } from "@/components/charts/StackedBar";
import { BelegStreckeMini } from "@/components/BelegStreckeMini";
import { invoiceListBand } from "@/components/list/list-band";
import { relativeDueLabel, shortDue } from "@/lib/relative-date";
import { previewOpen, PREVIEW_COOKIE } from "@/lib/view-prefs";
import { berlinDateKey } from "@/lib/berlin-time";
import { PageContainer } from "@/components/PageContainer";
import { originsFor } from "@/domain/document/origin";
import { parseListQuery, runListFilter } from "@/lib/list-query";
import { buildListeParam } from "@/domain/document/neighbors";
import { InvoiceListStatusFilter } from "@/schemas";

export const dynamic = "force-dynamic";

// Smoke-Bug-Fix (Fix-Welle Final-Review, Phase 12b) — analog invoice-view-model.ts TYPE_TITLE.
const TYPE_LABEL: Record<string, string> = {
  INVOICE: "Rechnung",
  CREDIT_NOTE: "Stornorechnung",
  CORRECTION: "Rechnungskorrektur",
  PARTIAL: "Teilrechnung",
  DOWNPAYMENT: "Abschlagsrechnung",
  FINAL: "Schlussrechnung",
};

// Beschriftung der Status-Tabs (Phase 13a, Task 8) — ersetzt das bisherige Status-<select>
// (STATUS_OPTIONS) in `fields`: der Status wird jetzt ausschliesslich ueber StatusTabs
// gewaehlt, nicht mehr doppelt ueber Tabs UND Filterleiste.
const STATUS_TAB_LABEL: Record<InvoiceListStatusFilter, string> = {
  all: "Alle",
  draft: "Entwurf",
  open: "Offen",
  due: "Fällig heute",
  overdue: "Überfällig",
  partial: "Teilbezahlt",
  paid: "Bezahlt",
  cancelled: "Storniert",
  credit: "Gutschriften",
};

function deDate(d: Date | null) {
  return d ? new Intl.DateTimeFormat("de-DE", { timeZone: "Europe/Berlin" }).format(d) : "—";
}

/** Filterwerte ohne `status` (Task 8, Brief): die Tab-Zaehler gelten fuer JEDEN Tab
 *  gleichermassen — `invoiceStatusTabCounts` ignoriert `filter.status` zwar ohnehin
 *  (siehe invoiceFilterConditions), das Weglassen macht die Absicht im Code sichtbar. */
function withoutStatus(filter: Record<string, unknown>): Record<string, unknown> {
  const rest = { ...filter };
  delete rest.status;
  return rest;
}

/**
 * Liste, Tabs und Kopfkennzahlen in EINEM Promise.all (Task-8-Brief) — alle drei teilen
 * denselben `now` (sonst zeigt die Liste nachts zwei Stunden ein anderes "ueberfaellig"
 * als die Tabs/Kennzahlen). Bei ungueltiger Handeingabe der URL (z. B. `offset=abc`)
 * entfernt `runListFilter` (Fix-Welle S6) NUR die beanstandeten Schluessel und versucht es
 * erneut, statt wie zuvor bei JEDEM ZodError alle Filter zu verwerfen — erst wenn auch der
 * bereinigte Versuch scheitert, laufen alle drei mit den Standardfiltern.
 */
function loadOverview(orgId: string, rawFilter: Record<string, unknown>, now: Date) {
  return runListFilter(rawFilter, (f) =>
    Promise.all([listInvoices(orgId, f, now), invoiceStatusTabCounts(orgId, withoutStatus(f), now), invoiceListHeadline(orgId, f, now)]),
  );
}

function invoiceActions(inv: InvoiceListRow) {
  return availableActions({
    kind: "INVOICE",
    type: inv.type,
    status: inv.effectiveStatus,
    isDraft: inv.effectiveStatus === "DRAFT",
    hasEmailLog: inv.hasEmailLog,
    dunningState: inv.dunningState,
  });
}

type SP = Record<string, string | string[] | undefined>;

export default async function RechnungenPage({ searchParams }: { searchParams: Promise<SP> }) {
  const sp = await searchParams;
  const values: Record<string, string | undefined> = {
    q: firstOf(sp.q),
    status: firstOf(sp.status),
    type: firstOf(sp.type),
    customerId: firstOf(sp.customerId),
    productId: firstOf(sp.productId),
    costCenterId: firstOf(sp.costCenterId),
    minCents: firstOf(sp.minCents),
    maxCents: firstOf(sp.maxCents),
    paymentMethodId: firstOf(sp.paymentMethodId),
    eInvoice: firstOf(sp.eInvoice),
    from: firstOf(sp.from),
    to: firstOf(sp.to),
    tag: firstOf(sp.tag),
    offset: firstOf(sp.offset),
  };
  const liste = buildListeParam(values);
  const detailHref = (id: string) => `/rechnungen/${id}${liste ? `?liste=${encodeURIComponent(liste)}` : ""}`;

  const org = await getActiveOrg();
  const isSmallBusiness = effectiveTaxScheme(org) === "KLEINUNTERNEHMER";
  const now = new Date();
  // Fix-Welle (B1): rohe searchParams enthalten bei jedem FilterBar-Submit leere Strings
  // ("Alle" im <select>) — parseListQuery entfernt sie, ein verbleibender ZodError
  // (handgeschriebene URL, z. B. offset=abc) faengt loadOverview ab statt die Seite
  // abstuerzen zu lassen. Fix-Welle M2: `minCents`/`maxCents` kommen seit Fix M2 als
  // getippter Euro-Text ("12,50") statt bereits umgerechneter Cent — `moneyKeys` bildet
  // sie hier tolerant ab (dieselbe Abbildung fuer JS- und JS-freien Pfad).
  const rawFilter = parseListQuery(sp, ["eInvoice"], ["minCents", "maxCents"]);
  // Fix-Welle M2: `customerId` kann seit Fix M2 ein getippter Kundenname statt einer Id
  // sein — auf einen exakten Treffer aufloesen, sonst faellt der Rohtext auf `q` zurueck
  // (Spec). MUSS vor `loadOverview` abgeschlossen sein (mutiert `rawFilter` in-place),
  // deshalb sequenziell statt im selben Promise.all wie unten.
  await applyCustomerComboFilter(org.id, rawFilter);

  const [[result, tabCounts, headline], allPaymentMethods, docSettings, comboCustomer, tags, costCenters] = await Promise.all([
    loadOverview(org.id, rawFilter, now),
    listPaymentMethods(org.id),
    loadDocumentSettings(org.id),
    // Nur der gewaehlte Kunde (Anzeige); die Auswahl sucht serverseitig.
    loadComboCustomer(org.id, rawFilter),
    // Phase 13d, Task 4: Tag-Filteroptionen (FilterBar-Feld "tag").
    listTags(org.id),
    costCenterFilterOptions(org.id),
  ]);
  const activePaymentMethods = allPaymentMethods.filter((m) => m.isActive && m.code !== "SKONTO");
  const paymentMethodOptions = activePaymentMethods.map((m) => ({ code: m.code, name: m.name }));

  // Fix-Runde 1 (Ruling c): Zahlungsart-Vorbelegung je Zeile ueber Kunden-Standard ->
  // Org-Standard -> erste aktive Methode (resolveDefaultPaymentMethodCode) — NICHT mehr
  // hartkodiert die erste aktive Methode der Organisation fuer alle Zeilen. Ein
  // zusaetzlicher Bulk-Query fuer die Kunden-Standardmethoden der aktuellen Seite (kein
  // N+1) statt eines Joins je Zeile.
  const orgDefaultCode = docSettings.defaultPaymentMethodId
    ? (allPaymentMethods.find((m) => m.id === docSettings.defaultPaymentMethodId)?.code ?? null)
    : null;
  const product = values.productId ? await dbInternal.product.findFirst({ where: { orgId: org.id, id: values.productId }, select: { id: true, name: true } }) : null;
  const customerIds = [...new Set(result.rows.map((r) => r.customerId))];
  const customerDefaults = await dbInternal.customer.findMany({
    where: { orgId: org.id, id: { in: customerIds } },
    select: { id: true, defaultPaymentMethod: { select: { code: true } } },
  });
  const customerDefaultCodeById = new Map(customerDefaults.map((c) => [c.id, c.defaultPaymentMethod?.code ?? null]));

  // Herkunft je Zeile (Task 2/8): eine Bulk-Abfrage fuer die gesamte Seite statt N+1.
  const ids = result.rows.map((r) => r.id);
  const [origins, tagsByDocId] = await Promise.all([originsFor(org.id, "INVOICE", ids), tagsForDocuments(org.id, "INVOICE", ids)]);

  const bandSegments = invoiceListBand(headline);
  const statusTabs = InvoiceListStatusFilter.options.map((value) => ({ value, label: STATUS_TAB_LABEL[value], count: tabCounts[value] }));

  const fields: FilterField[] = [
    { type: "text", name: "q", label: "Suche", placeholder: "Nummer, Kunde, Position…" },
    {
      type: "select",
      name: "type",
      label: "Typ",
      options: Object.entries(TYPE_LABEL).map(([value, label]) => ({ value, label })),
    },
    {
      type: "combo",
      name: "customerId",
      label: "Kunde",
      selected: comboCustomer,
    },
    // Nur nach einem Klick in der Auswertung je Artikel gesetzt; hier sichtbar und entfernbar.
    ...(product ? [{ type: "select" as const, name: "productId", label: "Artikel", options: [{ value: product.id, label: product.name }] }] : []),
    { type: "number", name: "minCents", label: "Betrag von", placeholder: "0,00" },
    { type: "number", name: "maxCents", label: "Betrag bis", placeholder: "0,00" },
    {
      type: "select",
      name: "paymentMethodId",
      label: "Zahlungsart",
      options: allPaymentMethods.filter((m) => m.code !== "SKONTO").map((m) => ({ value: m.id, label: m.name })),
    },
    {
      type: "select",
      name: "eInvoice",
      label: "E-Rechnung",
      options: [
        { value: "true", label: "Ja" },
        { value: "false", label: "Nein" },
      ],
    },
    { type: "date", name: "from", label: "Von" },
    { type: "date", name: "to", label: "Bis" },
    // Phase 13d, Task 4: Tag-Filter — Aufloesung in listInvoices (docIdsForTag).
    { type: "select", name: "tag", label: "Tag", options: tags.map((t) => ({ value: t.id, label: t.name })) },
    ...costCenterField("costCenterId", costCenters),
  ];

  // Jede Zeile ist waehlbar; was eine Sammelaktion nicht kann, sagt ihr Dialog je Rechnung.
  const selectableIds = result.rows.map((inv) => inv.id);

  const menuOf = (inv: InvoiceListRow): ComponentProps<typeof RowActionsMenu> => ({
    kind: "INVOICE",
    id: inv.id,
    actions: invoiceActions(inv),
    openHref: `/rechnungen/${inv.id}`,
    editHref: inv.effectiveStatus === "DRAFT" ? `/rechnungen/${inv.id}/bearbeiten` : undefined,
    pdfHref: `/api/invoices/${inv.id}/pdf`,
    xrechnungHref: `/api/invoices/${inv.id}/xrechnung`,
    emailDocType: inv.type === "CREDIT_NOTE" ? "CREDIT_NOTE" : "INVOICE",
    hasEmailLog: inv.hasEmailLog,
    duplicateRoute: `/api/invoices/${inv.id}/duplicate`,
    duplicateRedirect: "/rechnungen/{id}/bearbeiten",
    cancelRoute: `/api/invoices/${inv.id}/cancel`,
    dunningRoute: `/api/invoices/${inv.id}/dunning`,
    dunningCount: inv.dunningCount,
    templateName: inv.number ?? undefined,
    payment:
      inv.openCents > 0
        ? {
            openCents: inv.openCents,
            currency: inv.currency,
            methods: paymentMethodOptions,
            defaultMethod: resolveDefaultPaymentMethodCode({
              customerDefaultCode: customerDefaultCodeById.get(inv.customerId),
              orgDefaultCode,
              activeMethods: paymentMethodOptions,
            }),
          }
        : undefined,
  });

  const previews = result.rows.map((inv): DocumentPreviewItem => {
    const due = relativeDueLabel(inv.dueDate, now, inv.status);
    const isOpen = inv.openCents > 0 && invoiceActions(inv).includes("PAYMENT");
    return {
      menu: menuOf(inv),
      href: detailHref(inv.id),
      title: inv.number ? `${TYPE_LABEL[inv.type] ?? "Beleg"} ${inv.number}` : `${TYPE_LABEL[inv.type] ?? "Beleg"} (Entwurf)`,
      customerName: inv.customerName,
      status: inv.effectiveStatus,
      partiallyPaid: inv.partiallyPaid,
      amount: formatCents(inv.grossTotalCents, inv.currency),
      open: isOpen ? formatCents(inv.openCents, inv.currency) : null,
      due: due && inv.dueDate ? { text: shortDue(due), date: deDate(inv.dueDate), overdue: due.overdue } : null,
      date: deDate(inv.issueDate),
    };
  });
  const payable = result.rows
    .filter((inv) => inv.openCents > 0 && invoiceActions(inv).includes("PAYMENT"))
    .map((inv) => ({ id: inv.id, label: `${inv.number ?? "Rechnung"}, ${inv.customerName}`, openCents: inv.openCents, currency: inv.currency }));
  const filtered = Object.entries(values).some(([k, v]) => k !== "offset" && v);

  const columns: DataColumn<InvoiceListRow>[] = [
    {
      key: "select",
      header: "Auswahl",
      headerSrOnly: true,
      mobile: "meta",
      cell: (inv) => <SelectionCheckbox id={inv.id} label={`${inv.number ?? "Entwurf"} auswählen`} />,
    },
    {
      key: "number",
      header: "Nummer",
      mobile: "title",
      cell: (inv) => {
        const origin = origins.get(inv.id);
        const rowTags = tagsByDocId.get(inv.id) ?? [];
        return (
          <>
            <Link prefetch={false} href={detailHref(inv.id)} className="whitespace-nowrap font-medium text-pen hover:underline">
              {inv.number ?? "Entwurf"}
            </Link>
            {origin && (
              <span className="block">
                <Link prefetch={false} href={origin.href} className="text-xs text-ink-muted hover:text-ink-soft hover:underline">
                  {origin.label}
                </Link>
              </span>
            )}
            {rowTags.length > 0 && (
              <span className="mt-1 block">
                <TagChips tags={rowTags} size="xs" />
              </span>
            )}
          </>
        );
      },
    },
    { key: "type", header: "Typ", mobile: "hidden", wideOnly: true, cell: (inv) => <span className="text-ink-soft">{TYPE_LABEL[inv.type] ?? inv.type}</span> },
    { key: "customer", header: "Kunde", mobile: "meta", cell: (inv) => (
        <span className="inline-flex items-center gap-3">
          <Avatar name={inv.customerName} className="size-8 max-md:hidden" />
          <span className={`${nameCellCls} text-ink`}>{inv.customerName}</span>
        </span>
      ) },
    {
      key: "due",
      header: "Fällig",
      mobile: "meta",
      cell: (inv) => {
        const due = relativeDueLabel(inv.dueDate, now, inv.status);
        return (
          <span title={inv.dueDate ? `Fällig am ${deDate(inv.dueDate)}` : undefined} className={`whitespace-nowrap ${due?.overdue ? "font-medium text-stamp" : "text-ink-soft"}`}>
            {due ? (
              shortDue(due)
            ) : (
              <>
                {/* Schmale Liste neben der Vorschau: ohne Statusspalte steht der Status hier. */}
                <span className="@min-[52rem]:hidden">{statusLabel(inv.effectiveStatus)}</span>
                <span className="hidden @min-[52rem]:inline">—</span>
              </>
            )}
          </span>
        );
      },
      mobileCell: (inv) => {
        const due = relativeDueLabel(inv.dueDate, now, inv.status);
        return due && inv.dueDate ? <span className={due.overdue ? "font-medium text-stamp" : undefined}>{due.text}</span> : null;
      },
    },
    {
      key: "status",
      header: "Status",
      wideOnly: "split",
      mobile: "meta",
      // Tabelle (ab sm): Badge. Karte (mobil): Belegstrecke, bei Gutschriften ebenfalls das Badge.
      cell: (inv) => <StatusBadge status={inv.effectiveStatus} partiallyPaid={inv.partiallyPaid} />,
      mobileCell: (inv) =>
        inv.type === "CREDIT_NOTE" ? (
          <StatusBadge status={inv.effectiveStatus} partiallyPaid={inv.partiallyPaid} />
        ) : (
          <BelegStreckeMini
            status={inv.status}
            sent={inv.hasEmailLog}
            paidAmountCents={inv.paidAmountCents}
            payableCents={inv.payableCents ?? inv.grossTotalCents}
          />
        ),
    },
    { key: "gross", header: isSmallBusiness ? "Betrag" : "Brutto", mobile: "amount", cell: (inv) => <span className="font-medium">{formatCents(inv.grossTotalCents, inv.currency)}</span> },
    {
      key: "open",
      header: "Offen",
      align: "right",
      wideOnly: true,
      mobile: "meta",
      cell: (inv) => <span className="text-ink-soft">{formatCents(inv.openCents, inv.currency)}</span>,
      mobileCell: (inv) =>
        inv.openCents > 0 && inv.openCents !== inv.grossTotalCents && inv.type !== "CREDIT_NOTE" ? <span>Offen {formatCents(inv.openCents, inv.currency)}</span> : null,
    },
    {
      key: "actions",
      header: "Aktionen",
      headerSrOnly: true,
      align: "right",
      mobile: "meta",
      cell: (inv) => <RowActionsMenu {...menuOf(inv)} />,
    },
  ];

  return (
    <PageContainer width="wide">
    <div className="space-y-4">
      <PageHeader
        title={values.type === "CREDIT_NOTE" ? "Gutschriften" : "Rechnungen"}
        actions={
          <>
            <CsvLink href={"/api/exports/rechnungen.csv" + (liste ? "?" + liste : "")} what="Rechnungen" />
            <IfAllowed href="/rechnungen/neu">
              <Link href="/einnahmen" className={buttonClass("secondary")}>
                Rechnung hochladen
              </Link>
              <Link href="/rechnungen/neu" className={buttonClass("primary")}>
                Neue Rechnung
              </Link>
            </IfAllowed>
          </>
        }
      />

      <StatusTabs basePath="/rechnungen" searchParams={values} tabs={statusTabs} active={values.status ?? "all"} />

      <FilterBar basePath="/rechnungen" fields={fields} values={values} />

      {!headline.mixedCurrency && headline.openCents > 0 && (
        <div>
          <StackedBar
            slim
            height={8}
            title="Geldfluss"
            segments={bandSegments}
            totalLabel={`${headline.bandCount} ${headline.bandCount === 1 ? "fertige Rechnung" : "fertige Rechnungen"}${headline.draftCount > 0 ? `, dazu ${headline.draftCount} ${headline.draftCount === 1 ? "Entwurf" : "Entwürfe"}` : ""}`}
          />
        </div>
      )}

      <DocumentSplit items={previews} initialOpen={previewOpen((await cookies()).get(PREVIEW_COOKIE)?.value)}>
        <ListSelectionProvider selectableIds={selectableIds}>
          <div className="card px-2 pt-2 sm:px-3">
            <InvoiceSelectionBar
              pay={{
                payable,
                methods: paymentMethodOptions,
                defaultMethod: resolveDefaultPaymentMethodCode({ orgDefaultCode, activeMethods: paymentMethodOptions }),
                today: berlinDateKey(now),
              }}
            />
            <DataTable
              split
              caption="Rechnungen"
              rows={result.rows}
              rowKey={(inv) => inv.id}
              empty={
                filtered
                  ? { text: "Keine Rechnung passt zu dieser Auswahl.", action: { label: "Alle Rechnungen zeigen", href: "/rechnungen" } }
                  : { text: "Noch keine Rechnungen. Schreib deine erste, sie erscheint dann hier.", action: { label: "Erste Rechnung schreiben", href: "/rechnungen/neu" } }
              }
              columns={columns}
            />
            {result.total > 0 && (
              <p className="border-t border-rule px-2 py-3 text-sm text-ink-muted">
                {headline.count} {headline.count === 1 ? "Beleg" : "Belege"}, zusammen <Money cents={headline.grossCents} currency={headline.currency} />
                {headline.openCents > 0 && (
                  <>
                    , offen <Money cents={headline.openCents} currency={headline.currency} />
                  </>
                )}
                {headline.overdueCents > 0 && (
                  <>
                    , davon überfällig <Money cents={headline.overdueCents} currency={headline.currency} danger />
                  </>
                )}
                {headline.mixedCurrency ? " (gemischte Währungen)" : ""}
              </p>
            )}
            <Pagination basePath="/rechnungen" searchParams={values} total={result.total} limit={result.limit} offset={result.offset} />
          </div>
        </ListSelectionProvider>
      </DocumentSplit>
    </div>
    </PageContainer>
  );
}

function Money({ cents, currency, danger = false }: { cents: number; currency: string; danger?: boolean }) {
  return <span className={`tabular font-medium ${danger ? "text-stamp" : "text-ink"}`}>{formatCents(cents, currency)}</span>;
}

function firstOf(v: string | string[] | undefined): string | undefined {
  return Array.isArray(v) ? v[0] : v;
}
