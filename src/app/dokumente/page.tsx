import { Avatar } from "@/components/ui/Avatar";
import { projectField } from "@/components/project/project-ui";
import { projectFilterOptions } from "@/domain/project/manage";
import type { ComponentProps } from "react";
import { cookies } from "next/headers";
import { IfAllowed } from "@/components/auth/RoleProvider";
import Link from "next/link";
import { PageContainer } from "@/components/PageContainer";
import { PageHeader } from "@/components/PageHeader";
import { buttonClass } from "@/components/ui/Button";
import { CsvLink } from "@/components/ui/CsvLink";
import { getActiveOrg } from "@/lib/org";
import { effectiveTaxScheme } from "@/lib/small-business";
import { listQuotes, quoteStatusTabCounts, quoteListHeadline, type QuoteListResult, type QuoteListRow, type QuoteListHeadline } from "@/domain/document/list";
import { availableActions, convertTargets } from "@/domain/document/actions";
import { billingStateIndex, billingFilterIds } from "@/domain/document/billing-state";
import { applyCustomerComboFilter, loadComboCustomer } from "@/domain/customer/list";
import { listTags } from "@/domain/tag/manage";
import { tagsForDocuments } from "@/domain/tag/list";
import { TagChips } from "@/components/tags/TagChips";
import { formatCents } from "@/lib/money";
import { StatusBadge, BillingStateBadge } from "@/components/StatusBadge";
import { FilterBar, type FilterField } from "@/components/list/FilterBar";
import { Pagination } from "@/components/list/Pagination";
import { DocumentSplit, type DocumentPreviewItem } from "@/components/list/DocumentSplit";
import { RowActionsMenu } from "@/components/list/RowActionsMenu";
import { StatusTabs, type StatusTab } from "@/components/list/StatusTabs";
import { DataTable, nameCellCls, type DataColumn } from "@/components/ui/DataTable";
import { parseListQuery, runListFilter } from "@/lib/list-query";
import { buildListeParam } from "@/domain/document/neighbors";
import { previewOpen, PREVIEW_COOKIE } from "@/lib/view-prefs";
import { QuoteStatus } from "@/schemas";

export const dynamic = "force-dynamic";

const KIND_LABEL: Record<string, string> = {
  ANGEBOT: "Angebot",
  AUFTRAGSBESTAETIGUNG: "Auftragsbestätigung",
  PROFORMA: "Proforma",
};

// Beschriftung der Status-Tabs (Phase 13a, Task 8) — die zwei abgeleiteten Tabs (billed/
// partially-billed) bilden den ABRECHNUNGSSTAND ab (billingStateIndex, Task 5), keinen
// gespeicherten Beleg-Status — deshalb dieselben Labels wie BILLING_STATE_MAP
// (src/components/StatusBadge.tsx).
const STATUS_TAB_LABEL: Record<string, string> = {
  all: "Alle",
  DRAFT: "Entwurf",
  SENT: "Versendet",
  ACCEPTED: "Angenommen",
  REJECTED: "Abgelehnt",
  EXPIRED: "Abgelaufen",
  CANCELLED: "Storniert",
  billed: "Berechnet",
  "partially-billed": "Teilweise berechnet",
};

/** Filterwerte ohne `status` (siehe rechnungen/page.tsx) — hier zusaetzlich ZWINGEND: die
 *  beiden abgeleiteten Tabs "billed"/"partially-billed" sind KEIN gueltiger Wert von
 *  `quoteListFilterSchema.status` (nur die gespeicherten QuoteStatus-Werte) — ohne das
 *  Entfernen wuerfe `quoteStatusTabCounts` fuer diese beiden Werte einen ZodError. */
function withoutStatus(filter: Record<string, unknown>): Record<string, unknown> {
  const rest = { ...filter };
  delete rest.status;
  return rest;
}

/** Ueberschrift wie der Menuepunkt, der hierher fuehrt; ohne Art stehen alle da. */
const LIST_TITLE: Record<string, string> = { ANGEBOT: "Angebote", AUFTRAGSBESTAETIGUNG: "Auftragsbestätigungen", PROFORMA: "Proforma-Rechnungen" };

type SP = Record<string, string | string[] | undefined>;

function firstOf(v: string | string[] | undefined): string | undefined {
  return Array.isArray(v) ? v[0] : v;
}

export default async function DokumentePage({ searchParams }: { searchParams: Promise<SP> }) {
  const sp = await searchParams;
  const showArchived = firstOf(sp.archiviert) === "1";
  const values: Record<string, string | undefined> = {
    q: firstOf(sp.q),
    status: firstOf(sp.status),
    kind: firstOf(sp.kind),
    customerId: firstOf(sp.customerId),
    projectId: firstOf(sp.projectId),
    from: firstOf(sp.from),
    to: firstOf(sp.to),
    archiviert: firstOf(sp.archiviert),
    tag: firstOf(sp.tag),
    offset: firstOf(sp.offset),
  };
  const liste = buildListeParam(values);
  const detailHref = (id: string) => `/dokumente/${id}${liste ? `?liste=${encodeURIComponent(liste)}` : ""}`;

  const org = await getActiveOrg();
  const isSmallBusiness = effectiveTaxScheme(org) === "KLEINUNTERNEHMER";
  const now = new Date();
  const rawFilter = parseListQuery(sp);
  // Fix-Welle M2: `customerId` kann seit Fix M2 ein getippter Kundenname statt einer Id
  // sein (JS-freier Rueckfall/`FilterBar` bilden nicht mehr selbst ab) — hier auf einen
  // exakten Treffer aufloesen, sonst faellt der Rohtext auf `q` zurueck (Spec-Zusage).

  // billingStateIndex laeuft VOR der Liste, weil er fuer zwei Dinge gebraucht wird: die
  // `id`-Liste fuer "?status=billed"/"?status=partially-billed" (Task-5-Kommentar zu
  // `quoteStatusWhere`) und den Zeilen-Chip (Phase 17c: ohne Obergrenze, beide Tabs immer) — `cache()` memoisiert ihn je Request, ein zweiter Aufruf innerhalb von
  // `quoteStatusTabCounts` unten kostet also keine zusaetzliche Abfrage.
  await applyCustomerComboFilter(org.id, rawFilter);
  const [index, comboCustomer, tags, projects] = await Promise.all([
    billingStateIndex(org.id),
    // Nur der gewaehlte Kunde (Anzeige); die Auswahl sucht serverseitig.
    loadComboCustomer(org.id, rawFilter),
    // Phase 13d, Task 4: Tag-Filteroptionen (FilterBar-Feld "tag").
    listTags(org.id),
    projectFilterOptions(org.id),
  ]);
  // Seiten-Wiring (Task 8, wie in Task 5 vorgesehen): "billed"/"partially-billed" sind kein
  // Beleg-Status — vor dem Aufruf von `listQuotes`/`quoteListHeadline` in `status: "all"` +
  // einen genuinen `ids`-Funktionsparameter (aus dem Index) uebersetzt, statt
  // `quoteStatusWhere` um einen zweiten Statusbegriff zu erweitern ODER `ids` dem
  // oeffentlich genutzten `quoteListFilterSchema` hinzuzufuegen (das waere ein neuer,
  // ungewollter Query-Parameter der `/api/v1/Quote`-/`/api/v1/OrderConfirmation`-Routen).
  const idsOpt: { ids?: string[] } = {};
  if (values.status === "billed" || values.status === "partially-billed") idsOpt.ids = await billingFilterIds(org.id, values.status);

  // Fix-Welle S6: `runListFilter` versucht `rawFilter` zuerst vollstaendig, entfernt bei
  // einem ZodError NUR die beanstandeten Schluessel (statt alle Filter zu verwerfen) und
  // erst als letzte Sicherung die volle Rueckstellung auf `{ includeArchived }`.
  const [result, tabCounts, headline] = await runListFilter<[QuoteListResult, Record<string, number | null>, QuoteListHeadline]>(
    rawFilter,
    (f) => {
      const listFilter: Record<string, unknown> = { ...f, includeArchived: showArchived };
      if (values.status === "billed" || values.status === "partially-billed") listFilter.status = "all";
      const tabFilter = { ...withoutStatus(f), includeArchived: showArchived };
      return Promise.all([listQuotes(org.id, listFilter, now, idsOpt), quoteStatusTabCounts(org.id, tabFilter, now), quoteListHeadline(org.id, listFilter, now, idsOpt)]);
    },
    { includeArchived: showArchived },
  );
  const rows = result.rows;
  // Phase 13d, Task 4: Tag-Chips der Zeilen — ein Bulk-Query fuer die ganze Seite (kein N+1).
  const tagsByDocId = await tagsForDocuments(org.id, "QUOTE", rows.map((r) => r.id));

  const statusTabValues = ["all", ...QuoteStatus.options, "billed", "partially-billed"] as const;
  const statusTabs: StatusTab[] = statusTabValues.map((value) => ({ value, label: STATUS_TAB_LABEL[value] ?? value, count: tabCounts[value] ?? null }));

  const fields: FilterField[] = [
    { type: "text", name: "q", label: "Suche", placeholder: "Nummer, Kunde…" },
    {
      type: "combo",
      name: "customerId",
      label: "Kunde",
      selected: comboCustomer,
    },
    {
      type: "select",
      name: "kind",
      label: "Art",
      options: Object.entries(KIND_LABEL).map(([value, label]) => ({ value, label })),
    },
    { type: "date", name: "from", label: "Von" },
    { type: "date", name: "to", label: "Bis" },
    // Phase 13d, Task 4: Tag-Filter — Aufloesung in listQuotes (docIdsForTag).
    { type: "select", name: "tag", label: "Tag", options: tags.map((t) => ({ value: t.id, label: t.name })) },
    ...projectField("projectId", projects),
  ];

  const menuOf = (d: QuoteListRow): ComponentProps<typeof RowActionsMenu> => {
    const isDraft = d.effectiveStatus === "DRAFT";
    // Nachtrag Punkt 1: convertedToInvoiceId/hasBilling an convertTargets, damit CONVERT im
    // Zeilenmenue erscheint — der alte "Lieferschein erzeugen"-Eintrag in RowActionsMenu ist
    // mit `!convert` bewacht, es entsteht kein Doppeleintrag.
    const billed = (index.states.get(d.id) ?? "NONE") !== "NONE";
    return {
      kind: "QUOTE",
      id: d.id,
      actions: availableActions({ kind: "QUOTE", type: d.kind, status: d.effectiveStatus, isDraft, hasEmailLog: d.hasEmailLog }),
      openHref: `/dokumente/${d.id}`,
      editHref: isDraft ? `/dokumente/${d.id}/bearbeiten` : undefined,
      pdfHref: `/api/documents/${d.id}/pdf`,
      emailDocType: d.kind as "ANGEBOT" | "AUFTRAGSBESTAETIGUNG" | "PROFORMA",
      hasEmailLog: d.hasEmailLog,
      duplicateRoute: `/api/documents/${d.id}/duplicate`,
      duplicateRedirect: "/dokumente/{id}",
      cancelRoute: `/api/documents/${d.id}/status`,
      cancelBody: { action: "CANCEL" },
      cancelInfo: { noun: KIND_LABEL[d.kind] ?? "Beleg", number: d.number, linkedInvoices: billed || d.convertedToInvoiceId !== null },
      convert: convertTargets({ kind: "QUOTE", type: d.kind, status: d.effectiveStatus, isDraft, convertedToInvoiceId: d.convertedToInvoiceId, hasBilling: billed }),
      documentActions: { type: "QUOTE", status: d.effectiveStatus, archived: d.archivedAt !== null },
      templateName: d.number ?? undefined,
    };
  };

  const previews = rows.map((d): DocumentPreviewItem => ({
    menu: menuOf(d),
    href: detailHref(d.id),
    title: `${KIND_LABEL[d.kind] ?? "Beleg"} ${d.number ?? "(Entwurf)"}`,
    customerName: d.customerName,
    status: d.effectiveStatus,
    amount: formatCents(d.grossTotalCents, d.currency),
    date: d.issueDate.toLocaleDateString("de-DE", { timeZone: "Europe/Berlin" }),
  }));
  const filtered = Object.entries(values).some(([k, v]) => k !== "offset" && v);

  const columns: DataColumn<QuoteListRow>[] = [
    {
      key: "number",
      header: "Nummer",
      mobile: "title",
      cell: (d) => {
        const rowTags = tagsByDocId.get(d.id) ?? [];
        return (
          <>
            <Link prefetch={false} href={detailHref(d.id)} className="whitespace-nowrap font-medium text-pen hover:underline">
              {d.number ?? "—"}
            </Link>
            {rowTags.length > 0 && (
              <span className="mt-1 block">
                <TagChips tags={rowTags} size="xs" />
              </span>
            )}
          </>
        );
      },
    },
    { key: "kind", header: "Art", mobile: "meta", wideOnly: "split", cell: (d) => <span className="text-ink-soft">{KIND_LABEL[d.kind] ?? d.kind}</span> },
    { key: "customer", header: "Kunde", mobile: "meta", cell: (d) => (
        <span className="inline-flex items-center gap-3">
          <Avatar name={d.customerName} className="size-8 max-md:hidden" />
          <span className={`${nameCellCls} text-ink`}>{d.customerName}</span>
        </span>
      ) },
    {
      key: "status",
      header: "Status",
      mobile: "meta",
      cell: (d) => {
        const billingState = index.states.get(d.id) ?? "NONE";
        return (
          <span className="inline-flex flex-wrap items-center gap-1.5">
            <StatusBadge status={d.effectiveStatus} />
            {d.kind !== "PROFORMA" && <BillingStateBadge state={billingState} />}
            {d.archivedAt && <span className="text-xs text-ink-muted">archiviert</span>}
          </span>
        );
      },
    },
    { key: "gross", header: isSmallBusiness ? "Betrag" : "Brutto", mobile: "amount", cell: (d) => <span className="font-medium">{formatCents(d.grossTotalCents, d.currency)}</span> },
    {
      key: "actions",
      header: "Aktionen",
      headerSrOnly: true,
      align: "right",
      mobile: "action",
      cell: (d) => <RowActionsMenu {...menuOf(d)} />,
    },
  ];

  return (
    <PageContainer width="wide">
    <div className="space-y-6">
      <PageHeader
        title={LIST_TITLE[values.kind ?? ""] ?? "Angebote & Aufträge"}
        subtitle={`${result.total} ${result.total === 1 ? "Beleg" : "Belege"}`}
        actions={
          <>
            <CsvLink href={"/api/exports/dokumente.csv" + (liste ? "?" + liste : "")} what="Dokumente" />
            <IfAllowed href="/dokumente/neu">
              <Link href="/dokumente/neu" className={buttonClass("primary")}>
                Neues Dokument
              </Link>
            </IfAllowed>
          </>
        }
      />
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-ink-muted">Angebote, Auftragsbestätigungen und Proforma-Rechnungen — keine Steuerbelege; jederzeit in eine Rechnung umwandelbar.</p>
        <Link href={showArchived ? "/dokumente" : "/dokumente?archiviert=1"} className="text-sm font-medium text-pen hover:underline">
          {showArchived ? "Archivierte ausblenden" : "Archivierte anzeigen"}
        </Link>
      </div>

      <StatusTabs basePath="/dokumente" searchParams={values} tabs={statusTabs} active={values.status ?? "all"} />

      <FilterBar basePath="/dokumente" fields={fields} values={values} />

      <DocumentSplit items={previews} initialOpen={previewOpen((await cookies()).get(PREVIEW_COOKIE)?.value)}>
      <div className="card p-2 sm:p-3">
        <DataTable
          split
          caption="Dokumente"
          rows={rows}
          rowKey={(d) => d.id}
          empty={
            filtered
              ? { text: "Kein Dokument passt zu dieser Auswahl.", action: { label: "Alle Dokumente zeigen", href: "/dokumente" } }
              : { text: "Keine Dokumente gefunden.", action: { label: "Erstes Angebot anlegen", href: "/dokumente/neu" } }
          }
          columns={columns}
        />
        {result.total > 0 && (
          <p className="border-t border-rule px-2 py-3 text-sm text-ink-muted">
            {headline.count} {headline.count === 1 ? "Beleg" : "Belege"}, zusammen <span className="tabular font-medium text-ink">{formatCents(headline.grossCents, headline.currency)}</span>
            {headline.mixedCurrency ? " (gemischte Währungen)" : ""}
          </p>
        )}
        <Pagination basePath="/dokumente" searchParams={values} total={result.total} limit={result.limit} offset={result.offset} />
      </div>
      </DocumentSplit>
    </div>
    </PageContainer>
  );
}
