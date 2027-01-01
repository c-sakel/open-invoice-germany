import { AllowedLink } from "@/components/auth/AllowedLink";
import { chipClass } from "@/components/ui/chip";
import { PageHeader } from "@/components/PageHeader";
import { ListSearch } from "@/components/list/ListSearch";
import { Pagination } from "@/components/list/Pagination";
import { listHref } from "@/lib/list-query";
import { searchParam } from "@/schemas/list-search";
import { getActiveOrg } from "@/lib/org";
import { dbInternal } from "@/lib/db";
import { INBOUND_PAGE_SIZE, listInboundPage, type InboundAttachmentRow } from "@/domain/mailbox/list";
import { DISCARD_RESTORE_DAYS } from "@/domain/mailbox/limits";
import { InboundMailList, type InboundRowView } from "@/components/mailbox/InboundMailList";
import { INBOX_TABS, INBOX_TAB_LABELS, STAGING_NOTICE, parseInboxTab, tabStatuses } from "@/components/mailbox/mailbox-ui";
import { buttonClass } from "@/components/ui/Button";

export const dynamic = "force-dynamic";

const DAY_MS = 24 * 60 * 60 * 1000;

function toView(r: InboundAttachmentRow): InboundRowView {
  return {
    id: r.id,
    status: r.status,
    fileName: r.fileName,
    mime: r.mime,
    size: r.size,
    mailDate: r.receivedByMail.internalDate?.toISOString() ?? null,
    fetchedAt: r.receivedByMail.fetchedAt.toISOString(),
    senderDomain: r.receivedByMail.senderDomain,
    subject: r.receivedByMail.subject,
    preview: r.preview,
    incomingInvoiceId: r.incomingInvoiceId,
    duplicateOfIncomingId: r.duplicateOfIncomingId,
    decidedAt: r.decidedAt?.toISOString() ?? null,
    discardReason: r.discardReason,
    purged: r.purgedAt !== null,
    restoreUntil: r.status === "DISCARDED" && r.decidedAt && r.purgedAt === null ? new Date(r.decidedAt.getTime() + DISCARD_RESTORE_DAYS * DAY_MS).toISOString() : null,
    skipReason: r.skipReason,
  };
}

export default async function PostfachSichtungPage({ searchParams }: { searchParams: Promise<{ tab?: string; q?: string; offset?: string }> }) {
  const { tab: rawTab, q: rawQ, offset: rawOffset } = await searchParams;
  const q = searchParam(rawQ);
  const offset = Math.max(0, Math.floor(Number(rawOffset ?? "0")) || 0);
  const tab = parseInboxTab(rawTab);
  const org = await getActiveOrg();
  const [groups, page, settings] = await Promise.all([
    dbInternal.inboundMailAttachment.groupBy({ by: ["status"], where: { orgId: org.id }, _count: { _all: true } }),
    listInboundPage(org.id, tabStatuses(tab), { q, offset }),
    dbInternal.inboundMailboxSettings.findUnique({ where: { orgId: org.id }, select: { enabled: true } }),
  ]);
  const count = (statuses: string[]): number => groups.filter((g) => statuses.includes(g.status)).reduce((s, g) => s + g._count._all, 0);
  const keepTab = tab === "INBOX" ? undefined : tab;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Postfach"
        subtitle="Anlagen aus dem Rechnungs-Postfach sichten. Nichts wird ohne Ihre Entscheidung Teil der Belege."
        backHref="/eingang"
        backLabel="Belege"
        actions={
          <AllowedLink hide href="/einstellungen/postfach" className={buttonClass("secondary")}>
            Einstellungen
          </AllowedLink>
        }
      />
      {settings && !settings.enabled ? <p className="text-sm text-ink-muted">Der Abruf ist ausgeschaltet; vorhandene Anlagen bleiben sichtbar.</p> : null}
      <p role="note" className="max-w-3xl text-sm text-ink-soft">
        {STAGING_NOTICE}
      </p>
      <nav aria-label="Sichtung" className="flex flex-wrap gap-2 text-sm">
        {INBOX_TABS.map((t) => (
          <AllowedLink
            key={t}
            href={listHref("/eingang/postfach", { tab: t === "INBOX" ? undefined : t, q })}
            aria-current={t === tab ? "page" : undefined}
            className={chipClass(t === tab)}
          >
            {INBOX_TAB_LABELS[t]} ({count(tabStatuses(t))})
          </AllowedLink>
        ))}
      </nav>
      <ListSearch basePath="/eingang/postfach" q={q} placeholder="Suche nach Dateiname, Betreff, Absender-Domain…" keep={{ tab: keepTab }} />
      <InboundMailList key={`${tab}:${q}:${offset}`} rows={page.rows.map(toView)} tab={tab} />
      <Pagination basePath="/eingang/postfach" searchParams={{ tab: keepTab, q }} total={page.total} limit={INBOUND_PAGE_SIZE} offset={offset} />
    </div>
  );
}
