import { notFound } from "next/navigation";
import { PageContainer } from "@/components/PageContainer";
import { PageHeader } from "@/components/PageHeader";
import { ProjectForm } from "@/components/project/ProjectForm";
import { NotFoundError } from "@/domain/errors";
import { projectLabel } from "@/domain/project/label";
import { getProject, projectUseCount } from "@/domain/project/manage";
import { clockDuration } from "@/domain/time/calc";
import { fromCents } from "@/lib/editor/parse";
import { getActiveOrg } from "@/lib/org";
import { PROJECT_COLORS } from "@/schemas/project";

export const dynamic = "force-dynamic";

export default async function ProjektBearbeitenPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const org = await getActiveOrg();
  const p = await getProject(org.id, id).catch((e: unknown) => {
    if (e instanceof NotFoundError) notFound();
    throw e;
  });
  const cents = (v: number | null): string => (v === null ? "" : fromCents(v));
  return (
    <PageContainer width="form">
      <PageHeader title="Projekt bearbeiten" backHref={`/projekte/${id}`} backLabel={projectLabel(p)} />
      <ProjectForm
        id={id}
        deletable={(await projectUseCount(org.id, id)) === 0}
        initial={{
          name: p.name, customerId: p.customerId, number: p.number ?? "", color: PROJECT_COLORS.find((c) => c === p.color) ?? "gray", status: p.status, startOn: p.startOn ?? "", endOn: p.endOn ?? "",
          budgetHours: p.budgetMinutes === null ? "" : p.budgetMinutes % 60 === 0 ? String(p.budgetMinutes / 60) : clockDuration(p.budgetMinutes),
          budgetEuro: cents(p.budgetCents), rate: cents(p.rateCents), note: p.note ?? "",
        }}
      />
    </PageContainer>
  );
}
