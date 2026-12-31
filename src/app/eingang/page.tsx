import { IfAllowed } from "@/components/auth/RoleProvider";
import Link from "next/link";
import { redirect } from "next/navigation";
import { PageHeader } from "@/components/PageHeader";
import { getActiveOrg } from "@/lib/org";
import { dbInternal } from "@/lib/db";
import { berlinDateKey } from "@/lib/berlin-time";
import { countIncomingByStatus, countIncomingByValidationStatus, incomingSearchWhere, listIncomingInvoices } from "@/domain/incoming/list";
import { serializeIncomingHeader } from "@/api/serializers/incoming";
import { IncomingDropzone } from "@/components/incoming/IncomingDropzone";
import { IncomingList } from "@/components/incoming/IncomingList";
import { IncomingHandoverForm } from "@/components/incoming/IncomingHandoverForm";
import { accountingScope, bookingQueueStart } from "@/components/incoming/incoming-nav";
import { loadBookingChoices } from "@/components/incoming/incoming-accounting-core";
import { lastPaymentAccount, loadCategorySuggestions, loadListExtras } from "@/components/incoming/incoming-list-core";
import { RereadIncoming } from "@/components/incoming/RereadIncoming";
import { rereadState } from "@/domain/incoming/extract/reread";
import { AutoRefresh } from "@/components/incoming/AutoRefresh";
import { INCOMING_TABS, bookAllLabel, VALIDATION_FILTERS, parseDocTypeFilter, tabFilter, type IncomingTab, type ValidationFilter } from "@/components/incoming/incoming-ui";
import { incomingReportFilter } from "@/domain/incoming/report-filter";
import { searchParam } from "@/schemas/list-search";
import { asDocType } from "@/domain/incoming/doc-type";

export const dynamic = "force-dynamic";

const PAGE_SIZE = 50;

export default async function EingangPage({ searchParams }: { searchParams: Promise<{ tab?: string; pruefung?: string; page?: string; quelle?: string; belegtyp?: string; q?: string; kontakt?: string; scan?: string; kategorie?: string; von?: string; bis?: string }> }) {
  const { tab: rawTab, pruefung: rawPruefung, page: rawPage, quelle, belegtyp: rawBelegtyp, q: rawQ, kontakt: rawKontakt, scan, ...rawReport } = await searchParams;
  // Link aus den Benachrichtigungen des Postfach-Abrufs.
  if (quelle === "postfach") redirect("/eingang/postfach");
  const tab: IncomingTab = INCOMING_TABS.find((t) => t === rawTab) ?? "ALL";
  const pruefung: ValidationFilter | null = VALIDATION_FILTERS.find((v) => v === rawPruefung) ?? null;
  const belegtyp = parseDocTypeFilter(rawBelegtyp);
  const page = Math.max(1, Math.floor(Number(rawPage ?? "1")) || 1);
  const org = await getActiveOrg();
  const now = new Date();
  const today = berlinDateKey(now);
  const q = searchParam(rawQ);
  // Belege eines Lieferanten (Link von der Kontaktseite); eine unbekannte Id filtert nicht.
  const kontakt = rawKontakt ? await dbInternal.customer.findFirst({ where: { orgId: org.id, id: rawKontakt }, select: { id: true, name: true } }) : null;
  // Klick aus "Umsätze und Ausgaben": Belegdatum und Kategorie.
  const report = await incomingReportFilter(org.id, rawReport);
  const extra = { AND: [await incomingSearchWhere(org.id, q), ...(report ? [report.where] : []), ...(kontakt ? [{ supplierContactId: kontakt.id }] : [])] };
  const [data, counts, validationCounts, mailbox] = await Promise.all([
    listIncomingInvoices(
      org.id,
      {
        ...tabFilter(tab),
        ...(pruefung ? { validationStatus: pruefung } : {}),
        ...(belegtyp ? { docType: belegtyp } : {}),
        limit: PAGE_SIZE,
        offset: (page - 1) * PAGE_SIZE,
      },
      now,
      extra,
    ),
    countIncomingByStatus(org.id, now, extra),
    countIncomingByValidationStatus(org.id, extra),
    dbInternal.inboundMailboxSettings.findUnique({ where: { orgId: org.id }, select: { id: true } }),
  ]);
  const mailboxOpen = mailbox ? await dbInternal.inboundMailAttachment.count({ where: { orgId: org.id, status: "INBOX" } }) : null;
  const [scope, queue] = await Promise.all([accountingScope(org.id), bookingQueueStart(org.id)]);
  // Buchungsstand nur fuer die Zeilen dieser Seite; die Ausgabe der Schnittstelle bleibt unveraendert.
  const booked = new Set(
    scope ? (await dbInternal.incomingInvoice.findMany({ where: { orgId: org.id, id: { in: data.rows.map((r) => r.id) }, bookedEntryId: { not: null } }, select: { id: true } })).map((r) => r.id) : [],
  );
  const rows = data.rows.map((r) => ({
    ...serializeIncomingHeader(r),
    docType: asDocType(r.docType),
    booked: booked.has(r.id),
    accounting: scope && (scope.bookkeepingStart === null || r.receivedAt >= scope.bookkeepingStart) ? ("ON" as const) : ("OFF" as const),
  }));
  const inputs = rows.map((r) => ({ id: r.id, kind: r.kind, docType: r.docType, status: r.status, hasManual: r.manual !== null, duplicate: r.duplicateOfId !== null, booked: r.booked, accounting: r.accounting === "ON" }));
  const [extras, choices, lastAccount] = await Promise.all([
    loadListExtras(org.id, inputs),
    scope ? loadBookingChoices(org.id) : { categories: [], moneyAccounts: [] },
    scope ? lastPaymentAccount(org.id) : null,
  ]);
  // Nicht abwarten: Die Liste steht sofort da, die Kategorievorschlaege kommen nach.
  const suggestions = scope ? loadCategorySuggestions(org.id, inputs, extras) : undefined;
  const contactIds = [...new Set(rows.map((r) => r.supplierContactId).filter((v): v is string => v !== null))];
  const contacts =
    contactIds.length === 0 ? [] : await dbInternal.customer.findMany({ where: { orgId: org.id, id: { in: contactIds } }, select: { id: true, name: true } });
  const contactNames = Object.fromEntries(contacts.map((c) => [c.id, c.name]));
  const pageCount = Math.max(1, Math.ceil(data.total / PAGE_SIZE));

  return (
    <div className="space-y-6">
      <PageHeader
        title="Belege"
subtitle="Rechnungen und Quittungen ablegen und bearbeiten. Die Originaldatei bleibt unverändert und wird nie gelöscht."
      />
      <IncomingDropzone booking={scope !== null} scan={scan === "1"} />
      {queue ? (
        <IfAllowed>
          <Link href={queue.href} className="flex min-h-12 items-center justify-center gap-2 rounded-[var(--radius-card)] border border-pen/30 bg-pen-wash px-4 py-2 text-sm font-medium text-pen hover:border-pen sm:inline-flex">
            {bookAllLabel(queue.count)} <span aria-hidden="true">→</span>
          </Link>
        </IfAllowed>
      ) : null}
      {mailboxOpen !== null ? (
        <IfAllowed href="/eingang/postfach">
          <p className="text-sm">
            <Link href="/eingang/postfach" className="inline-flex min-h-10 items-center rounded-md border border-rule-strong px-3 py-1 font-medium text-ink-soft hover:bg-paper">
              Postfach ({mailboxOpen})
            </Link>
            <span className="ml-2 text-ink-muted">Anlagen aus dem Rechnungs-Postfach zur Sichtung</span>
          </p>
        </IfAllowed>
      ) : null}
      <RereadIncoming state={await rereadState(org.id)} />
      <AutoRefresh active={(validationCounts.PENDING ?? 0) > 0} />
      <IncomingList rows={rows.map((r) => ({ ...r, extras: extras.rows[r.id] }))} bulk={{ ...choices, today, lastAccount }} suggestions={suggestions} tab={tab} counts={counts} validationCounts={validationCounts} pruefung={pruefung} belegtyp={belegtyp} page={page} pageCount={pageCount} today={today} contactNames={contactNames} q={q} contact={kontakt} report={report} />
      <IncomingHandoverForm defaultFrom={`${today.slice(0, 8)}01`} defaultTo={today} />
    </div>
  );
}
