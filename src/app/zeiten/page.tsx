import { NeedOrgNotice } from "@/components/NeedOrgNotice";
import { PageContainer } from "@/components/PageContainer";
import { PageHeader } from "@/components/PageHeader";
import { TimeBoard } from "@/components/time/TimeBoard";
import { doneTimes, lastRates, openTimes, runningTimer } from "@/domain/time/entries";
import { requireSessionActor } from "@/lib/auth/require-session";
import { BERLIN_TZ, berlinDateKey } from "@/lib/berlin-time";
import { getActiveOrg } from "@/lib/org";
import { effectiveTaxScheme } from "@/lib/small-business";

export const dynamic = "force-dynamic";

const DONE_LIMIT = 200;

export default async function ZeitenPage() {
  const org = await getActiveOrg().catch(() => null);
  if (!org) return <NeedOrgNotice />;
  const now = new Date();
  const [timer, open, done, rates] = await Promise.all([runningTimer(org.id, await requireSessionActor()), openTimes(org.id), doneTimes(org.id, DONE_LIMIT), lastRates(org.id)]);
  const started = timer && new Intl.DateTimeFormat("de-DE", { weekday: "short", hour: "2-digit", minute: "2-digit", timeZone: BERLIN_TZ }).format(timer.startedAt);

  return (
    <PageContainer width="form">
      <PageHeader title="Zeiten" subtitle={effectiveTaxScheme(org) === "KLEINUNTERNEHMER" ? undefined : "Stundensätze ohne Umsatzsteuer"} />
      <TimeBoard
        timer={timer && { customerName: timer.customerName, activity: timer.activity, elapsedMs: now.getTime() - timer.startedAt.getTime(), startedLabel: `${started} Uhr` }}
        open={open}
        done={done}
        rates={rates}
        today={berlinDateKey(now)}
        limitReached={done.length === DONE_LIMIT}
      />
    </PageContainer>
  );
}
