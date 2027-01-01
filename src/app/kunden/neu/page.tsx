import Link from "next/link";
import { dbInternal } from "@/lib/db";
import { CustomerForm } from "@/components/forms/CustomerForm";
import { NeedOrgNotice } from "@/components/NeedOrgNotice";
import { PageContainer } from "@/components/PageContainer";
import { listPaymentMethods } from "@/domain/payment-method/manage";

export const dynamic = "force-dynamic";

export default async function NeuerKundePage() {
  const org = await dbInternal.organization.findFirst({ select: { id: true } });
  if (!org) return <NeedOrgNotice />;

  const paymentMethods = (await listPaymentMethods(org.id)).filter((m) => m.isActive);

  return (
    <PageContainer width="form">
      <div className="space-y-6">
        <div className="flex flex-col items-start gap-0.5">
          <Link href="/kunden" className="text-sm text-ink-muted hover:text-ink">
            ← Kunden
          </Link>
          <h1 className="text-[1.75rem] font-bold leading-tight tracking-[-0.02em]">Neuer Kunde</h1>
        </div>
        <CustomerForm paymentMethods={paymentMethods} />
      </div>
    </PageContainer>
  );
}
