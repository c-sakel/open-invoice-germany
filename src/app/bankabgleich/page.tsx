import { IfAllowed, IfReadOnly } from "@/components/auth/RoleProvider";
import { PageContainer } from "@/components/PageContainer";
import { PageHeader } from "@/components/PageHeader";
import { buttonClass } from "@/components/ui/Button";
import { getActiveOrg } from "@/lib/org";
import { EmptyState } from "@/components/ui/EmptyState";
import { AllowedLink } from "@/components/auth/AllowedLink";
import { ListSearch } from "@/components/list/ListSearch";
import { searchParam } from "@/schemas/list-search";
import { BANK_DIRECTION_FILTERS, BANK_TABS, bankFilterWhere, listBankPage, type BankDirectionFilter, type BankTab } from "@/domain/bank/list";
import { recordedNotes } from "@/domain/bank/recorded";
import { returnSuggestionsForRows } from "@/domain/bank/return";
import { suggestionsForPage } from "@/domain/bank/suggest";
import { BankTransactionTable } from "@/components/bank/BankTransactionTable";
import { BankUploadForm } from "@/components/bank/BankUploadForm";
import { BANK_DISCLAIMER, bankOrigin, toBankRowView } from "@/components/bank/bank-view";
import { loadBankCatalog, loadRowAccounting } from "@/components/bank/bank-accounting-core";
import { BalanceCheckCard } from "@/components/bank/BalanceCheckCard";
import { bankProposals, openProposals } from "@/domain/accounting/bank/proposal";
import { getBalanceCheck } from "@/domain/accounting/bank/balance-check";
import { countMissingReceipts } from "@/domain/accounting/bank/receipts";
import { dbInternal } from "@/lib/db";
import { formatIsoDayDe, isIsoDay } from "@/lib/iso-day";
import { loadBankFetchSettings } from "@/domain/bank-fetch/settings";
import { loadClientConnections } from "@/components/bank-fetch/bank-fetch-core";
import { BankFetchSection } from "@/components/bank-fetch/BankFetchSection";
import { BankAccountBar } from "@/components/bank-fetch/BankAccountBar";
import { ConnectBankWizard } from "@/components/bank-fetch/ConnectBankWizard";
import { FetchNowButton } from "@/components/bank-fetch/FetchNowButton";
import { loadConnectState } from "@/components/bank-fetch/connect-state";
import { loadBankOverview } from "@/domain/bank-fetch/overview";

export const dynamic = "force-dynamic";

/** Reiter frueherer Fassungen (gespeicherte Lesezeichen). */
const FORMER_TABS: Record<string, BankTab> = { PARTIAL: "OPEN", RETURN: "OPEN", MATCHED: "DONE", IGNORED: "DONE" };

export default async function BankabgleichPage({ searchParams }: { searchParams: Promise<{ tab?: string; page?: string; dir?: string; q?: string; konto?: string; von?: string; bis?: string }> }) {
  const { tab: rawTab, page: rawPage, dir: rawDir, q: rawQ, konto: rawAccount, von, bis } = await searchParams;
  const days = { from: von && isIsoDay(von) ? von : undefined, to: bis && isIsoDay(bis) ? bis : undefined };
  const q = searchParam(rawQ);
  const org = await getActiveOrg();
  const catalog = await loadBankCatalog(org.id);
  // Die Richtung gibt es nur mit Buchhaltung (ohne sie werden nur Eingaenge gespeichert).
  const direction: BankDirectionFilter = catalog.enabled ? (BANK_DIRECTION_FILTERS.find((d) => d === rawDir) ?? "ALL") : "ALL";
  const overview = await loadBankOverview(org.id);
  const accountIban = rawAccount === undefined ? undefined : overview.ibanByKey.get(rawAccount);
  const account = accountIban === undefined ? undefined : rawAccount;
  const review = await openProposals(org.id, bankFilterWhere(direction, q, accountIban, days));
  // Ohne Wahl in der Adresse: erst die Vorschlaege, sonst alles Offene.
  const chosen = BANK_TABS.find((t) => t === rawTab) ?? (rawTab !== undefined && Object.hasOwn(FORMER_TABS, rawTab) ? FORMER_TABS[rawTab] : undefined);
  const tab: BankTab = chosen ?? (review.ids.length > 0 ? "REVIEW" : "OPEN");
  const data = await listBankPage(org.id, tab, Number(rawPage ?? "1"), direction, q, review.ids, accountIban, days);
  const proposals = await review.describe(data.rows.map((r) => r.id));
  if (review.truncated) {
    const older = data.rows.filter((r) => (r.status === "OPEN" || r.status === "PARTIAL") && !proposals.has(r.id)).map((r) => r.id);
    for (const [id, p] of await bankProposals(org.id, older)) proposals.set(id, p);
  }
  const extras = await loadRowAccounting(org.id, data.rows.map((r) => r.id), catalog.enabled);

  const recorded = await recordedNotes(org.id, data.rows.map((r) => r.id));
  const suggestions = await suggestionsForPage(org.id, data.rows.filter((r) => r.direction === "CRDT" && extras.kinds.get(r.id) !== "OWN_RETURN").map((r) => r.id));
  const returnsById = await returnSuggestionsForRows(
    org.id,
    data.rows.filter((r) => r.status === "RETURN" && r.direction === "DBIT").map((r) => r.id),
  );
  const imports = await dbInternal.bankStatementImport.findMany({
    where: { orgId: org.id, id: { in: [...new Set(data.rows.map((r) => r.importId))] } },
    select: { id: true, origin: true },
  });
  const originById = new Map(imports.map((i) => [i.id, bankOrigin(i.origin)]));
  const rows = data.rows.map((r) => ({
    ...toBankRowView(r, data.matches.filter((m) => m.transactionId === r.id), suggestions.get(r.id) ?? [], returnsById.get(r.id) ?? []),
    origin: originById.get(r.importId),
    proposal: proposals.get(r.id) ?? null,
    kind: extras.kinds.get(r.id) ?? ("REGULAR" as const),
    assignments: extras.assignments.get(r.id) ?? [],
    recorded: recorded.get(r.id) ?? null,
    ...(catalog.enabled
      ? { debitSuggestions: extras.debit.get(r.id) ?? [], ruleSuggestion: extras.rules.get(r.id) ?? null, learnedSuggestion: extras.learned.get(r.id) ?? null }
      : {}),
  }));
  const fetchSettings = await loadBankFetchSettings(org.id);
  const connections = fetchSettings.productIdConfigured ? await loadClientConnections(org.id) : [];

  const [balance, missing] = catalog.enabled ? await Promise.all([getBalanceCheck(org.id), countMissingReceipts(org.id, 0, new Date())]) : [null, 0];

  // „Noch nie etwas eingelesen“ ist etwas anderes als „alles zugeordnet“ (die Zaehler gelten nur fuer Suche und Richtung).
  const empty = data.counts.ALL === 0 && (await dbInternal.bankTransaction.count({ where: { orgId: org.id }, take: 1 })) === 0;

  const connectState = await loadConnectState(org.id);
  const feeds = connectState.onlineConnected || connectState.paypalConnected;
  const hrefOf = (key: string | null): string => {
    const params = new URLSearchParams({ ...(chosen ? { tab: chosen } : {}), ...(direction === "ALL" ? {} : { dir: direction }), ...(q ? { q } : {}), ...(key ? { konto: key } : {}), ...(days.from ? { von: days.from } : {}), ...(days.to ? { bis: days.to } : {}) });
    return params.size > 0 ? `/bankabgleich?${params.toString()}` : "/bankabgleich";
  };

  return (
    <PageContainer width="wide">
      <div className="space-y-5">
        <PageHeader
          title="Bank"
          subtitle={catalog.enabled ? `Zahlungen prüfen und buchen. ${BANK_DISCLAIMER}` : "Zahlungseingänge den Rechnungen zuordnen. Gebucht wird nur, was du annimmst."}
          actions={
            empty ? undefined : (
              <IfAllowed href="/bankabgleich/verbinden">
                <AllowedLink hide href="/bankabgleich/verbinden" className={buttonClass(feeds || connections.length > 0 ? "secondary" : "primary")}>
                  Konto verbinden
                </AllowedLink>
              </IfAllowed>
            )
          }
        />
        {overview.accounts.length > 0 ? <BankAccountBar accounts={overview.accounts} selected={account ?? null} hrefOf={hrefOf} /> : null}
        <IfAllowed>
          <div className="flex flex-wrap items-start gap-2 empty:hidden">
            {feeds ? <FetchNowButton /> : null}
            <BankFetchSection connections={connections} />
            {empty ? null : (
              <details className="min-w-0 text-sm open:w-full">
                <summary className={`${buttonClass("secondary")} cursor-pointer list-none [&::-webkit-details-marker]:hidden`}>Datei hochladen</summary>
                <div className="mt-3 card p-4">
                  <BankUploadForm accountingEnabled={catalog.enabled} />
                </div>
              </details>
            )}
          </div>
        </IfAllowed>
        {empty ? (
          <>
            <IfAllowed>
              <ConnectBankWizard state={connectState} empty />
            </IfAllowed>
            <IfReadOnly>
              <EmptyState text="Noch keine Umsätze. Der Inhaber kann ein Konto verbinden." />
            </IfReadOnly>
          </>
        ) : (
          <>
            {catalog.enabled && missing > 0 && (
              <p role="status" className="rounded-md bg-seal-tint/12 px-3 py-2 text-sm text-seal">
                Bei {missing} {missing === 1 ? "Buchung" : "Buchungen"} fehlt noch ein Beleg.{" "}
                <AllowedLink href="/buchhaltung/belege-fehlen" className="font-medium underline">
                  Belege fehlen
                </AllowedLink>
              </p>
            )}
            {(days.from || days.to) && (
              <p className="text-sm text-ink-soft">{`Umsätze ${[days.from && `vom ${formatIsoDayDe(days.from)}`, days.to && `bis ${formatIsoDayDe(days.to)}`].filter(Boolean).join(" ")}.`}</p>
            )}
            <BankTransactionTable
              q={q}
              account={account}
              days={days}
              search={<ListSearch basePath="/bankabgleich" q={q} placeholder="Name, Zweck, IBAN oder Betrag" keep={{ tab: chosen, dir: direction === "ALL" ? undefined : direction, konto: account, von: days.from, bis: days.to }} />}
              rows={rows}
              tab={tab}
              counts={data.counts}
              page={data.page}
              pageCount={data.pageCount}
              accounting={catalog.enabled ? { catalog, direction } : null}
              reviewTruncated={review.truncated}
            />
          </>
        )}
        {balance && !empty && (
          <details open={data.counts.OPEN === 0 && balance.accounts.some((a) => a.status === "DEVIATION")} className="card p-4 text-sm">
            <summary className="cursor-pointer font-medium text-ink">Stimmt der Kontostand?</summary>
            <div className="mt-3">
              <BalanceCheckCard check={balance} />
            </div>
          </details>
        )}
      </div>
    </PageContainer>
  );
}
