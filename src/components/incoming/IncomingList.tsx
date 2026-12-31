import Link from "next/link";
import type { serializeIncomingHeader } from "@/api/serializers/incoming";
import { buttonClass } from "@/components/ui/Button";
import { ListSelectionProvider, SelectionCheckbox } from "@/components/list/ListSelection";
import { listHref } from "@/lib/list-query";
import { LIST_SEARCH_MAX } from "@/schemas/list-search";
import { IncomingBulkBar, type BulkOptions } from "./IncomingBulkBar";
import { RowPaid } from "./IncomingPaidForm";
import type { CategorySuggestions, ListRowExtras } from "./incoming-list-core";
import { RowCategorySuggestion, SuggestedChip } from "./RowCategory";
import {
  INCOMING_TABS,
  TAB_LABELS,
  VALIDATION_FILTERS,
  DOC_TYPE_OPTIONS,
  docTypeText,
  formatIncomingMoney,
  formatIsoDay,
  formatLabel,
  formatReceivedAt,
  isOverdue,
  nextStep,
  statusLabel,
  tabCount,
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
  /** Auswahllisten fuer Mehrfachauswahl und „Als bezahlt“; ohne sie gibt es beides nicht. */
  bulk?: BulkOptions;
  /** Kategorievorschlaege, die nach der Liste ankommen. */
  suggestions?: Promise<CategorySuggestions>;
}

interface Filters {
  tab: IncomingTab;
  pruefung: ValidationFilter | null;
  belegtyp: DocTypeValue | null;
  q: string;
  contactId: string | undefined;
  report: Record<string, string>;
}

function href(f: Filters, page?: number): string {
  return listHref("/eingang", {
    tab: f.tab === "ALL" ? undefined : f.tab,
    pruefung: f.pruefung ?? undefined,
    belegtyp: f.belegtyp ?? undefined,
    q: f.q,
    kontakt: f.contactId,
    ...f.report,
    page: page && page > 1 ? String(page) : undefined,
  });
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

/** Liste der Belege mit Reitern nach Bearbeitungsstatus und Filter nach Prüfstatus. Texte aus Dateien erscheinen nur als Text. */
export function IncomingList({ rows, tab, counts, validationCounts, pruefung, belegtyp = null, page, pageCount, today, contactNames, q = "", contact = null, report = null, bulk, suggestions }: Props) {
  const filters: Filters = { tab, pruefung, belegtyp, q, contactId: contact?.id, report: report?.params ?? {} };
  const filtered = q !== "" || contact !== null || report !== null || pruefung !== null || belegtyp !== null;
  return (
    <div className="space-y-4">
      <nav aria-label="Bearbeitungsstatus" className="-mx-4 flex gap-2 overflow-x-auto px-4 pb-1 text-sm sm:mx-0 sm:flex-wrap sm:px-0 sm:pb-0">
        {INCOMING_TABS.map((t) => (
          <Link
            key={t}
            href={href({ ...filters, tab: t })}
            aria-current={t === tab ? "page" : undefined}
            className={`inline-flex min-h-10 shrink-0 items-center rounded-md border px-3 py-1 sm:min-h-0 ${t === tab ? "border-pen bg-pen/10 font-medium text-ink" : "border-rule text-ink-soft hover:bg-paper"}`}
          >
            {TAB_LABELS[t]} ({tabCount(t, counts)})
          </Link>
        ))}
      </nav>

      <form method="get" action="/eingang" className="flex flex-wrap items-center gap-2 text-sm">
        {tab !== "ALL" ? <input type="hidden" name="tab" value={tab} /> : null}
        {contact ? <input type="hidden" name="kontakt" value={contact.id} /> : null}
        {Object.entries(report?.params ?? {}).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
        <input
          key={q}
          type="search"
          name="q"
          defaultValue={q}
          maxLength={LIST_SEARCH_MAX}
          aria-label="Suche"
          placeholder="Suche nach Lieferant, Nummer, Dateiname…"
          className="min-w-0 flex-1 rounded-md border border-rule-strong px-3 py-2 text-sm focus:border-pen sm:w-80 sm:max-w-sm sm:flex-none"
        />
        {/* Am Handy klappen die Filter erst auf Wunsch auf (ohne Skript); ein gesetzter Filter bleibt sichtbar. */}
        <input type="checkbox" id="eingang-filter" defaultChecked={pruefung !== null || belegtyp !== null} className="peer sr-only sm:hidden" />
        <label htmlFor="eingang-filter" className="inline-flex min-h-10 cursor-pointer items-center rounded-md border border-rule-strong px-3 text-ink-soft peer-checked:bg-well peer-focus-visible:outline-2 peer-focus-visible:outline-focus sm:hidden">
          Filter
        </label>
        <div className="hidden w-full grid-cols-1 gap-2 peer-checked:grid sm:contents!">
          <label className="flex items-center gap-2">
            <span className="w-20 text-ink-soft sm:w-auto">Prüfung</span>
            <select name="pruefung" defaultValue={pruefung ?? ""} className="min-w-0 flex-1 rounded-md border border-rule-strong bg-sheet px-2 py-1.5 text-sm sm:flex-none">
              <option value="">Alle</option>
              {VALIDATION_FILTERS.map((v) => (
                <option key={v} value={v}>
                  {validationLabel(v)} ({validationCounts[v] ?? 0})
                </option>
              ))}
            </select>
          </label>
          <label className="flex items-center gap-2">
            <span className="w-20 text-ink-soft sm:w-auto">Belegtyp</span>
            <select name="belegtyp" defaultValue={belegtyp ?? ""} className="min-w-0 flex-1 rounded-md border border-rule-strong bg-sheet px-2 py-1.5 text-sm sm:flex-none">
              <option value="">Alle</option>
              {DOC_TYPE_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
          </label>
        </div>
        <button type="submit" className="min-h-10 rounded-md border border-rule-strong px-3 py-1.5 text-sm text-ink-soft hover:bg-paper sm:min-h-0">
          Suchen
        </button>
        {filtered ? (
          <Link href={href({ tab, pruefung: null, belegtyp: null, q: "", contactId: undefined, report: {} })} className="text-ink-muted hover:text-ink">
            Filter zurücksetzen
          </Link>
        ) : null}
      </form>

      {contact ? (
        <p className="text-sm text-ink-soft">
          Nur Belege des Lieferanten <span className="font-medium text-ink">{contact.name}</span>.
        </p>
      ) : null}

      {report ? <p className="text-sm text-ink-soft">{report.label}</p> : null}

      {rows.length === 0 ? (
        <p className="rounded-md border border-rule bg-paper px-3 py-6 text-center text-sm text-ink-muted">Keine Belege in dieser Ansicht.</p>
      ) : (
        <ListSelectionProvider selectableIds={bulk ? rows.filter((r) => r.status !== "REJECTED" && !paidUp(r)).map((r) => r.id) : []}>
          <ul className="space-y-2">
            {rows.map((r) => {
              const supplier = supplierOf(r, contactNames);
              const overdue = isOverdue(r.status, r.dueAt, today);
              const guess = r.extras?.suggested ?? null;
              const savedAmount = r.payableCents ?? r.grossCents ?? r.manual?.grossCents ?? null;
              const amount = savedAmount ?? guess?.grossCents ?? null;
              const number = r.number ?? r.manual?.number ?? guess?.number ?? null;
              const openCents = r.extras?.openCents ?? null;
              const docType = r.docType ?? "INVOICE";
              const step = nextStep({
                status: r.status,
                docType,
                validationStatus: r.validationStatus,
                duplicate: r.duplicateOfId !== null,
                hasAmount: savedAmount !== null,
                suggested: guess?.grossCents != null,
                accounting: r.accounting ?? "OFF",
                booked: r.booked ?? false,
              });
              const name = supplier.name ?? guess?.supplierName ?? "Lieferant unbekannt";
              // Bezahlen direkt an der Zeile: gebucht und offen oder, ohne Buchhaltung, noch nicht vermerkt.
              const payable = bulk !== undefined && (r.accounting === "ON" ? openCents !== null : r.status !== "PAID" && r.status !== "REJECTED" && savedAmount !== null);
              return (
                <li key={r.id} className="rounded-[var(--radius-card)] border border-rule bg-sheet p-3 text-sm sm:p-4">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <label className="mr-2 inline-flex cursor-pointer p-1 align-middle empty:hidden">
                        <SelectionCheckbox id={r.id} label={`${name} auswählen`} />
                      </label>
                      <Link href={`/eingang/${r.id}`} className="font-medium text-ink underline [overflow-wrap:anywhere]">
                        {name}
                      </Link>
                      {supplier.manual ? <span className="ml-2 text-xs text-ink-muted">(von Hand)</span> : guess ? <SuggestedChip /> : null}
                      {/* Ohne Nummer hilft der Dateiname beim Wiedererkennen. */}
                      <p className="text-ink-soft [overflow-wrap:anywhere]">{number !== null ? `Nummer: ${number}` : r.originalFileName}</p>
                      {r.extras?.category ? (
                        <p className="text-ink-soft [overflow-wrap:anywhere]">{r.extras.category}</p>
                      ) : suggestions && !step.done ? (
                        <RowCategorySuggestion id={r.id} suggestions={suggestions} />
                      ) : null}
                    </div>
                    <div className="shrink-0 text-right">
                      <p className="font-medium whitespace-nowrap text-ink tabular-nums">{amount === null ? "Betrag fehlt" : formatIncomingMoney(amount, r.currency ?? r.manual?.currency ?? guess?.currency ?? null)}</p>
                      {openCents !== null ? <p className="whitespace-nowrap text-ink-muted tabular-nums">offen {formatIncomingMoney(openCents, "EUR")}</p> : null}
                      {r.dueAt ? (
                        <p className="text-ink-muted">
                          fällig {formatIsoDay(r.dueAt)}
                          {overdue ? <span className="ml-1 rounded bg-red-100 px-1.5 py-0.5 text-xs font-medium text-red-900">überfällig</span> : null}
                        </p>
                      ) : null}
                    </div>
                  </div>
                  <div className="mt-2 flex items-end justify-between gap-3">
                    <div className="flex min-w-0 flex-wrap gap-x-4 gap-y-1 text-xs text-ink-muted">
                      <span className="font-medium text-ink-soft">{statusLabel(r.status)}</span>
                      <span>{docTypeText(docType)}</span>
                      <span>Eingang {formatReceivedAt(r.receivedAt)}</span>
                      <span className="hidden min-w-0 max-w-full [overflow-wrap:anywhere] sm:inline">{formatLabel(r)}</span>
                      <span className="hidden sm:inline">Prüfung: {validationLabel(r.validationStatus)}</span>
                      {r.duplicateOfId ? (
                        <Link href={`/eingang/${r.duplicateOfId}`} className="text-seal underline">
                          Mögliche Dublette
                        </Link>
                      ) : null}
                    </div>
                    <div className="flex shrink-0 flex-wrap items-center justify-end gap-2">
                      {payable && bulk ? <RowPaid id={r.id} label={name} today={today} accounts={r.accounting === "ON" ? bulk.moneyAccounts : []} lastAccount={bulk.lastAccount} /> : null}
                      {step.done ? (
                        <span className="shrink-0 text-ink-muted">{r.booked && r.extras && openCents === null ? "Gebucht und bezahlt" : step.text}</span>
                      ) : (
                        <Link href={`/eingang/${r.id}`} aria-label={`${step.text}: ${name}`} className={`${buttonClass("secondary")} min-h-11 shrink-0 sm:min-h-0`}>
                          {step.text}
                        </Link>
                      )}
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
          {bulk ? <IncomingBulkBar options={bulk} /> : null}
        </ListSelectionProvider>
      )}

      {pageCount > 1 && (
        <nav aria-label="Seiten" className="flex items-center justify-between text-sm">
          {page > 1 ? <Link href={href(filters, page - 1)} className="underline">← Vorherige</Link> : <span />}
          <span className="text-ink-muted">
            Seite {page} von {pageCount}
          </span>
          {page < pageCount ? <Link href={href(filters, page + 1)} className="underline">Nächste →</Link> : <span />}
        </nav>
      )}
    </div>
  );
}
