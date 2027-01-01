import { Avatar } from "@/components/ui/Avatar";
import { projectField } from "@/components/project/project-ui";
import type { ProjectOption } from "@/domain/project/label";
import { costCenterField } from "@/components/cost-center/cost-center-ui";
import type { CostCenterOption } from "@/domain/cost-center/manage";
import { AllowedLink } from "@/components/auth/AllowedLink";
import type { serializeIncomingHeader } from "@/api/serializers/incoming";
import { IfAllowed } from "@/components/auth/RoleProvider";
import { FilterBar, type FilterField } from "@/components/list/FilterBar";
import { ListSelectionProvider, SelectionCheckbox } from "@/components/list/ListSelection";
import { StatusTabs } from "@/components/list/StatusTabs";
import { buttonClass } from "@/components/ui/Button";
import { DataTable, type DataColumn } from "@/components/ui/DataTable";
import { WITHOUT_CATEGORY } from "@/lib/incoming-category";
import { listHref } from "@/lib/list-query";
import { relativeDueLabel, shortDue, type RelativeDue } from "@/lib/relative-date";
import { IncomingBulkBar, type BulkOptions } from "./IncomingBulkBar";
import { RowPaid } from "./IncomingPaidForm";
import { IncomingSplit } from "./IncomingSplit";
import type { CategorySuggestions, ListRowExtras } from "./incoming-list-core";
import { RowCategorySuggestion, SuggestedChip } from "./RowCategory";
import {
  bookingTabCounts,
  visibleTabs,
  TAB_LABELS,
  VALIDATION_FILTERS,
  DOC_TYPE_OPTIONS,
  docTypeText,
  formatIncomingMoney,
  formatIsoDay,
  formatLabel,
  formatReceivedAt,
  nextStep,
  statusLabel,
  validationLabel,
  type DocTypeValue,
  type IncomingTab,
  type ValidationFilter,
} from "./incoming-ui";

/** Zeile der Liste: Kopfdaten plus Belegtyp, Buchungsstand und ob der Beleg in die Buchhaltung gehoert. */
export type IncomingRowView = ReturnType<typeof serializeIncomingHeader> & { docType?: string; booked?: boolean; accounting?: "ON" | "OFF"; extras?: ListRowExtras };

interface Props {
  rows: IncomingRowView[];
  tab: IncomingTab;
  /** Anzahl je Bearbeitungsstatus plus DUE_SOON. */
  counts: Record<string, number>;
  /** Anzahl je Prüfstatus (für die Auswahl). */
  /** Nur mit Buchhaltung: dieselbe Zaehlung, aber nur die gebuchten Belege. */
  bookedCounts?: Record<string, number> | null;
  validationCounts: Record<string, number>;
  pruefung: ValidationFilter | null;
  /** Filter nach Belegtyp. */
  belegtyp?: DocTypeValue | null;
  page: number;
  pageCount: number;
  /** Heutiger Berliner Kalendertag (YYYY-MM-DD) für die Markierung "überfällig". */
  today: string;
  /** Namen zugeordneter Kontakte je Kontakt-Id. */
  contactNames?: Record<string, string>;
  /** Suchtext ("" = keine Suche). */
  q?: string;
  /** Nur Belege dieses Lieferanten (Kontakt). */
  contact?: { id: string; name: string } | null;
  /** Kategorie und Zeitraum aus einer Auswertung: `params` bleiben in allen Links, `label` sagt, was gefiltert ist. */
  report?: { params: Record<string, string>; label: string } | null;
  /** Auswahl des Filters nach Kostenstelle; leer = kein Filter. */
  costCenters?: readonly CostCenterOption[];
  /** Auswahl des Filters nach Projekt; leer = kein Filter. */
  projects?: readonly ProjectOption[];
  /** Auswahllisten fuer Mehrfachauswahl und „Als bezahlt“; ohne sie gibt es beides nicht. */
  bulk?: BulkOptions;
  /** Kategorievorschlaege, die nach der Liste ankommen. */
  suggestions?: Promise<CategorySuggestions>;
  /** Vorschau rechts (ab 1280 px) offen, aus dem Cookie. */
  preview?: boolean;
}

/** Lieferant der Zeile: Datei, sonst Kopfdaten von Hand (gekennzeichnet), sonst zugeordneter Kontakt. */
export function supplierOf(r: IncomingRowView, contactNames: Record<string, string> = {}): { name: string | null; manual: boolean } {
  if (r.supplierName) return { name: r.supplierName, manual: false };
  if (r.manual?.supplierName) return { name: r.manual.supplierName, manual: true };
  const c = r.supplierContactId ? contactNames[r.supplierContactId] : undefined;
  return { name: c ?? null, manual: false };
}

/** Nichts mehr zu tun: gebucht und bezahlt bzw. als bezahlt vermerkt. */
const paidUp = (r: IncomingRowView): boolean => (r.booked ? (r.extras?.openCents ?? null) === null : r.accounting !== "ON" && r.status === "PAID");

/** Alles, was Zeile, Karte und Vorschau zeigen, einmal je Beleg ausgerechnet. */
interface RowView {
  r: IncomingRowView;
  name: string;
  manual: boolean;
  suggested: boolean;
  number: string | null;
  amount: string;
  open: string | null;
  date: string;
  due: RelativeDue | null;
  state: string;
  step: string | null;
  payable: boolean;
}

function viewOf(r: IncomingRowView, contactNames: Record<string, string> | undefined, now: Date, canPay: boolean): RowView {
  const supplier = supplierOf(r, contactNames);
  const guess = r.extras?.suggested ?? null;
  const savedAmount = r.payableCents ?? r.grossCents ?? r.manual?.grossCents ?? null;
  const amount = savedAmount ?? guess?.grossCents ?? null;
  const openCents = r.extras?.openCents ?? null;
  const step = nextStep({
    status: r.status,
    docType: r.docType ?? "INVOICE",
    validationStatus: r.validationStatus,
    duplicate: r.duplicateOfId !== null,
    hasAmount: savedAmount !== null,
    suggested: guess?.grossCents != null,
    accounting: r.accounting ?? "OFF",
    booked: r.booked ?? false,
  });
  const issued = r.issueDate ?? r.manual?.issueDate ?? null;
  return {
    r,
    name: supplier.name ?? guess?.supplierName ?? "Lieferant unbekannt",
    manual: supplier.manual,
    suggested: guess !== null && supplier.name === null,
    number: r.number ?? r.manual?.number ?? guess?.number ?? null,
    amount: amount === null ? "Betrag fehlt" : formatIncomingMoney(amount, r.currency ?? r.manual?.currency ?? guess?.currency ?? null),
    open: openCents === null ? null : formatIncomingMoney(openCents, "EUR"),
    date: issued !== null ? formatIsoDay(issued) : `${formatReceivedAt(r.receivedAt).split(",")[0]} (Eingang)`,
    due: r.dueAt === null || paidUp(r) || r.status === "PAID" || r.status === "REJECTED" ? null : relativeDueLabel(new Date(`${r.dueAt}T00:00:00Z`), now),
    state: step.done ? (r.booked && r.extras && openCents === null ? "Gebucht und bezahlt" : step.text) : statusLabel(r.status),
    step: step.done ? null : step.text,
    // Bezahlen direkt an der Zeile: gebucht und offen oder, ohne Buchhaltung, noch nicht vermerkt.
    payable: canPay && (r.accounting === "ON" ? openCents !== null : r.status !== "PAID" && r.status !== "REJECTED" && savedAmount !== null),
  };
}

function columnsOf(bulk: BulkOptions | undefined, suggestions: Promise<CategorySuggestions> | undefined): DataColumn<RowView>[] {
  const category = (v: RowView) =>
    v.r.extras?.category ? <span className="inline-block max-w-44 break-words text-ink-soft">{v.r.extras.category}</span> : suggestions && v.step !== null ? <RowCategorySuggestion id={v.r.id} suggestions={suggestions} /> : null;
  return [
    {
      key: "select",
      header: "Auswahl",
      headerSrOnly: true,
      mobile: "select",
      cell: (v) => (
        <label className="inline-flex cursor-pointer p-1 align-middle empty:hidden">
          <SelectionCheckbox id={v.r.id} label={`${v.name} auswählen`} />
        </label>
      ),
    },
    {
      key: "supplier",
      header: "Lieferant",
      mobile: "title",
      cell: (v) => (
        <span className="flex min-w-40 items-center gap-3">
          <Avatar name={v.name} className="size-9 max-md:hidden" />
          <span className="block min-w-0">
          <AllowedLink prefetch={false} href={`/eingang/${v.r.id}`} className="font-medium text-pen hover:underline [overflow-wrap:anywhere]">
            {v.name}
          </AllowedLink>
          {v.manual ? <span className="ml-2 text-xs font-normal text-ink-muted">(von Hand)</span> : v.suggested ? <SuggestedChip /> : null}
          {/* Ohne Nummer hilft der Dateiname beim Wiedererkennen. */}
          <span className="block text-[0.8125rem] font-normal text-ink-muted [overflow-wrap:anywhere]">{v.number !== null ? `Nummer: ${v.number}` : v.r.originalFileName}</span>
          {v.r.duplicateOfId ? (
            <AllowedLink prefetch={false} href={`/eingang/${v.r.duplicateOfId}`} className="block text-[0.8125rem] font-normal text-seal underline">
              Mögliche Dublette
            </AllowedLink>
          ) : null}
          </span>
        </span>
      ),
    },
    { key: "category", header: "Kategorie", mobile: "meta", wideOnly: "split", cell: category },
    {
      key: "date",
      header: "Datum",
      mobile: "meta",
      wideOnly: "split",
      cell: (v) => (
        <span title={`Eingang ${formatReceivedAt(v.r.receivedAt)}`} className="text-ink-soft">
          {v.date}
        </span>
      ),
    },
    {
      key: "due",
      header: "Fällig",
      mobile: "meta",
      cell: (v) => (
        <>
          {v.due ? (
            <span title={`Fällig am ${formatIsoDay(v.r.dueAt)}`} className={`whitespace-nowrap ${v.due.overdue ? "font-medium text-stamp" : "text-ink-soft"}`}>
              {shortDue(v.due)}
            </span>
          ) : (
            <span className="hidden text-ink-soft @min-[66rem]:inline">—</span>
          )}
          {/* Schmale Liste ohne Statusspalte: der Status steht hier. */}
          <span className="block text-[0.8125rem] text-ink-muted @min-[66rem]:hidden">{v.state}</span>
        </>
      ),
      mobileCell: (v) => (v.due ? <span className={v.due.overdue ? "font-medium text-stamp" : undefined}>{v.due.text}</span> : null),
    },
    { key: "status", header: "Status", mobile: "meta", wideOnly: true, cell: (v) => <span className={v.step === null ? "text-ledger" : "text-ink-soft"}>{v.state}</span> },
    {
      key: "amount",
      header: "Betrag",
      mobile: "amount",
      cell: (v) => (
        <>
          <span className={v.amount === "Betrag fehlt" ? "text-ink-muted" : "font-medium text-ink"}>{v.amount}</span>
          {v.open !== null && v.open !== v.amount ? <span className="block text-[0.8125rem] font-normal text-ink-muted">offen {v.open}</span> : null}
        </>
      ),
    },
    {
      key: "action",
      header: "Nächster Schritt",
      headerSrOnly: true,
      align: "right",
      mobile: "action",
      cell: (v) => (
        <IfAllowed>
          {v.step !== null ? (
            <AllowedLink hide prefetch={false} href={`/eingang/${v.r.id}`} aria-label={`${v.step}: ${v.name}`} className={`${buttonClass("secondary", "sm")} min-h-11 whitespace-nowrap md:min-h-8`}>
              {v.step}
            </AllowedLink>
          ) : v.payable && bulk ? (
            <RowPaid id={v.r.id} label={v.name} today={bulk.today} accounts={v.r.accounting === "ON" ? bulk.moneyAccounts : []} lastAccount={bulk.lastAccount} size="sm" />
          ) : null}
        </IfAllowed>
      ),
    },
  ];
}

/** Liste der Belege mit Reitern nach Bearbeitungsstatus, Filtern und Vorschau. Texte aus Dateien erscheinen nur als Text. */
export function IncomingList({ rows, tab, counts, bookedCounts = null, validationCounts, pruefung, belegtyp = null, page, pageCount, today, contactNames, q = "", contact = null, report = null, costCenters = [], projects = [], bulk, suggestions, preview = true }: Props) {
  const values: Record<string, string | undefined> = {
    tab: tab === "ALL" ? undefined : tab,
    kontakt: contact?.id,
    q,
    belegtyp: belegtyp ?? undefined,
    pruefung: pruefung ?? undefined,
    kategorie: report?.params.kategorie,
    kostenstelle: report?.params.kostenstelle,
    projekt: report?.params.projekt,
    von: report?.params.von,
    bis: report?.params.bis,
  };
  const filtered = Object.values(values).some(Boolean);
  const pageHref = (n: number) => listHref("/eingang", { ...values, page: n > 1 ? String(n) : undefined });
  const now = new Date(`${today}T12:00:00Z`);
  const views = rows.map((r) => viewOf(r, contactNames, now, bulk !== undefined));
  const categories = bulk?.categories ?? [];
  const validationField: FilterField = { type: "select", name: "pruefung", label: "Prüfung der E-Rechnung", options: VALIDATION_FILTERS.map((v) => ({ value: v, label: `${validationLabel(v)} (${validationCounts[v] ?? 0})` })) };
  const fields: FilterField[] = [
    { type: "text", name: "q", label: "Suche", placeholder: "Lieferant, Nummer, Dateiname…" },
    { type: "select", name: "belegtyp", label: "Belegtyp", options: DOC_TYPE_OPTIONS.map((o) => ({ value: o.value, label: o.label })) },
    ...(categories.length > 0
      ? [{ type: "select" as const, name: "kategorie", label: "Kategorie", options: [...categories.map((c) => ({ value: c.key, label: c.name })), { value: WITHOUT_CATEGORY, label: "ohne Kategorie" }] }, validationField]
      : [validationField]),
    ...projectField("projekt", projects),
    ...costCenterField("kostenstelle", costCenters),
    { type: "date", name: "von", label: "Belegdatum von" },
    { type: "date", name: "bis", label: "Belegdatum bis" },
  ];
  return (
    <div className="space-y-4">
      <StatusTabs basePath="/eingang" searchParams={values} param="tab" allValue="ALL" active={tab} tabs={visibleTabs(bookedCounts !== null).map((t) => ({ value: t, label: TAB_LABELS[t], count: bookingTabCounts(t, counts, bookedCounts) }))} />

      {/* Neu aufbauen, wenn die Kategorie ueber die Summenzeile gewaehlt wurde: Die Leiste merkt sich ihre Felder. */}
      <FilterBar key={values.kategorie ?? ""} basePath="/eingang" fields={fields} values={values} />

      {contact ? (
        <p className="text-sm text-ink-soft">
          Nur Belege des Lieferanten <span className="font-medium text-ink">{contact.name}</span>.{" "}
          <AllowedLink href={listHref("/eingang", { ...values, kontakt: undefined })} className="text-pen hover:underline">
            Alle Lieferanten zeigen
          </AllowedLink>
        </p>
      ) : null}

      {report ? <p className="text-sm text-ink-soft">{report.label}</p> : null}

      <ListSelectionProvider selectableIds={bulk ? rows.filter((r) => r.status !== "REJECTED" && !paidUp(r)).map((r) => r.id) : []}>
        <IncomingSplit
          initialOpen={preview}
          bulk={bulk}
          suggestions={suggestions}
          items={views.map((v) => ({
            id: v.r.id,
            name: v.name,
            reference: v.number !== null ? `Nummer ${v.number}` : v.r.originalFileName,
            amount: v.amount,
            open: v.open,
            category: v.r.extras?.category ?? null,
            suggest: v.step !== null,
            date: v.date,
            due: v.due ? { text: shortDue(v.due), date: formatIsoDay(v.r.dueAt), overdue: v.due.overdue } : null,
            state: v.state,
            docType: docTypeText(v.r.docType ?? "INVOICE"),
            format: formatLabel(v.r),
            validation: validationLabel(v.r.validationStatus),
            received: formatReceivedAt(v.r.receivedAt),
            duplicateOfId: v.r.duplicateOfId,
            step: v.step,
            payable: v.payable,
            accounting: v.r.accounting === "ON",
            mime: v.r.originalMime,
            fileName: v.r.originalFileName,
          }))}
        >
          <div className="card p-2 sm:p-3">
            <DataTable
              split
              caption="Belege"
              rows={views}
              rowKey={(v) => v.r.id}
              columns={columnsOf(bulk, suggestions)}
              empty={filtered ? { text: "Keine Belege in dieser Ansicht.", action: { label: "Alle Belege zeigen", href: "/eingang" } } : { text: "Noch keine Belege. Lade oben eine Datei hoch oder scanne den ersten Beleg." }}
            />
          </div>
          {bulk && rows.length > 0 ? (
            <IfAllowed>
              <IncomingBulkBar options={bulk} />
            </IfAllowed>
          ) : null}
        </IncomingSplit>
      </ListSelectionProvider>

      {pageCount > 1 && (
        <nav aria-label="Seiten" className="flex items-center justify-between text-sm">
          {page > 1 ? <AllowedLink href={pageHref(page - 1)} className="underline">← Vorherige</AllowedLink> : <span />}
          <span className="text-ink-muted">
            Seite {page} von {pageCount}
          </span>
          {page < pageCount ? <AllowedLink href={pageHref(page + 1)} className="underline">Nächste →</AllowedLink> : <span />}
        </nav>
      )}
    </div>
  );
}
