import { IfAllowed } from "@/components/auth/RoleProvider";
import { AllowedLink } from "@/components/auth/AllowedLink";
import { buttonClass } from "@/components/ui/Button";
import { redirect } from "next/navigation";
import { cookies } from "next/headers";
import { PageContainer } from "@/components/PageContainer";
import { CategoryTotals } from "@/components/incoming/CategoryTotals";
import { bookedCategoryTotals } from "@/domain/incoming/category-totals";
import { previewOpen, PREVIEW_COOKIE } from "@/lib/view-prefs";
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
import { bookAllLabel, VALIDATION_FILTERS, parseDocTypeFilter, tabBooking, tabFilter, visibleTabs, type IncomingTab, type ValidationFilter } from "@/components/incoming/incoming-ui";
import { projectFilterOptions } from "@/domain/project/manage";
import { costCenterFilterOptions } from "@/domain/cost-center/manage";
import { incomingReportFilter } from "@/domain/incoming/report-filter";
import { searchParam } from "@/schemas/list-search";
import { asDocType } from "@/domain/incoming/doc-type";

export const dynamic = "force-dynamic";

const PAGE_SIZE = 50;

export default async function EingangPage({ searchParams }: { searchParams: Promise<{ tab?: string; pruefung?: string; page?: string; quelle?: string; belegtyp?: string; q?: string; kontakt?: string; scan?: string; kategorie?: string; kostenstelle?: string; projekt?: string; von?: string; bis?: string }> }) {
  const { tab: rawTab, pruefung: rawPruefung, page: rawPage, quelle, belegtyp: rawBelegtyp, q: rawQ, kontakt: rawKontakt, scan, ...rawReport } = await searchParams;
  // Link aus den Benachrichtigungen des Postfach-Abrufs.
  if (quelle === "postfach") redirect("/eingang/postfach");
  const org = await getActiveOrg();
  const scope = await accountingScope(org.id);
  const tab: IncomingTab = visibleTabs(scope !== null).find((t) => t === rawTab) ?? "ALL";
  const pruefung: ValidationFilter | null = VALIDATION_FILTERS.find((v) => v === rawPruefung) ?? null;
  const belegtyp = parseDocTypeFilter(rawBelegtyp);
  const page = Math.max(1, Math.floor(Number(rawPage ?? "1")) || 1);
  const now = new Date();
  const today = berlinDateKey(now);
  const q = searchParam(rawQ);
  // Belege eines Lieferanten (Link von der Kontaktseite); eine unbekannte Id filtert nicht.
  const kontakt = rawKontakt ? await dbInternal.customer.findFirst({ where: { orgId: org.id, id: rawKontakt }, select: { id: true, name: true } }) : null;
  // Klick aus "Umsätze und Ausgaben": Belegdatum und Kategorie.
  const report = await incomingReportFilter(org.id, rawReport);
  const common = [await incomingSearchWhere(org.id, q), ...(kontakt ? [{ supplierContactId: kontakt.id }] : [])];
  const extra = { AND: [...common, ...(report ? [report.where] : [])] };
  const booking = tabBooking(tab, scope !== null);
  const [data, counts, bookedCounts, validationCounts, mailbox] = await Promise.all([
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
      booking ? { AND: [extra, booking] } : extra,
    ),
    countIncomingByStatus(org.id, now, extra),
    scope ? countIncomingByStatus(org.id, now, { AND: [extra, { bookedEntryId: { not: null } }] }) : null,
    countIncomingByValidationStatus(org.id, extra),
    dbInternal.inboundMailboxSettings.findUnique({ where: { orgId: org.id }, select: { id: true } }),
  ]);
  const mailboxOpen = mailbox ? await dbInternal.inboundMailAttachment.count({ where: { orgId: org.id, status: "INBOX" } }) : null;
  const queue = await bookingQueueStart(org.id);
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
  // Alle Kategorien des Zeitraums, auch wenn die Liste gerade nur eine davon zeigt.
  const period = report?.params.kategorie ? await incomingReportFilter(org.id, { kostenstelle: rawReport.kostenstelle, projekt: rawReport.projekt, von: rawReport.von, bis: rawReport.bis }) : report;
  const totals = scope ? await bookedCategoryTotals(org.id, { AND: [...common, ...(period ? [period.where] : [])] }) : [];
  const contactIds = [...new Set(rows.map((r) => r.supplierContactId).filter((v): v is string => v !== null))];
  const contacts =
    contactIds.length === 0 ? [] : await dbInternal.customer.findMany({ where: { orgId: org.id, id: { in: contactIds } }, select: { id: true, name: true } });
  const contactNames = Object.fromEntries(contacts.map((c) => [c.id, c.name]));
  const pageCount = Math.max(1, Math.ceil(data.total / PAGE_SIZE));

  return (
    <PageContainer width="wide">
    <div className="space-y-4">
      <IncomingDropzone booking={scope !== null} scan={scan === "1"} />
      <div className="flex flex-wrap items-center gap-3 empty:hidden">
      {queue ? (
        <IfAllowed>
          <AllowedLink hide href={queue.href} className={`${buttonClass("tonal")} max-sm:w-full`}>
            {bookAllLabel(queue.count)} <span aria-hidden="true">→</span>
          </AllowedLink>
        </IfAllowed>
      ) : null}
      {mailboxOpen !== null ? (
        <IfAllowed href="/eingang/postfach">
          <p className="text-sm">
            <AllowedLink hide href="/eingang/postfach" className={buttonClass("secondary")}>
              Postfach ({mailboxOpen})
            </AllowedLink>
            <span className="ml-2 text-ink-muted">Anlagen aus dem Rechnungs-Postfach zur Sichtung</span>
          </p>
        </IfAllowed>
      ) : null}
      <RereadIncoming state={await rereadState(org.id)} />
      </div>
      <AutoRefresh active={(validationCounts.PENDING ?? 0) > 0} />
      <CategoryTotals totals={totals} active={report?.params.kategorie} params={{ q, kontakt: kontakt?.id, kostenstelle: report?.params.kostenstelle, projekt: report?.params.projekt, von: report?.params.von, bis: report?.params.bis }} />
      <IncomingList preview={previewOpen((await cookies()).get(PREVIEW_COOKIE)?.value)} rows={rows.map((r) => ({ ...r, extras: extras.rows[r.id] }))} bulk={{ ...choices, today, lastAccount }} suggestions={suggestions} tab={tab} counts={counts} bookedCounts={bookedCounts} validationCounts={validationCounts} pruefung={pruefung} belegtyp={belegtyp} page={page} pageCount={pageCount} today={today} contactNames={contactNames} q={q} contact={kontakt} report={report} costCenters={await costCenterFilterOptions(org.id)} projects={await projectFilterOptions(org.id)} />
      <IncomingHandoverForm defaultFrom={`${today.slice(0, 8)}01`} defaultTo={today} />
    </div>
    </PageContainer>
  );
}
