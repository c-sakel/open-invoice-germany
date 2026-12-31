import Link from "next/link";
import { Card } from "@/components/ui/Card";
import { Kpi, type KpiTone } from "@/components/ui/Kpi";
import type { ContactTotals } from "@/domain/reporting/contact-totals";
import { listHref } from "@/lib/list-query";
import { formatCents } from "@/lib/money";

const EMPTY: ContactTotals = { currency: "EUR", revenueCents: 0, revenue12Cents: 0, expenseCents: 0, expense12Cents: 0, openReceivableCents: 0, overdueReceivableCents: 0, openPayableCents: 0 };

/** Eine Zeile je Währung, in der es etwas gibt; ohne Bewegung 0,00 €. */
function amounts(totals: readonly ContactTotals[], pick: (t: ContactTotals) => number): string[] {
  const used = totals.filter((t) => pick(t) !== 0);
  return (used.length > 0 ? used : [EMPTY]).map((t) => formatCents(pick(t), t.currency));
}

function Amount({ label, totals, pick, hint, tone }: { label: string; totals: readonly ContactTotals[]; pick: (t: ContactTotals) => number; hint?: React.ReactNode; tone?: KpiTone }) {
  return (
    <Card>
      <Kpi label={label} value={amounts(totals, pick).map((v) => <span key={v} className="block">{v}</span>)} hint={hint} tone={tone} />
    </Card>
  );
}

const last12 = (totals: readonly ContactTotals[], pick: (t: ContactTotals) => number): string => `Letzte 12 Monate: ${amounts(totals, pick).join(" und ")}`;

/** Offene Beträge, Umsatz und Ausgaben eines Kontakts, je Währung getrennt. */
export function ContactTotalsCards({ totals, smallBusiness, supplier, contactName }: { totals: readonly ContactTotals[]; smallBusiness: boolean; supplier: boolean; contactName: string }) {
  const overdue = totals.some((t) => t.overdueReceivableCents > 0);
  const link = (label: string, open: boolean, wer?: string): React.ReactNode =>
    open ? <Link href={listHref("/buchhaltung/offene-posten", { wer, q: contactName.slice(0, 100) })} className="font-medium text-pen hover:underline">{label}</Link> : null;
  return (
    <div className="grid gap-4 sm:grid-cols-3">
      <Amount label="Offener Betrag" totals={totals} pick={(t) => t.openReceivableCents} hint={link("Offene Rechnungen ansehen", totals.some((t) => t.openReceivableCents > 0))} />
      <Amount label="Davon überfällig" totals={totals} pick={(t) => t.overdueReceivableCents} tone={overdue ? "stamp" : "default"} />
      <Amount label={smallBusiness ? "Umsatz" : "Nettoumsatz"} totals={totals} pick={(t) => t.revenueCents} hint={last12(totals, (t) => t.revenue12Cents)} />
      {supplier ? (
        <>
          <Amount label="Du schuldest diesem Lieferanten" totals={totals} pick={(t) => t.openPayableCents} hint={link("Offene Belege ansehen", totals.some((t) => t.openPayableCents > 0), "lieferanten")} />
          <Amount label={smallBusiness ? "Ausgaben" : "Ausgaben netto"} totals={totals} pick={(t) => t.expenseCents} hint={last12(totals, (t) => t.expense12Cents)} />
        </>
      ) : null}
    </div>
  );
}
