import { AllowedLink } from "@/components/auth/AllowedLink";
import { loadIncomeRefs } from "@/domain/income/refs";
import { getActiveOrg } from "@/lib/org";
import { prisma } from "@/lib/db";
import { listHref } from "@/lib/list-query";
import { LIST_SEARCH_MAX, searchParam } from "@/schemas/list-search";
import { describeError } from "@/lib/safe-error";
import { berlinYear } from "@/lib/berlin-time";
import { PageHeader } from "@/components/PageHeader";
import { IfAllowed } from "@/components/auth/RoleProvider";
import { ErrorBanner } from "@/components/forms/fields";
import { buttonClass } from "@/components/ui/Button";
import { listJournalEntries } from "@/domain/accounting/journal/read";
import { listPostingTasks } from "@/domain/accounting/lists";
import { getAccountingStatus } from "@/domain/accounting/settings";
import { getTimeliness } from "@/domain/accounting/timeliness";
import { JOURNAL_ORIGINS, journalListQuerySchema } from "@/schemas/accounting";
import { JournalTable, PartialYearWarnings } from "@/components/accounting/JournalTable";
import { PostingStatusCard } from "@/components/accounting/PostingStatusCard";
import { TimelinessCard } from "@/components/accounting/TimelinessCard";
import { ACCOUNTING_DISCLAIMER, originLabel } from "@/components/accounting/accounting-ui";

export const dynamic = "force-dynamic";

type SearchParams = Record<string, string | string[] | undefined>;

function first(v: string | string[] | undefined): string | undefined {
  const s = Array.isArray(v) ? v[0] : v;
  return s === undefined || s === "" ? undefined : s;
}

export default async function JournalPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const org = await getActiveOrg();
  const sp = await searchParams;
  const raw = { year: first(sp.year), month: first(sp.month), origin: first(sp.origin), cursor: first(sp.cursor) };
  const q = searchParam(sp.q);
  const parsed = journalListQuerySchema.safeParse(Object.fromEntries(Object.entries(raw).filter(([, v]) => v !== undefined)));
  // Monat ohne Jahr oder ungültige Filter: ohne Filter anzeigen, mit Hinweis.
  const query = parsed.success && !(parsed.data.month !== undefined && parsed.data.year === undefined) ? parsed.data : null;
  const filterError = query === null && Object.values(raw).some((v) => v !== undefined) ? "Der Filter ist ungültig (Monat nur zusammen mit Jahr). Es werden alle Buchungen angezeigt." : undefined;

  let list;
  try {
    list = await listJournalEntries(org.id, query ?? {}, { q });
  } catch (e) {
    console.error("Journal Filter:", describeError(e));
    list = await listJournalEntries(org.id, {}, { q });
  }
  const [status, blocked, timeliness] = await Promise.all([
    getAccountingStatus(org.id),
    listPostingTasks(org.id, { status: "BLOCKED", limit: 10 }),
    getTimeliness(org.id, { now: new Date() }),
  ]);
  // Buchungen, deren Aufgabe von Hand gelöst oder bestätigt wurde: dürfen (wie Handbuchungen) gegengebucht werden.
  const handResolved =
    list.items.length > 0
      ? await prisma.postingTask.findMany({ where: { orgId: org.id, journalEntryId: { in: list.items.map((e) => e.id) }, resolution: { in: ["MANUAL", "CONFIRMED"] } }, select: { journalEntryId: true } })
      : [];
  const reversibleIds = new Set(handResolved.flatMap((t) => (t.journalEntryId === null ? [] : [t.journalEntryId])));

  const numbers = [...new Set(list.items.flatMap((e) => e.lines.map((l) => l.accountNumber)))];
  const paymentIds = [...new Set(list.items.filter((e) => (e.origin === "PAYMENT" || e.origin === "TAX_TRANSFER") && e.originId !== null).map((e) => e.originId as string))];
  const [accounts, payments] = await Promise.all([
    numbers.length > 0 ? prisma.ledgerAccount.findMany({ where: { orgId: org.id, number: { in: numbers } }, select: { number: true, name: true } }) : [],
    paymentIds.length > 0 ? prisma.payment.findMany({ where: { id: { in: paymentIds }, invoice: { orgId: org.id } }, select: { id: true, invoiceId: true } }) : [],
  ]);
  const accountNames = new Map(accounts.map((a) => [a.number, a.name]));
  const paymentInvoiceIds = new Map(payments.map((p) => [p.id, p.invoiceId]));
  // Umbuchung der Abschlagssteuer einer Schlussrechnung: Herkunfts-Id ist die Rechnung selbst.
  const transferInvoiceIds = [...new Set(list.items.filter((e) => e.origin === "TAX_TRANSFER" && e.originId !== null && !paymentInvoiceIds.has(e.originId)).map((e) => e.originId as string))];
  if (transferInvoiceIds.length > 0) {
    const invoices = await prisma.invoice.findMany({ where: { id: { in: transferInvoiceIds }, orgId: org.id }, select: { id: true } });
    for (const inv of invoices) paymentInvoiceIds.set(inv.id, inv.id);
  }

  // Einnahmen ohne eigene Rechnung, ihre Zahlungen und deren Umbuchungen.
  const incomeOrigins = list.items.filter((e) => e.originId !== null && (e.origin === "INCOME" || e.origin === "INCOME_PAYMENT" || (e.origin === "TAX_TRANSFER" && !paymentInvoiceIds.has(e.originId)))).map((e) => e.originId as string);
  const incomeIds = new Map([...(await loadIncomeRefs(org.id, incomeOrigins))].map(([id, r]) => [id, r.id]));

  const partial = status.years.filter((y) => y.completeness === "PARTIAL" && (query?.year === undefined || query.year === y.year));
  const thisYear = berlinYear(new Date());
  const yearOptions = [...new Set([...status.years.map((y) => y.year), thisYear])].sort((a, b) => b - a);
  const nextHref = list.nextCursor
    ? listHref("/buchhaltung/journal", { year: query?.year?.toString(), month: query?.month?.toString(), origin: query?.origin, q, cursor: list.nextCursor })
    : null;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Journal"
        actions={
          <>
            <IfAllowed href="/buchhaltung/handbuchung"><AllowedLink hide href="/buchhaltung/handbuchung" className={buttonClass("secondary", "sm")}>Handbuchung</AllowedLink></IfAllowed>
            <AllowedLink hide href="/buchhaltung/perioden" className={buttonClass("secondary", "sm")}>Perioden</AllowedLink>
          </>
        }
      />
      <p className="max-w-3xl text-sm text-ink-soft">
        {ACCOUNTING_DISCLAIMER} Das Journal wird nie geändert; Korrekturen laufen ausschließlich über Gegenbuchungen (bei Handbuchungen und von Hand gelösten Buchungen unter „Gegenbuchen“).
      </p>
      {!status.settings.setupCompletedAt && (
        <p className="rounded-[var(--radius-card)] bg-well px-4 py-3 text-sm">
          Die Buchhaltung ist noch nicht eingerichtet.{" "}
          <AllowedLink href="/einstellungen/buchhaltung" className="font-medium text-pen hover:underline">
            Zur Einrichtung
          </AllowedLink>
        </p>
      )}
      <PartialYearWarnings years={partial.map((y) => y.year)} />
      <ErrorBanner message={filterError} />

      <TimelinessCard view={timeliness} />

      <PostingStatusCard
        enabled={status.settings.enabled}
        pending={status.tasks.PENDING}
        blocked={status.tasks.BLOCKED}
        blockedTasks={blocked.items.map((t) => ({ id: t.id, origin: t.origin, reasonText: t.reasonText, attempts: t.attempts }))}
      />

      <form method="get" className="flex flex-wrap items-end gap-3 text-sm" aria-label="Journalfilter">
        <label className="flex flex-col gap-1">
          <span className="text-xs text-ink-muted">Suche</span>
          <input
            key={q}
            type="search"
            name="q"
            defaultValue={q}
            maxLength={LIST_SEARCH_MAX}
            placeholder="Buchungstext oder Kontonummer…"
            className="w-full rounded-md border border-rule-strong px-3 py-2 sm:w-72"
          />
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-xs text-ink-muted">Jahr</span>
          <select name="year" defaultValue={query?.year !== undefined ? String(query.year) : ""} className="rounded-md border border-rule-strong px-3 py-2">
            <option value="">Alle</option>
            {yearOptions.map((y) => (
              <option key={y} value={y}>
                {y}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-xs text-ink-muted">Monat</span>
          <select name="month" defaultValue={query?.month !== undefined ? String(query.month) : ""} className="rounded-md border border-rule-strong px-3 py-2">
            <option value="">Alle</option>
            {Array.from({ length: 12 }, (_, i) => i + 1).map((m) => (
              <option key={m} value={m}>
                {String(m).padStart(2, "0")}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-xs text-ink-muted">Herkunft</span>
          <select name="origin" defaultValue={query?.origin ?? ""} className="rounded-md border border-rule-strong px-3 py-2">
            <option value="">Alle</option>
            {JOURNAL_ORIGINS.map((o) => (
              <option key={o} value={o}>
                {originLabel(o)}
              </option>
            ))}
          </select>
        </label>
        <button type="submit" className={buttonClass("secondary")}>
          Filtern
        </button>
        {(q !== "" || query?.year !== undefined || query?.origin !== undefined) && (
          <AllowedLink href="/buchhaltung/journal" className="py-2 text-ink-muted hover:text-ink">
            Filter zurücksetzen
          </AllowedLink>
        )}
      </form>

      <p className="text-sm text-ink-muted">{list.total} Buchung(en)</p>
      <JournalTable entries={list.items} accountNames={accountNames} paymentInvoiceIds={paymentInvoiceIds} incomeIds={incomeIds} reversibleIds={status.settings.enabled ? reversibleIds : undefined} />
      {nextHref && (
        <AllowedLink hide href={nextHref} className={buttonClass("secondary")}>
          Weitere Buchungen
        </AllowedLink>
      )}
    </div>
  );
}
