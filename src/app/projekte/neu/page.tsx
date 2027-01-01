import { NeedOrgNotice } from "@/components/NeedOrgNotice";
import { PageContainer } from "@/components/PageContainer";
import { PageHeader } from "@/components/PageHeader";
import { ProjectForm } from "@/components/project/ProjectForm";
import { dbInternal } from "@/lib/db";
import { getActiveOrg } from "@/lib/org";

export const dynamic = "force-dynamic";

export default async function ProjektNeuPage({ searchParams }: { searchParams: Promise<{ kunde?: string }> }) {
  const org = await getActiveOrg().catch(() => null);
  if (!org) return <NeedOrgNotice />;
  // `?kunde=` (Kundenseite) belegt den Kunden vor; eine fremde Id zählt nicht.
  const { kunde } = await searchParams;
  const customer = typeof kunde === "string" && kunde !== "" ? await dbInternal.customer.findFirst({ where: { id: kunde, orgId: org.id }, select: { id: true } }) : null;
  return (
    <PageContainer width="form">
      <PageHeader title="Projekt anlegen" backHref="/projekte" backLabel="Projekte" />
      <ProjectForm initial={{ name: "", customerId: customer?.id ?? null, number: "", color: "blue", status: "ACTIVE", startOn: "", endOn: "", budgetHours: "", budgetEuro: "", rate: "", note: "" }} />
    </PageContainer>
  );
}
