import Link from "next/link";
import { IfAllowed } from "@/components/auth/RoleProvider";
import { NeedOrgNotice } from "@/components/NeedOrgNotice";
import { PageContainer } from "@/components/PageContainer";
import { PageHeader } from "@/components/PageHeader";
import { FilterBar, type FilterField } from "@/components/list/FilterBar";
import { Pagination } from "@/components/list/Pagination";
import { ProjectCard } from "@/components/project/ProjectCard";
import { buttonClass } from "@/components/ui/Button";
import { chipClass } from "@/components/ui/chip";
import { EmptyState } from "@/components/ui/EmptyState";
import { projectFigures } from "@/domain/project/figures";
import { PROJECT_STATUS_LABEL } from "@/domain/project/label";
import { listProjects, projectCounts } from "@/domain/project/manage";
import { pageRights } from "@/lib/auth/viewer-access";
import { dbInternal } from "@/lib/db";
import { listHref } from "@/lib/list-query";
import { getActiveOrg } from "@/lib/org";
import { PROJECT_STATUSES } from "@/schemas/project";

export const dynamic = "force-dynamic";

const PAGE_SIZE = 60;
type Query = Record<string, string | string[] | undefined>;
const text = (v: string | string[] | undefined): string => (typeof v === "string" ? v.trim().slice(0, 200) : "");

export default async function ProjektePage({ searchParams }: { searchParams: Promise<Query> }) {
  const org = await getActiveOrg().catch(() => null);
  if (!org) return <NeedOrgNotice />;
  const query = await searchParams;
  const q = text(query.q);
  const status = text(query.status) === "alle" ? "ALL" : (PROJECT_STATUSES.find((s) => s === text(query.status)) ?? "ACTIVE");
  const offset = Math.max(0, Math.trunc(Number(text(query.offset))) || 0);
  const customer = text(query.kunde) === "" ? null : await dbInternal.customer.findFirst({ where: { orgId: org.id, id: text(query.kunde).slice(0, 64) }, select: { id: true, name: true } });
  const [list, counts] = await Promise.all([
    listProjects(org.id, { status, limit: PAGE_SIZE, offset, ...(q ? { q } : {}), ...(customer ? { customerId: customer.id } : {}) }),
    projectCounts(org.id),
  ]);
  const figures = await projectFigures(org.id, list.rows.map((p) => p.id));
  const may = await pageRights();
  const money = may.read("RECHNUNGEN") && may.read("BELEGE");
  const all = counts.ACTIVE + counts.PAUSED + counts.DONE;
  const params = { q: q || undefined, kunde: customer?.id, status: status === "ACTIVE" ? undefined : status === "ALL" ? "alle" : status };
  const fields: FilterField[] = [
    { type: "text", name: "q", label: "Suche", placeholder: "Name, Nummer, Kunde…" },
    { type: "combo", name: "kunde", label: "Kunde", ...(customer ? { selected: { id: customer.id, label: customer.name } } : {}) },
  ];
  const chips = [...PROJECT_STATUSES.map((s) => ({ key: s as string, label: PROJECT_STATUS_LABEL[s], count: counts[s], value: s === "ACTIVE" ? undefined : s })), { key: "ALL", label: "Alle", count: all, value: "alle" }];

  return (
    <PageContainer width="wide">
      <PageHeader
        title="Projekte"
        subtitle="Zeiten, Rechnungen, Angebote und Belege eines Auftrags an einer Stelle"
        actions={
          <IfAllowed href="/projekte/neu">
            <Link href={customer ? `/projekte/neu?kunde=${customer.id}` : "/projekte/neu"} className={buttonClass("primary")}>
              Projekt anlegen
            </Link>
          </IfAllowed>
        }
      />
      {all === 0 ? (
        <EmptyState text="Noch kein Projekt. Leg eines an, wenn du Zeiten, Belege und Rechnungen eines Auftrags zusammen sehen willst." action={{ label: "Erstes Projekt anlegen", href: "/projekte/neu" }} />
      ) : (
        <div className="space-y-4">
          <nav aria-label="Status" className="flex flex-wrap gap-2">
            {chips.map((c) => (
              <Link key={c.key} href={listHref("/projekte", { ...params, status: c.value })} aria-current={c.key === status ? "page" : undefined} className={chipClass(c.key === status)}>
                {c.label}&nbsp;<span className="tabular-nums opacity-80">{c.count}</span>
              </Link>
            ))}
          </nav>
          {all > 1 && <FilterBar basePath="/projekte" fields={fields} values={params} />}
          {list.rows.length === 0 ? (
            <EmptyState text={q || customer ? "Zu dieser Suche gibt es kein Projekt." : "Hier ist gerade kein Projekt."} />
          ) : (
            <ul className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
              {list.rows.map((p) => (
                <ProjectCard key={p.id} project={p} figures={figures.get(p.id)!} money={money} />
              ))}
            </ul>
          )}
          <Pagination basePath="/projekte" searchParams={params} total={list.total} limit={PAGE_SIZE} offset={offset} />
        </div>
      )}
    </PageContainer>
  );
}
