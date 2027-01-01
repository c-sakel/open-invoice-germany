import { randomUUID } from "node:crypto";
import { AllowedLink } from "@/components/auth/AllowedLink";
import { NeedOrgNotice } from "@/components/NeedOrgNotice";
import { PageHeader } from "@/components/PageHeader";
import { TransferPicker } from "@/components/transfer/TransferPicker";
import { Card } from "@/components/ui/Card";
import { EmptyState } from "@/components/ui/EmptyState";
import { debtorOf, listOrders, MAX_DAYS_AHEAD, orderTitle } from "@/domain/transfer/orders";
import { listPayables } from "@/domain/transfer/payables";
import { berlinDateKey } from "@/lib/berlin-time";
import { addIsoDays } from "@/lib/iso-day";
import { formatCents } from "@/lib/money";
import { getActiveOrg } from "@/lib/org";
import { searchParam } from "@/schemas/list-search";

export const dynamic = "force-dynamic";

export default async function UeberweisungenPage({ searchParams }: { searchParams: Promise<{ beleg?: string }> }) {
  const org = await getActiveOrg().catch(() => null);
  if (!org) return <NeedOrgNotice />;
  const beleg = searchParam((await searchParams).beleg) || null;
  const now = new Date();
  const today = berlinDateKey(now);
  const [debtor, payables, orders] = await Promise.all([debtorOf(org.id), listPayables(org.id, now, beleg ?? undefined), listOrders(org.id)]);

  return (
    <div className="space-y-6">
      <PageHeader title="Lieferanten bezahlen" subtitle="Rechnungen auswählen, Datei herunterladen, im Onlinebanking hochladen und freigeben. Hier wird nichts überwiesen." />
      {debtor.iban === null ? (
        <p role="alert" className="rounded-md bg-seal-tint/12 px-4 py-3 text-sm text-ink">
          Für die Datei fehlt noch die IBAN deines Kontos.{" "}
          <AllowedLink href="/einstellungen" className="font-medium text-pen hover:underline">
            In den Stammdaten eintragen
          </AllowedLink>
        </p>
      ) : payables.rows.length === 0 ? (
        <EmptyState text="Es ist keine Rechnung offen." action={{ label: "Zu den Belegen", href: "/eingang" }} />
      ) : (
        <>
          <TransferPicker rows={payables.rows} today={today} maxDay={addIsoDays(today, MAX_DAYS_AHEAD)} preselected={beleg} requestKey={randomUUID()} />
          {payables.total > payables.rows.length ? <p className="text-sm text-ink-muted">Zu sehen sind die {payables.rows.length} dringendsten von {payables.total} offenen Rechnungen.</p> : null}
        </>
      )}
      {orders.length > 0 ? (
        <Card title="Erstellte Dateien">
          <ul className="divide-y divide-rule">
            {orders.map((o) => {
              const open = o.items.filter((i) => i.state === "PREPARED").length;
              return (
                <li key={o.id}>
                  <AllowedLink href={`/buchhaltung/ueberweisungen/${o.id}`} className="flex min-h-12 items-center justify-between gap-3 py-2 text-sm hover:bg-well">
                    <span className="min-w-0">
                      <span className="block font-medium text-ink">{orderTitle(o)}</span>
                      <span className="text-ink-muted">{o.status === "REVERTED" ? "zurückgenommen" : open === 0 ? "bezahlt" : open === o.itemCount ? "Zahlung noch nicht gefunden" : `${open} noch nicht bezahlt`}</span>
                    </span>
                    <span className="tabular shrink-0 font-medium">{formatCents(o.totalCents)}</span>
                  </AllowedLink>
                </li>
              );
            })}
          </ul>
        </Card>
      ) : null}
    </div>
  );
}
