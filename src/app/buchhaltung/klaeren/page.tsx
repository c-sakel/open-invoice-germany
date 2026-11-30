import Link from "next/link";
import { getActiveOrg } from "@/lib/org";
import { prisma } from "@/lib/db";
import { getAccountingSettings } from "@/domain/accounting/settings";
import { listClarifications } from "@/domain/accounting/clarify";
import { isBlockedReason } from "@/domain/accounting/clarify-texts";
import { getTimeliness } from "@/domain/accounting/timeliness";
import { ClarifyList } from "@/components/accounting/ClarifyList";
import { TimelinessCard } from "@/components/accounting/TimelinessCard";
import { ACCOUNTING_DISCLAIMER, toClarifyRowDto } from "@/components/accounting/accounting-ui";

export const dynamic = "force-dynamic";

type SearchParams = Record<string, string | string[] | undefined>;

export default async function ClarifyPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const org = await getActiveOrg();
  const sp = await searchParams;
  const raw = Array.isArray(sp.reason) ? sp.reason[0] : sp.reason;
  const reason = raw !== undefined && isBlockedReason(raw) ? raw : null;
  const settings = await getAccountingSettings(org.id);
  const setUp = settings.setupCompletedAt !== null;
  const enabled = setUp && settings.enabled;

  const [list, accounts, timeliness] = await Promise.all([
    listClarifications(org.id, { limit: 200, ...(reason !== null ? { reason } : {}) }),
    prisma.ledgerAccount.findMany({ where: { orgId: org.id, archived: false }, select: { number: true, name: true }, orderBy: { number: "asc" }, take: 5000 }),
    getTimeliness(org.id, { now: new Date() }),
  ]);

  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-bold tracking-tight">Buchungen klären</h1>
      <p className="max-w-3xl text-sm text-ink-soft">
        {ACCOUNTING_DISCLAIMER} Hier stehen Vorgänge, die nicht automatisch gebucht werden konnten oder noch auf den Buchungslauf warten.
      </p>
      {!setUp && (
        <p className="rounded-[var(--radius-card)] bg-well px-4 py-3 text-sm">
          Die Buchhaltung ist noch nicht eingerichtet.{" "}
          <Link href="/einstellungen/buchhaltung" className="font-medium text-pen hover:underline">
            Zur Einrichtung
          </Link>
        </p>
      )}
      <TimelinessCard view={timeliness} />
      <ClarifyList rows={list.items.map(toClarifyRowDto)} counts={list.counts} reason={reason} accounts={accounts} enabled={enabled} />
      {list.nextCursor && <p className="text-xs text-ink-muted">Es werden die ersten 200 Aufgaben angezeigt; nach dem Erledigen erscheinen weitere.</p>}
    </div>
  );
}
