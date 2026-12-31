import Link from "next/link";
import { notFound } from "next/navigation";
import { dbInternal, prisma } from "@/lib/db";
import { getActiveOrg } from "@/lib/org";
import { creditCapCents, openAmountCents } from "@/domain/invoice/amounts";
import { creditableRestCents, loadCreditedService } from "@/domain/invoice/credit-rest";
import type { TaxBreakdownEntry } from "@/lib/tax";
import { PartialCreditForm } from "@/components/PartialCreditForm";

export const dynamic = "force-dynamic";

export default async function TeilgutschriftPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const org = await getActiveOrg();
  const inv = await prisma.invoice.findFirst({
    where: { id, orgId: org.id },
    include: { lines: { orderBy: { position: "asc" } } },
  });
  if (!inv) notFound();

  if (inv.status === "CANCELLED") {
    return (
      <div className="rounded-lg border border-seal/30 bg-seal/10 p-6 text-sm text-seal">
        Die Rechnung {inv.number} ist storniert — eine Teilgutschrift ist nicht mehr möglich.
      </div>
    );
  }

  if (inv.status === "DRAFT") {
    return (
      <div className="rounded-lg border border-seal/30 bg-seal/10 p-6 text-sm text-seal">
        Eine Teilgutschrift ist erst nach dem Festschreiben möglich.
      </div>
    );
  }

  const credited = await loadCreditedService(dbInternal, inv);
  const remainingCents = creditableRestCents(inv, credited);
  const rates = (JSON.parse(inv.taxBreakdownJson) as TaxBreakdownEntry[]).map(({ taxCategory, taxRate, netCents }) => ({ taxCategory, taxRate, netCents }));

  // Teilgutschrift nur ueber ITEM-Positionen — HEADING/TEXT/SUBTOTAL tragen keinen Betrag
  // und werden hier nicht angeboten (§8, K1).
  const items = inv.lines.filter((l) => l.lineType === "ITEM");
  const adjustments = {
    lineNetCents: items.reduce((sum, l) => sum + l.lineNetCents, 0),
    discountPermille: inv.documentDiscountPermille,
    discountCents: inv.documentDiscountCents,
    chargePermille: inv.documentChargePermille,
    chargeCents: inv.documentChargeCents,
  };

  return (
    <div className="space-y-6">
      <div className="flex items-center gap-3">
        <Link href={`/rechnungen/${id}`} className="text-sm text-ink-muted hover:text-ink">
          ← Rechnung {inv.number}
        </Link>
        <h1 className="text-[26px] font-semibold leading-tight tracking-tight">Teilgutschrift</h1>
      </div>
      <PartialCreditForm invoiceId={id} remainingCents={remainingCents} openCents={openAmountCents(inv)} currency={inv.currency} fxRateMissing={inv.currency !== "EUR" && inv.fxRateMicros == null} items={items} adjustments={adjustments} rest={{ grossCents: creditCapCents(inv), roundingCents: inv.roundingCents, rates, credited }} />
    </div>
  );
}
