import Link from "next/link";
import { loadIncomeRefs } from "@/domain/income/refs";
import { getActiveOrg } from "@/lib/org";
import { prisma } from "@/lib/db";
import { getAccountingSettings, getAccountingStatus } from "@/domain/accounting/settings";
import { listClarifications } from "@/domain/accounting/clarify";
import { isBlockedReason } from "@/domain/accounting/clarify-texts";
import { getTimeliness } from "@/domain/accounting/timeliness";
import { ClarifyList } from "@/components/accounting/ClarifyList";
import { ZeroRateQuestions } from "@/components/accounting/ZeroRateQuestions";
import { openZeroRateQuestions } from "@/domain/accounting/zero-rate";
import { missingOssAccounts } from "@/domain/oss/settings";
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

  const [list, accounts, timeliness, status, zeroRate, ossGaps] = await Promise.all([
    listClarifications(org.id, { limit: 200, ...(reason !== null ? { reason } : {}) }),
    prisma.ledgerAccount.findMany({ where: { orgId: org.id, archived: false }, select: { number: true, name: true, systemKey: true, kind: true }, orderBy: { number: "asc" }, take: 5000 }),
    getTimeliness(org.id, { now: new Date() }),
    getAccountingStatus(org.id),
    openZeroRateQuestions(org.id),
    missingOssAccounts(org.id),
  ]);
  const systemGaps = [...status.missingAccounts.system, ...status.missingAccounts.optional, ...ossGaps].map((g) => ({ systemKey: g.systemKey, name: g.name, kind: g.kind }));

  // Zahlungsaufgaben: Buchungen der zugehörigen Rechnung, deren offenen Posten eine Zeile ausgleichen kann.
  const paymentIds = list.items.filter((i) => i.origin === "PAYMENT").map((i) => i.originId);
  const payments = paymentIds.length > 0 ? await prisma.payment.findMany({ where: { id: { in: paymentIds }, invoice: { orgId: org.id } }, select: { id: true, invoiceId: true } }) : [];
  const entries =
    payments.length > 0
      ? await prisma.journalEntry.findMany({
          where: { orgId: org.id, origin: "INVOICE", originId: { in: payments.map((p) => p.invoiceId) }, reversesEntryId: null, reversedBy: { is: null } },
          select: { id: true, seq: true, fiscalYear: true, originId: true },
        })
      : [];
  const settleFor = (paymentId: string): { id: string; label: string }[] => {
    const invoiceId = payments.find((p) => p.id === paymentId)?.invoiceId;
    return entries.filter((e) => e.originId === invoiceId).map((e) => ({ id: e.id, label: `Rechnungsbuchung ${e.seq}/${e.fiscalYear}` }));
  };
  // Dasselbe fuer Zahlungen zu Einnahmen ohne eigene Rechnung.
  const incomeRefsById = await loadIncomeRefs(org.id, list.items.filter((i) => i.origin === "INCOME_PAYMENT").map((i) => i.originId));
  const incomeEntries =
    incomeRefsById.size > 0
      ? await prisma.journalEntry.findMany({
          where: { orgId: org.id, origin: "INCOME", originId: { in: [...incomeRefsById.values()].map((r) => r.id) }, reversesEntryId: null, reversedBy: { is: null } },
          select: { id: true, seq: true, fiscalYear: true, originId: true },
        })
      : [];
  const settleIncome = (paymentId: string): { id: string; label: string }[] =>
    incomeEntries.filter((e) => e.originId === incomeRefsById.get(paymentId)?.id).map((e) => ({ id: e.id, label: `Buchung der Einnahme ${e.seq}/${e.fiscalYear}` }));
  const rows = list.items.map((i) => ({ ...toClarifyRowDto(i), ...(i.origin === "PAYMENT" ? { settleOptions: settleFor(i.originId) } : i.origin === "INCOME_PAYMENT" ? { settleOptions: settleIncome(i.originId) } : {}) }));

  return (
    <div className="space-y-6">
      <h1 className="text-[1.75rem] font-bold leading-tight tracking-[-0.02em]">Buchungen klären</h1>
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
      <ZeroRateQuestions questions={zeroRate} />
      <TimelinessCard view={timeliness} />
      <ClarifyList rows={rows} counts={list.counts} reason={reason} accounts={accounts} systemGaps={systemGaps} enabled={enabled} />
      {list.nextCursor && <p className="text-xs text-ink-muted">Es werden die ersten 200 Aufgaben angezeigt; nach dem Erledigen erscheinen weitere.</p>}
    </div>
  );
}
