import { AllowedLink } from "@/components/auth/AllowedLink";
import { notFound } from "next/navigation";
import { NeedOrgNotice } from "@/components/NeedOrgNotice";
import { PageHeader } from "@/components/PageHeader";
import { RevertButton } from "@/components/transfer/RevertButtons";
import { buttonClass } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { isAccountingEnabled } from "@/domain/accounting/incoming/read";
import { NotFoundError } from "@/domain/errors";
import { getOrder, orderTitle } from "@/domain/transfer/orders";
import { dbInternal } from "@/lib/db";
import { maskIban } from "@/lib/iban";
import { formatCents } from "@/lib/money";
import { getActiveOrg } from "@/lib/org";

export const dynamic = "force-dynamic";

const STATE_TEXT = { PREPARED: "Überweisung vorbereitet", PAID: "bezahlt", RELEASED: "zurückgenommen" } as const;

export default async function UeberweisungPage({ params }: { params: Promise<{ id: string }> }) {
  const org = await getActiveOrg().catch(() => null);
  if (!org) return <NeedOrgNotice />;
  const { id } = await params;
  const order = await getOrder(org.id, id).catch((e: unknown) => {
    if (e instanceof NotFoundError) notFound();
    throw e;
  });
  const accounting = await isAccountingEnabled(dbInternal, org.id);
  const reverted = order.status === "REVERTED";
  const locked = order.items.some((i) => i.state === "RELEASED");
  const open = order.items.some((i) => i.state === "PREPARED");

  return (
    <div className="space-y-6">
      <PageHeader title={orderTitle(order)} subtitle={`${formatCents(order.totalCents)} von ${order.debtorName}, ${maskIban(order.debtorIban)}`} backHref="/buchhaltung/ueberweisungen" backLabel="Lieferanten bezahlen" />
      {locked ? (
        <p role="note" className="rounded-md bg-well px-4 py-3 text-sm text-ink">
          {reverted ? "Diese Datei wurde zurückgenommen." : "Aus dieser Datei wurde eine Überweisung zurückgenommen. Sie lässt sich deshalb nicht mehr herunterladen."}
        </p>
      ) : (
        <Card>
          <ol className="list-decimal space-y-3 pl-5 text-sm text-ink-soft">
            <li>
              <a href={`/api/payment-orders/${order.id}/file`} className={buttonClass(open ? "primary" : "secondary")}>
                Datei herunterladen
              </a>
            </li>
            <li>Im Onlinebanking als SEPA-Datei (XML) hochladen, Betrag prüfen und freigeben. Erst dann fließt Geld.</li>
            <li>
              {accounting ? (
                <>
                  Die Belege gelten als bezahlt, sobald die Zahlung unter <AllowedLink href="/bankabgleich" className="font-medium text-pen hover:underline">Zahlungen</AllowedLink> zugeordnet ist.
                </>
              ) : (
                "Ist das Geld abgebucht, am Beleg „Als bezahlt vermerken“ wählen."
              )}
            </li>
          </ol>
        </Card>
      )}
      <Card title="Überweisungen">
        <ul className="divide-y divide-rule">
          {order.items.map((i) => (
            <li key={i.id} className="space-y-1 py-3 text-sm">
              <div className="flex items-start justify-between gap-3">
                <AllowedLink href={`/eingang/${i.incomingInvoiceId}`} className="min-w-0 font-medium text-pen hover:underline [overflow-wrap:anywhere]">
                  {i.creditorName}
                </AllowedLink>
                <span className="tabular shrink-0 font-medium">{formatCents(i.amountCents)}</span>
              </div>
              <p className="text-ink-soft [overflow-wrap:anywhere]">
                {i.remittance}
                {i.skontoCents > 0 ? `, Skonto ${formatCents(i.skontoCents)} abgezogen` : ""}
              </p>
              <p className="text-ink-muted [overflow-wrap:anywhere]">{i.creditorIban}</p>
              <div className="flex min-h-8 flex-wrap items-center justify-between gap-3">
                <span className={i.state === "PAID" ? "text-ledger" : "text-ink-muted"}>{STATE_TEXT[i.state]}</span>
                {i.state === "PREPARED" && order.items.length > 1 ? <RevertButton orderId={order.id} itemId={i.id} name={i.creditorName} /> : null}
              </div>
            </li>
          ))}
        </ul>
      </Card>
      {reverted || !open ? null : <RevertButton orderId={order.id} />}
    </div>
  );
}
