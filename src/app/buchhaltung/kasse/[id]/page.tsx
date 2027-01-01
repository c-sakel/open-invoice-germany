import { randomUUID } from "node:crypto";
import Link from "next/link";
import { notFound } from "next/navigation";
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
import { CashEntryForm } from "@/components/accounting/cash/CashEntryForm";
import { CashCountDialog } from "@/components/accounting/cash/CashCountDialog";
import { Card } from "@/components/ui/Card";
import { buttonClass } from "@/components/ui/Button";
import { ACCOUNTING_DISCLAIMER, MONTH_LABEL } from "@/components/accounting/accounting-ui";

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
    return (
      <div className="space-y-6">
        <h1 className="text-[1.75rem] font-bold leading-tight tracking-[-0.02em]">Kassenbuch</h1>
        <p className="rounded-[var(--radius-card)] bg-well px-4 py-3 text-sm">
          Die Buchhaltung ist noch nicht eingerichtet.{" "}
          <Link href="/buchhaltung/kasse" className="font-medium text-pen hover:underline">
            Zurück zur Kasse
          </Link>
        </p>
      </div>
    );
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
    return { ...r, cashEntryId: e?.id ?? null, reversed: e !== undefined && e.reversedBy !== null };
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
  const bookBalance = (await listCashBooks(org.id)).find((b) => b.id === id)?.balanceCents ?? view.closingCents;
  const prev = shiftMonth(year, month, -1);
  const next = shiftMonth(year, month, 1);
  const writable = !view.cashBook.archived && settings.enabled;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-[1.75rem] font-bold leading-tight tracking-[-0.02em]">
          {`Kassenbuch ${view.cashBook.name}`}
          {view.cashBook.archived && <span className="ml-2 rounded bg-well px-1.5 py-0.5 text-xs font-medium">archiviert</span>}
        </h1>
        <Link href="/buchhaltung/kasse" className={buttonClass("secondary", "sm")}>
          Alle Kassenbücher
        </Link>
      </div>
      {!settings.enabled && (
        <p className="max-w-3xl rounded-[var(--radius-card)] bg-well px-4 py-3 text-sm">
          Die Buchhaltung ist nicht eingeschaltet. Das Kassenbuch bleibt lesbar; Einträge, Storno und Kassensturz sind erst nach dem Einschalten möglich.
        </p>
      )}
      <p className="max-w-3xl text-sm text-ink-soft">{`${ACCOUNTING_DISCLAIMER} Konto ${view.cashBook.accountNumber}. ${view.notice}`}</p>
      {view.negativeDays.length > 0 && (
        <p role="alert" className="max-w-3xl rounded-[var(--radius-card)] bg-stamp-tint/12 px-4 py-3 text-sm text-stamp">
          {`In diesem Monat war der Tagesendbestand an ${view.negativeDays.length} ${view.negativeDays.length === 1 ? "Tag" : "Tagen"} negativ. Bitte die Einträge prüfen.`}
        </p>
      )}
      <nav aria-label="Monat" className="flex flex-wrap items-center gap-2">
        <Link href={`/buchhaltung/kasse/${id}?year=${prev.year}&month=${prev.month}`} className={buttonClass("secondary", "sm")}>
          Vorheriger Monat
        </Link>
        <span className="px-2 text-sm font-medium">{`${MONTH_LABEL[month - 1]} ${year}`}</span>
        <Link href={`/buchhaltung/kasse/${id}?year=${next.year}&month=${next.month}`} className={buttonClass("secondary", "sm")}>
          Nächster Monat
        </Link>
      </nav>
      <CashBookTable cashBookId={id} rows={rows} openingCents={view.openingCents} closingCents={view.closingCents} enabled={writable} />
      {writable && (
        <div className="grid gap-6 lg:grid-cols-2">
          <Card title="Eintrag">
            <CashEntryForm cashBookId={id} categories={categories} today={today} initialKey={randomUUID()} enabled={writable} receipts={receipts} />
          </Card>
          <Card title="Kassensturz">
            <p className="mb-3 text-sm text-ink-soft">Gezählten Bestand erfassen. Eine Differenz wird als eigener Eintrag ohne Steuer gebucht.</p>
            <CashCountDialog cashBookId={id} categories={categories} today={today} initialKey={randomUUID()} bookBalanceCents={bookBalance} enabled={writable} />
          </Card>
        </div>
      )}
    </div>
  );
}
