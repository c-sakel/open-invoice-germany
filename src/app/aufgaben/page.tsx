import Link from "next/link";
import { NeedOrgNotice } from "@/components/NeedOrgNotice";
import { PageContainer } from "@/components/PageContainer";
import { PageHeader } from "@/components/PageHeader";
import { DoneTasks } from "@/components/task/DoneTasks";
import { TaskForm } from "@/components/task/TaskForm";
import { TaskGroups } from "@/components/task/TaskGroups";
import { Card } from "@/components/ui/Card";
import type { TaskDue } from "@/domain/task/due";
import { doneTasks, openTasks } from "@/domain/task/tasks";
import { projectFilterOptions } from "@/domain/project/manage";
import { defaultYearEndYear } from "@/domain/year-end/checklist";
import { taskWhere } from "@/domain/user-access/visible";
import { pageRights } from "@/lib/auth/viewer-access";
import { berlinDateKey, berlinParts } from "@/lib/berlin-time";
import { formatIsoDayDe } from "@/lib/iso-day";
import { getActiveOrg } from "@/lib/org";

export const dynamic = "force-dynamic";

const GROUPS: readonly { key: TaskDue; title: string }[] = [
  { key: "OVERDUE", title: "Überfällig" },
  { key: "TODAY", title: "Heute" },
  { key: "LATER", title: "Später" },
  { key: "NONE", title: "Ohne Datum" },
];
const DONE_LIMIT = 50;

export default async function AufgabenPage() {
  const org = await getActiveOrg().catch(() => null);
  if (!org) return <NeedOrgNotice />;
  const now = new Date();
  const may = await pageRights();
  const visible = taskWhere(may);
  const [open, done, projects] = await Promise.all([
    openTasks(org.id, now, undefined, visible),
    doneTasks(org.id, DONE_LIMIT, visible),
    may.write("PROJEKTE") ? projectFilterOptions(org.id) : [],
  ]);
  const { month } = berlinParts(now);

  return (
    <PageContainer width="form">
      <PageHeader title="Aufgaben" subtitle="Was du nicht vergessen willst. Am Tag der Aufgabe bekommst du eine Meldung." />
      <div className="space-y-5">
        <Card>
          <TaskForm projects={projects} />
        </Card>
        {(month === 12 || month <= 2) && may.read("STEUERN") && (
          <p className="rounded-md bg-pen-wash p-3 text-sm text-ink">
            Rund um den Jahreswechsel ist einiges zu tun.{" "}
            <Link href="/jahreswechsel" className="font-medium text-pen hover:underline">
              Checkliste {defaultYearEndYear(now)} öffnen
            </Link>
          </p>
        )}
        <Card>
          {open.length === 0 && <p className="py-4 text-center text-sm text-ink-soft">Nichts offen. Trag oben ein, woran du denken willst.</p>}
          <TaskGroups groups={GROUPS.map((g) => ({ ...g, tasks: open.filter((t) => t.due === g.key) }))} today={berlinDateKey(now)} projects={projects} />
        </Card>
        <DoneTasks
          limit={DONE_LIMIT}
          tasks={done.map((t) => ({ id: t.id, title: t.title, info: `Am ${formatIsoDayDe(berlinDateKey(t.doneAt!))}${t.doneByName ? ` von ${t.doneByName}` : ""}` }))}
        />
      </div>
    </PageContainer>
  );
}
