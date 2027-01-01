import Link from "next/link";
import { notFound } from "next/navigation";
import { getActiveOrg } from "@/lib/org";
import { dbInternal } from "@/lib/db";
import { SettingsTabs } from "@/components/SettingsTabs";
import { PaymentMethodForm } from "@/components/forms/PaymentMethodForm";

export const dynamic = "force-dynamic";

export default async function PaymentMethodEditPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const org = await getActiveOrg();

  const method = id === "neu" ? null : await dbInternal.paymentMethod.findFirst({ where: { id, orgId: org.id } });
  if (id !== "neu" && !method) notFound();

  return (
    <div className="space-y-6">
      <SettingsTabs active="zahlungsmethoden" />
      <div className="flex flex-col items-start gap-0.5">
        <Link href="/einstellungen/zahlungsmethoden" className="text-sm text-ink-muted hover:text-ink">
          ← Zahlungsmethoden
        </Link>
        <h1 className="text-[1.75rem] font-bold leading-tight tracking-[-0.02em]">{method ? "Zahlungsmethode bearbeiten" : "Neue Zahlungsmethode"}</h1>
      </div>

      <PaymentMethodForm method={method} />
    </div>
  );
}
