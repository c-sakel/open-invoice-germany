import { PageHeader } from "@/components/PageHeader";
import { getActiveOrg } from "@/lib/org";
import Link from "next/link";
import { ListSearch } from "@/components/list/ListSearch";
import { searchParam } from "@/schemas/list-search";
import { BANK_DIRECTION_FILTERS, BANK_TABS, listBankPage, type BankDirectionFilter, type BankTab } from "@/domain/bank/list";
import { returnSuggestionsForRows } from "@/domain/bank/return";
import { suggestionsForPage } from "@/domain/bank/suggest";
import { BankTransactionTable } from "@/components/bank/BankTransactionTable";
import { BankUploadForm } from "@/components/bank/BankUploadForm";
import { BANK_DISCLAIMER, toBankRowView } from "@/components/bank/bank-view";
import { loadBankCatalog, loadRowAccounting } from "@/components/bank/bank-accounting-core";
import { BalanceCheckCard } from "@/components/bank/BalanceCheckCard";
import { getBalanceCheck } from "@/domain/accounting/bank/balance-check";
import { countMissingReceipts } from "@/domain/accounting/bank/receipts";
import { dbInternal } from "@/lib/db";
import { loadBankFetchSettings } from "@/domain/bank-fetch/settings";
import { loadClientConnections } from "@/components/bank-fetch/bank-fetch-core";
import { BankFetchSection } from "@/components/bank-fetch/BankFetchSection";

export const dynamic = "force-dynamic";

export default async function BankabgleichPage({ searchParams }: { searchParams: Promise<{ tab?: string; page?: string; dir?: string; q?: string }> }) {
  const { tab: rawTab, page: rawPage, dir: rawDir, q: rawQ } = await searchParams;
  const q = searchParam(rawQ);
  const tab: BankTab = BANK_TABS.find((t) => t === rawTab) ?? "OPEN";
  const org = await getActiveOrg();
  const catalog = await loadBankCatalog(org.id);
  // Die Richtung gibt es nur mit Buchhaltung (ohne sie werden nur Eingaenge gespeichert).
  const direction: BankDirectionFilter = catalog.enabled ? (BANK_DIRECTION_FILTERS.find((d) => d === rawDir) ?? "ALL") : "ALL";
  const data = await listBankPage(org.id, tab, Number(rawPage ?? "1"), direction, q);
  const extras = await loadRowAccounting(org.id, data.rows.map((r) => r.id), catalog.enabled);

  const suggestions = await suggestionsForPage(org.id, data.rows.filter((r) => r.direction === "CRDT" && extras.kinds.get(r.id) !== "OWN_RETURN").map((r) => r.id));
  const returnsById = await returnSuggestionsForRows(
    org.id,
    data.rows.filter((r) => r.status === "RETURN" && r.direction === "DBIT").map((r) => r.id),
  );
  const imports = await dbInternal.bankStatementImport.findMany({
    where: { orgId: org.id, id: { in: [...new Set(data.rows.map((r) => r.importId))] } },
    select: { id: true, origin: true },
  });
  const originById = new Map(imports.map((i) => [i.id, i.origin === "FINTS" ? ("FINTS" as const) : ("UPLOAD" as const)]));
  const rows = data.rows.map((r) => ({
    ...toBankRowView(r, data.matches.filter((m) => m.transactionId === r.id), suggestions.get(r.id) ?? [], returnsById.get(r.id) ?? []),
    origin: originById.get(r.importId),
    kind: extras.kinds.get(r.id) ?? ("REGULAR" as const),
    ...(catalog.enabled
      ? { debitSuggestions: extras.debit.get(r.id) ?? [], ruleSuggestion: extras.rules.get(r.id) ?? null, learnedSuggestion: extras.learned.get(r.id) ?? null, assignments: extras.assignments.get(r.id) ?? [] }
      : {}),
  }));
  const fetchSettings = await loadBankFetchSettings(org.id);
  const connections = fetchSettings.productIdConfigured ? await loadClientConnections(org.id) : [];

  const [balance, missing] = catalog.enabled ? await Promise.all([getBalanceCheck(org.id), countMissingReceipts(org.id, 0, new Date())]) : [null, 0];

  return (
    <div className="space-y-6">
      <PageHeader
        title="Bankabgleich"
        subtitle={
          catalog.enabled
            ? `Kontoauszug (CAMT) importieren, Zahlungseingänge den Rechnungen und Belastungen Belegen, Kategorien oder der Kasse zuordnen. ${BANK_DISCLAIMER}`
            : "Kontoauszug (CAMT) importieren und Zahlungseingänge den Rechnungen zuordnen. Es wird nie automatisch gebucht."
        }
      />
      <BankFetchSection connections={connections} />
      <BankUploadForm accountingEnabled={catalog.enabled} />
      {balance && <BalanceCheckCard check={balance} />}
      {catalog.enabled && missing > 0 && (
        <p role="status" className="rounded-md border border-seal/30 bg-seal/10 px-3 py-2 text-sm text-seal">
          {missing} Buchung(en) mit Belegpflicht ohne Beleg.{" "}
          <Link href="/buchhaltung/belege-fehlen" className="font-medium underline">
            Belege fehlen
          </Link>
        </p>
      )}
      <ListSearch
        basePath="/bankabgleich"
        q={q}
        placeholder="Suche nach Name, IBAN, Verwendungszweck, Betrag…"
        keep={{ tab: tab === "OPEN" ? undefined : tab, dir: direction === "ALL" ? undefined : direction }}
      />
      <BankTransactionTable
        q={q}
        rows={rows}
        tab={tab}
        counts={data.counts}
        page={data.page}
        pageCount={data.pageCount}
        accounting={catalog.enabled ? { catalog, direction } : null}
      />
    </div>
  );
}
