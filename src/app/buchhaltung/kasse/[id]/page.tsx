import { AllowedLink } from "@/components/auth/AllowedLink";
import { notFound, redirect } from "next/navigation";
import { getActiveOrg } from "@/lib/org";
import { prisma } from "@/lib/db";
import { formatCents } from "@/lib/money";
import { berlinDateKey, berlinParts } from "@/lib/berlin-time";
import { NotFoundError } from "@/domain/errors";
import { getAccountingSettings } from "@/domain/accounting/settings";
import { listCashBook, listCashBooks } from "@/domain/accounting/cash/read";
import { listCashReceiptOptions } from "@/domain/accounting/cash/receipt-options";
import { CashBookTable, type CashRowDto } from "@/components/accounting/cash/CashBookTable";
import { defaultTaxCodeFor } from "@/domain/accounting/tax-code/small-business";
import { CashDesk } from "@/components/accounting/cash/CashDesk";
import { CashMonthClose } from "@/components/accounting/cash/CashMonthClose";
import { YearMissing } from "@/components/accounting/cash/YearMissing";
import { IfAllowed } from "@/components/auth/RoleProvider";
import { PageHeader } from "@/components/PageHeader";
import { buttonClass } from "@/components/ui/Button";
import { ACCOUNTING_DISCLAIMER, MONTH_LABEL, dayLabel } from "@/components/accounting/accounting-ui";

export const dynamic = "force-dynamic";

type SearchParams = Record<string, string | string[] | undefined>;

function one(v: string | string[] | undefined): string | undefined {
  return Array.isArray(v) ? v[0] : v;
}

function shiftMonth(year: number, month: number, by: number): { year: number; month: number } {
  const index = year * 12 + (month - 1) + by;
  return { year: Math.floor(index / 12), month: (index % 12) + 1 };
}

export default async function CashBookPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<SearchParams> }) {
  const { id } = await params;
  const sp = await searchParams;
  const org = await getActiveOrg();
  const settings = await getAccountingSettings(org.id);
  if (settings.setupCompletedAt === null) {
    redirect("/buchhaltung/kasse");
  }

  const now = new Date();
  const today = berlinDateKey(now);
  const current = berlinParts(now);
  const rawYear = one(sp.year);
  const rawMonth = one(sp.month);
  const y = rawYear !== undefined && /^\d{4}$/.test(rawYear) ? Number(rawYear) : current.year;
  const m = rawMonth !== undefined && /^\d{1,2}$/.test(rawMonth) ? Number(rawMonth) : current.month;
  const year = y >= 2000 && y <= 2999 ? y : current.year;
  const month = m >= 1 && m <= 12 ? m : current.month;

  let view;
  try {
    view = await listCashBook(org.id, id, { year, month });
  } catch (e) {
    if (e instanceof NotFoundError) notFound();
    throw e;
  }

  const entryIds = await prisma.cashEntry.findMany({
    where: { orgId: org.id, cashBookId: id, journalEntryId: { in: view.rows.map((r) => r.journalEntryId) } },
    select: { id: true, journalEntryId: true, reversedBy: { select: { id: true } } },
  });
  const byJournal = new Map(entryIds.map((e) => [e.journalEntryId, e]));
  const rows: CashRowDto[] = view.rows.map((r) => {
    const e = byJournal.get(r.journalEntryId);
    return {
      day: r.day,
      journalEntryId: r.journalEntryId,
      journalNumber: r.journalNumber,
      cashNumber: r.cashNumber,
      kind: r.kind,
      origin: r.origin,
      text: r.text,
      inCents: r.inCents,
      outCents: r.outCents,
      balanceCents: r.balanceCents,
      receipt: r.receipt,
      negativeDay: r.negativeDay,
      cashEntryId: e?.id ?? null,
      reversed: e !== undefined && e.reversedBy !== null,
      parts: r.parts.length > 1 ? r.parts.map((p) => ({ category: p.categoryName, amountCents: p.amountCents })) : [],
    };
  });

  const categories = (
    await prisma.bookingCategory.findMany({
      where: { orgId: org.id, archived: false, ledgerAccountId: { not: null } },
      select: { key: true, name: true, direction: true, defaultTaxCode: true },
    })
  )
    .map((c) => ({ ...c, defaultTaxCode: defaultTaxCodeFor(c.defaultTaxCode, org.smallBusiness) }))
    .sort((a, b) => a.name.localeCompare(b.name, "de"));
  const receipts = (await listCashReceiptOptions(org.id)).map((r) => ({
    id: r.id,
    label: `${r.number ?? "ohne Nummer"}${r.supplierName ? `, ${r.supplierName}` : ""} (${formatCents(r.grossCents)})`,
    grossCents: r.grossCents,
    direction: r.direction,
  }));
  const books = await listCashBooks(org.id);
  const bookBalance = books.find((b) => b.id === id)?.balanceCents ?? view.closingCents;
  const [yearReady, lastCount, period] = await Promise.all([
    prisma.fiscalYear.count({ where: { orgId: org.id, year: current.year } }),
    prisma.cashCount.findFirst({ where: { orgId: org.id, cashBookId: id }, orderBy: [{ countDate: "desc" }, { createdAt: "desc" }], select: { countDate: true } }),
    prisma.accountingPeriod.findFirst({ where: { orgId: org.id, year, month }, select: { status: true } }),
  ]);
  const prev = shiftMonth(year, month, -1);
  const next = shiftMonth(year, month, 1);
  const thisMonth = year === current.year && month === current.month;
  const running = year * 12 + month >= current.year * 12 + current.month;
  const closed = period?.status === "CLOSED";
  const writable = !view.cashBook.archived && settings.enabled;
  const label = `${MONTH_LABEL[month - 1]} ${year}`;
  const file = (format: "pdf" | "csv", whole = false) => `/api/cash-books/${id}/export?format=${format}&year=${year}${whole ? "" : `&month=${month}`}`;
  const step = (to: { year: number; month: number }) => `/buchhaltung/kasse/${id}?year=${to.year}&month=${to.month}`;

  return (
    <div className="space-y-6">
      <PageHeader
        title={view.cashBook.name === "Kasse" ? "Kassenbuch" : `Kassenbuch ${view.cashBook.name}`}
        subtitle={view.cashBook.archived ? "Archiviert, nur noch zum Nachsehen" : undefined}
        actions={
          <AllowedLink hide href="/buchhaltung/kasse?alle=1" className={buttonClass("quiet", "sm")}>
            {books.length > 1 ? "Alle Kassenbücher" : "Kassenbücher verwalten"}
          </AllowedLink>
        }
      />
      {one(sp.start) === "vorhanden" && lastCount === null ? (
        <p role="status" className="max-w-3xl rounded-[var(--radius-card)] bg-seal-tint/12 px-4 py-3 text-sm text-seal">
          In deiner Buchhaltung stand schon Geld in der Kasse. Stimmt der Betrag nicht, klick auf „Kasse zählen“ und trag ein, was wirklich da ist.
        </p>
      ) : null}
      {settings.enabled && yearReady === 0 ? <YearMissing year={current.year} /> : null}
      {one(sp.start) === "offen" && view.rows.length === 0 ? (
        <p role="alert" className="max-w-3xl rounded-[var(--radius-card)] bg-seal-tint/12 px-4 py-3 text-sm text-seal">
          Das Kassenbuch ist angelegt, der Anfangsbestand aber noch nicht. Trag ihn über „Geld von der Bank holen“ oder als Einnahme „Privateinlage“ ein.
        </p>
      ) : null}
      {!settings.enabled && (
        <p className="max-w-3xl rounded-[var(--radius-card)] bg-well px-4 py-3 text-sm">Die Buchhaltung ist ausgeschaltet. Du kannst das Kassenbuch ansehen, aber nichts eintragen.</p>
      )}
      <CashDesk
        cashBookId={id}
        balanceCents={bookBalance}
        countText={lastCount ? `Zuletzt gezählt am ${dayLabel(berlinDateKey(lastCount.countDate))}` : "Noch nie gezählt"}
        categories={categories}
        today={today}
        enabled={writable}
        receipts={receipts}
      />
      {view.negativeDays.length > 0 && (
        <p role="alert" className="max-w-3xl rounded-[var(--radius-card)] bg-stamp-tint/12 px-4 py-3 text-sm text-stamp">
          {`In diesem Monat war an ${view.negativeDays.length} ${view.negativeDays.length === 1 ? "Tag" : "Tagen"} weniger als nichts in der Kasse. Das geht nicht, bitte prüf die Einträge.`}
        </p>
      )}
      <section aria-label="Einträge" className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <nav aria-label="Monat" className="flex items-center gap-1">
            <AllowedLink hide href={step(prev)} aria-label="Vorheriger Monat" className={`${buttonClass("secondary", "sm")} min-w-10`}>
              <span aria-hidden="true">‹</span>
            </AllowedLink>
            <h2 className="min-w-36 px-2 text-center text-lg font-semibold text-ink">{label}</h2>
            {thisMonth ? null : (
              <AllowedLink hide href={step(next)} aria-label="Nächster Monat" className={`${buttonClass("secondary", "sm")} min-w-10`}>
                <span aria-hidden="true">›</span>
              </AllowedLink>
            )}
            {closed ? <span className="ml-2 rounded-full bg-ledger-tint/12 px-2.5 py-1 text-xs font-medium text-ledger">Abgeschlossen</span> : null}
          </nav>
          <div className="flex flex-wrap gap-2">
            <a href={file("pdf")} target="_blank" rel="noopener" className={buttonClass("secondary", "sm")}>
              Drucken (PDF)
            </a>
            <a href={file("csv")} className={buttonClass("secondary", "sm")}>
              Tabelle (CSV)
            </a>
            {writable && !closed ? (
              <IfAllowed>
                <CashMonthClose year={year} month={month} label={label} running={running} />
              </IfAllowed>
            ) : null}
          </div>
        </div>
        <CashBookTable cashBookId={id} rows={rows} openingCents={view.openingCents} closingCents={view.closingCents} enabled={writable} />
        <p className="text-sm text-ink-muted">
          Ganzes Jahr {year}:{" "}
          <a href={file("pdf", true)} target="_blank" rel="noopener" className="font-medium text-pen hover:underline">
            Drucken (PDF)
          </a>
          {" oder "}
          <a href={file("csv", true)} className="font-medium text-pen hover:underline">
            Tabelle (CSV)
          </a>
        </p>
      </section>
      <p className="max-w-3xl text-xs text-ink-muted">{`Ein Eintrag lässt sich nicht ändern oder löschen, das verlangt das Finanzamt. Hast du dich vertan, storniere ihn und trag ihn neu ein. ${view.notice} ${ACCOUNTING_DISCLAIMER}`}</p>
    </div>
  );
}
