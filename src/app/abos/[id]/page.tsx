import { IfAllowed } from "@/components/auth/RoleProvider";
import Link from "next/link";
import { notFound } from "next/navigation";
import { prisma, dbInternal } from "@/lib/db";
import { getActiveOrg } from "@/lib/org";
import { formatCents } from "@/lib/money";
import { computeLineNet } from "@/lib/pricing/line";
import { LineItemsTable } from "@/components/LineItemsTable";
import { intervalLabel, previewPeriods, unbilledRest, type BillingTiming, type RecurInterval } from "@/lib/recurring";
import { StatusBadge } from "@/components/StatusBadge";
import { RecurringActions } from "@/components/RecurringActions";
import { berlinDateKey } from "@/lib/berlin-time";
import { countMissedStichtage } from "@/domain/payment-rule/resume-plan";
import { effectiveAnchorDay } from "@/domain/recurring/usage-period";
import { findPreviewBasis } from "@/domain/recurring/last-billed";
import { listUsage } from "@/domain/recurring/usage";
import { listCollectivePartners, listRecurringInvoices } from "@/domain/recurring/list";
import { CollectiveCard } from "./_parts/CollectiveCard";
import { UsageSection, USAGE_PAGE_SIZE } from "./_parts/UsageSection";

export const dynamic = "force-dynamic";

const STATUS_LABEL: Record<string, { text: string; cls: string }> = {
  ACTIVE: { text: "aktiv", cls: "bg-ledger/10 text-ledger" },
  PAUSED: { text: "pausiert", cls: "bg-seal/10 text-seal" },
  ENDED: { text: "beendet", cls: "bg-rule-strong text-ink-soft" },
};

function deDate(d: Date | null) {
  return d ? new Intl.DateTimeFormat("de-DE", { timeZone: "Europe/Berlin" }).format(d) : "—";
}

export default async function AboDetail({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const org = await getActiveOrg();
  const rec = await prisma.recurringInvoice.findFirst({
    where: { id, orgId: org.id },
    include: {
      customer: { include: { defaultPaymentMethod: { select: { name: true } } } },
      lines: { orderBy: { position: "asc" } },
    },
  });
  if (!rec) notFound();
  const isSmallBusiness = rec.taxScheme === "KLEINUNTERNEHMER";
  const [invoices, partners] = await Promise.all([
    listRecurringInvoices(org.id, rec.id),
    rec.collectiveBilling ? listCollectivePartners(org.id, rec.id) : Promise.resolve([]),
  ]);

  // Netto je Rechnung: nur ITEM-Zeilen, mit Positionsrabatt (wie der Rechnungslauf).
  const tableLines = rec.lines.map((l) => ({
    id: l.id,
    lineType: l.lineType,
    description: l.description,
    descriptionLong: l.descriptionLong,
    articleNumber: l.articleNumber,
    quantityMilli: l.quantityMilli,
    unit: l.unit,
    unitNetPriceCents: l.unitNetPriceCents,
    unitNetPriceMilliCents: l.unitNetPriceMilliCents,
    taxRate: l.taxRate,
    variableQuantityText: l.billing === "USAGE" ? `nach Verbrauch${l.usageUnitLabel ? ` (${l.usageUnitLabel})` : ""}` : undefined,
    lineNetCents:
      l.lineType === "ITEM" && l.billing !== "USAGE"
        ? computeLineNet({ quantityMilli: l.quantityMilli, unitNetPriceCents: l.unitNetPriceCents, unitNetPriceMilliCents: l.unitNetPriceMilliCents, discountPermille: l.discountPermille, discountCents: l.discountCents }).lineNetCents
        : 0,
  }));
  const hasUsage = rec.lines.some((l) => l.billing === "USAGE");
  const usage = hasUsage ? await listUsage(org.id, rec.id, { limit: USAGE_PAGE_SIZE }) : null;
  const net = tableLines.reduce((sum, l) => sum + l.lineNetCents, 0);
  const timing: BillingTiming = rec.billingTiming === "ADVANCE" ? "ADVANCE" : "ARREARS";
  const { previousEnd, anchorDay: previewAnchorDay } = await findPreviewBasis(dbInternal, rec);
  const periods = previewPeriods(
    {
      previousEnd,
      billingTiming: timing,
      nextRunDate: rec.nextRunDate,
      interval: rec.interval as RecurInterval,
      intervalCount: rec.intervalCount,
      anchorDay: previewAnchorDay,
      endDate: rec.endDate,
      status: rec.status,
      maxRuns: rec.maxRuns,
      issuedCount: rec.issuedCount,
    },
    3,
  );
  const rest = unbilledRest({
    billingTiming: timing,
    nextRunDate: rec.nextRunDate,
    interval: rec.interval as RecurInterval,
    intervalCount: rec.intervalCount,
    anchorDay: rec.anchorDay,
    endDate: rec.endDate,
    status: rec.status,
    maxRuns: rec.maxRuns,
    issuedCount: rec.issuedCount,
  });
  const deDay = (d: Date): string => berlinDateKey(d).split("-").reverse().join(".");
  const first = periods[0];
  const nextPeriod = first ? { start: deDay(first.start), end: deDay(first.end) } : undefined;
  const missedCount =
    rec.status === "PAUSED"
      ? countMissedStichtage({
          nextRunDate: rec.nextRunDate,
          interval: rec.interval as RecurInterval,
          intervalCount: rec.intervalCount,
          anchorDay: effectiveAnchorDay(rec, hasUsage),
          now: new Date(),
        })
      : 0;
  const arrearsHint = timing === "ARREARS" && !hasUsage;
  const s = STATUS_LABEL[rec.status] ?? { text: rec.status, cls: "bg-well text-ink-soft" };

  // Phase 14a, Task 1 (R1/R2): rein darstellender Block "Aus den Kundenvorgaben
  // uebernommen" — jeder Lauf dieses Abos zieht diese Werte ab jetzt tatsaechlich aus dem
  // Kunden (createDraftInvoiceWithinTx), da das Abo selbst keine dieser Angaben fuehrt.
  const [defaultContact, defaultBillingAddress, defaultShippingAddress] = await Promise.all([
    prisma.contactPerson.findFirst({
      where: { orgId: org.id, customerId: rec.customerId, isDefault: true },
      select: { firstName: true, lastName: true },
    }),
    prisma.customerAddress.findFirst({
      where: { orgId: org.id, customerId: rec.customerId, type: "BILLING", isDefault: true },
      select: { addressLine1: true, postalCode: true, city: true },
    }),
    prisma.customerAddress.findFirst({
      where: { orgId: org.id, customerId: rec.customerId, type: "SHIPPING", isDefault: true },
      select: { addressLine1: true, postalCode: true, city: true },
    }),
  ]);
  const fmtAddress = (a: { addressLine1: string; postalCode: string; city: string } | null) =>
    a ? `${a.addressLine1}, ${a.postalCode} ${a.city}` : "— (keine Vorgabe)";
  const inherited = {
    paymentMethod: rec.customer.defaultPaymentMethod?.name ?? "— (keine Vorgabe)",
    billingAddress: fmtAddress(defaultBillingAddress),
    shippingAddress: fmtAddress(defaultShippingAddress),
    contactPerson: defaultContact ? `${defaultContact.firstName} ${defaultContact.lastName}` : "— (keine Vorgabe)",
    discount: rec.customer.defaultDiscountPermille > 0 ? `${(rec.customer.defaultDiscountPermille / 10).toFixed(1)} %` : "— (kein Rabatt)",
    orderReference: rec.customer.orderReference ?? "— (keine Vorgabe)",
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
          <Link href="/abos" className="text-sm text-ink-muted hover:text-ink">
            ← Abos
          </Link>
          <h1 className="text-[26px] font-semibold leading-tight tracking-tight">{rec.title}</h1>
          <span className={`rounded px-2 py-0.5 text-xs font-medium ${s.cls}`}>{s.text}</span>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <IfAllowed>
            <Link href={`/abos/${rec.id}/bearbeiten`} className="rounded-md border border-rule-strong bg-sheet px-3 py-1.5 text-sm font-medium text-ink-soft hover:bg-paper">
              Bearbeiten
            </Link>
          </IfAllowed>
          <RecurringActions
            id={rec.id}
            status={rec.status}
            collective={rec.collectiveBilling}
            nextPeriod={nextPeriod}
            autoFinalize={rec.autoFinalize}
            autoSend={rec.autoSend}
            recipient={rec.customer.invoiceEmail ?? rec.customer.email}
            missedCount={missedCount}
          />
        </div>
      </div>

      {/* Fix-Welle (Nit): Hinweis, warum eine Reaktivierung (ENDED -> ACTIVE) ueber
          "Bearbeiten" gerade fehlschlaegt/fehlschlagen wuerde — sonst reine "409"-
          Fehlermeldung ohne Kontext, was zu tun ist. */}
      {rec.status === "ENDED" && rec.maxRuns != null && rec.issuedCount >= rec.maxRuns && (
        <p className="rounded-md border border-seal/30 bg-seal/10 px-4 py-2 text-sm text-seal">
          Dieses Abo wurde beendet, weil die maximale Anzahl Läufe erreicht ist ({rec.issuedCount}/{rec.maxRuns}). Eine Reaktivierung ist
          erst möglich, nachdem „Maximale Läufe“ unter „Bearbeiten“ erhöht oder entfernt wurde.
        </p>
      )}

      <div className="grid gap-4 sm:grid-cols-2">
        <div className="rounded-[var(--radius-card)] border border-rule bg-sheet p-5 text-sm">
          <h2 className="mb-2 font-semibold text-ink">Kunde</h2>
          <p className="text-ink-soft">{rec.customer.name}</p>
          <p className="text-ink-soft">{rec.customer.addressLine1}</p>
          <p className="text-ink-soft">
            {rec.customer.postalCode} {rec.customer.city}
          </p>
        </div>
        <div className="rounded-[var(--radius-card)] border border-rule bg-sheet p-5 text-sm">
          <h2 className="mb-2 font-semibold text-ink">Plan</h2>
          <dl className="grid grid-cols-2 gap-y-1 text-ink-soft">
            <dt>Rhythmus</dt>
            <dd className="text-right">{intervalLabel(rec.interval, rec.intervalCount)}</dd>
            <dt>Abrechnungsart</dt>
            <dd className="text-right">{timing === "ADVANCE" ? "im Voraus" : "nachträglich"}</dd>
            <dt>Leistungsbeginn</dt>
            <dd className="text-right">{deDate(rec.startDate)}</dd>
            <dt>Nächste Rechnung</dt>
            <dd className="text-right font-medium text-ink">
              {rec.status === "ENDED" ? "—" : rec.status === "PAUSED" ? "pausiert" : deDate(rec.nextRunDate)}
            </dd>
            <dt>Vertragsende</dt>
            <dd className="text-right">{deDate(rec.endDate)}</dd>
            <dt>Zahlungsziel</dt>
            <dd className="text-right">{rec.paymentTermsDays} Tage</dd>
            <dt>Festschreiben</dt>
            <dd className="text-right">{rec.autoFinalize ? "automatisch" : "manuell"}</dd>
            <dt>Versand</dt>
            <dd className="text-right">{rec.autoSend ? "automatisch" : "manuell"}</dd>
          </dl>
          {periods.length > 0 && (
            <div className="mt-3 border-t border-rule pt-2">
              <h3 className="mb-1 text-xs font-semibold uppercase tracking-wide text-ink-muted">Nächste Zeiträume</h3>
              <ul className="space-y-0.5 text-xs text-ink-soft">
                {periods.map((p) => (
                  <li key={p.runDate.getTime()} className="flex justify-between gap-2">
                    <span>Rechnung am {deDate(p.runDate)}</span>
                    <span className="tabular">
                      {`${deDate(p.start)}\u00A0–\u00A0${deDate(p.end)}`}
                      {p.clippedByEndDate ? " (gekürzt)" : ""}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {rest && (
            <p data-testid="arrears-rest" className="mt-3 text-xs text-seal">
              Der Zeitraum {deDate(rest.start)}&nbsp;–&nbsp;{deDate(rest.end)} liegt nach dem letzten Stichtag und wird nicht abgerechnet.
            </p>
          )}
          {arrearsHint && (
            <p className="mt-3 text-xs text-ink-muted">
              Abrechnung nachträglich: Der Zeitraum endet am Abrechnungstag. Für Vorauszahlung auf „im Voraus“ umstellen.
            </p>
          )}
        </div>
      </div>

      {rec.collectiveBilling && <CollectiveCard heading={rec.invoiceHeading} partners={partners} />}

      <div className="rounded-[var(--radius-card)] border border-rule bg-sheet p-5 text-sm">
        <h2 className="mb-2 font-semibold text-ink">Aus den Kundenvorgaben übernommen</h2>
        <p className="mb-3 text-xs text-ink-muted">
          Diese Werte führt das Abo selbst nicht — sie kommen bei jedem Rechnungslauf frisch vom Kunden (§28–§30). Ändert sich eine
          Kundenvorgabe, wirkt sich das ab dem nächsten Lauf aus.
        </p>
        <dl className="grid grid-cols-1 gap-y-1 text-ink-soft sm:grid-cols-2">
          <dt>Zahlungsart</dt>
          <dd className="text-right">{inherited.paymentMethod}</dd>
          <dt>Rechnungsadresse</dt>
          <dd className="text-right">{inherited.billingAddress}</dd>
          <dt>Lieferadresse</dt>
          <dd className="text-right">{inherited.shippingAddress}</dd>
          <dt>Ansprechpartner</dt>
          <dd className="text-right">{inherited.contactPerson}</dd>
          <dt>Rabatt</dt>
          <dd className="text-right">{inherited.discount}</dd>
          <dt>Bestellreferenz</dt>
          <dd className="text-right">{inherited.orderReference}</dd>
        </dl>
      </div>

      <LineItemsTable lines={tableLines} currency={rec.currency} hideTax={isSmallBusiness} />
      <div className="ml-auto max-w-xs text-sm">
        <div className="flex justify-between border-t border-rule pt-1 font-semibold">
          <span>{`${isSmallBusiness ? "Betrag" : "Netto"} je Rechnung${hasUsage ? " (ohne Verbrauch)" : ""}`}</span>
          <span className="tabular">{formatCents(net, rec.currency)}</span>
        </div>
      </div>

      {rec.notes && <p className="text-sm text-ink-soft">{rec.notes}</p>}

      {usage && (
        <UsageSection
          recurringId={rec.id}
          recurringStatus={rec.status}
          lines={rec.lines.map((l) => ({ id: l.id, description: l.description, usageUnitLabel: l.usageUnitLabel, billing: l.billing }))}
          rows={usage.items}
          total={usage.total}
          open={usage.open}
        />
      )}

      <section className="space-y-3">
        <h2 className="font-semibold text-ink">Erzeugte Rechnungen ({invoices.length})</h2>
        {invoices.length === 0 ? (
          <p className="text-sm text-ink-muted">Noch keine Rechnung erzeugt.</p>
        ) : (
          <div className="overflow-x-auto rounded-[var(--radius-card)] border border-rule bg-sheet">
            <table className="w-full text-sm">
              <thead className="bg-paper text-left text-xs uppercase tracking-wide text-ink-muted">
                <tr>
                  <th className="px-4 py-2">Nummer / Entwurf</th>
                  <th className="px-4 py-2">Rechnungsdatum</th>
                  <th className="px-4 py-2">Leistungszeitraum</th>
                  <th className="px-4 py-2">Status</th>
                  <th className="px-4 py-2 text-right">{isSmallBusiness ? "Betrag" : "Brutto"}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-rule">
                {invoices.map((inv) => (
                  <tr key={inv.id} className="hover:bg-paper">
                    <td className="px-4 py-2">
                      <Link href={`/rechnungen/${inv.id}`} className="font-medium text-pen hover:underline">
                        {inv.number ?? "Entwurf"}
                      </Link>
                    </td>
                    <td className="px-4 py-2 text-ink-soft">{deDate(inv.issueDate)}</td>
                    <td className="px-4 py-2 text-ink-soft">{inv.deliveryStart && inv.deliveryEnd ? `${deDate(inv.deliveryStart)} – ${deDate(inv.deliveryEnd)}` : deDate(inv.deliveryDate)}</td>
                    <td className="px-4 py-2">
                      <StatusBadge status={inv.status} />
                    </td>
                    <td className="tabular px-4 py-2 text-right">{formatCents(inv.grossTotalCents, inv.currency)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
