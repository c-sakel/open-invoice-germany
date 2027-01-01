import { randomUUID } from "node:crypto";
import Link from "next/link";
import { getActiveOrg } from "@/lib/org";
import { prisma } from "@/lib/db";
import { berlinDateKey } from "@/lib/berlin-time";
import { getAccountingSettings } from "@/domain/accounting/settings";
import { listBankRuleHits, listBankRules } from "@/domain/accounting/bank/rules";
import { listLearnedSuppliers } from "@/domain/accounting/incoming/supplier-rule";
import { LearnedSuppliers } from "@/components/accounting/bank/LearnedSuppliers";
import { SettingsTabs } from "@/components/SettingsTabs";
import { Card } from "@/components/ui/Card";
import { defaultTaxCodeFor } from "@/domain/accounting/tax-code/small-business";
import { BankRuleForm } from "@/components/accounting/bank/BankRuleForm";
import { BankRuleTable, type BankRuleRowDto } from "@/components/accounting/bank/BankRuleTable";
import { BankRuleHits } from "@/components/accounting/bank/BankRuleHits";
import { ACCOUNTING_DISCLAIMER } from "@/components/accounting/accounting-ui";

export const dynamic = "force-dynamic";

const DIRECTION_ORDER: Readonly<Record<string, number>> = { EXPENSE: 0, INCOME: 1, PRIVATE: 2, TRANSFER: 3, TAX: 4, ASSET: 5 };

export default async function BankRulesPage() {
  const org = await getActiveOrg();
  const settings = await getAccountingSettings(org.id);
  const setUp = settings.setupCompletedAt !== null;
  const enabled = setUp && settings.enabled;
  const learned = setUp ? await listLearnedSuppliers(org.id) : [];
  const [rules, hits, categories] = setUp
    ? await Promise.all([
        listBankRules(org.id, { includeArchived: true }),
        listBankRuleHits(org.id, { limit: 100 }),
        prisma.bookingCategory.findMany({
          where: { orgId: org.id, archived: false, ledgerAccountId: { not: null } },
          select: { key: true, name: true, direction: true, defaultTaxCode: true },
        }),
      ])
    : [[], [], []];
  categories.sort((a, b) => (DIRECTION_ORDER[a.direction] ?? 9) - (DIRECTION_ORDER[b.direction] ?? 9) || a.name.localeCompare(b.name, "de"));
  const rows: BankRuleRowDto[] = rules.map((r) => ({
    id: r.id,
    name: r.name,
    priority: r.priority,
    direction: r.direction,
    textContains: r.textContains,
    amountMinCents: r.amountMinCents,
    amountMaxCents: r.amountMaxCents,
    categoryKey: r.categoryKey,
    taxCode: r.taxCode,
    enabled: r.enabled,
    hasAccountIban: r.accountIbanMasked !== null,
    hasCounterpartyIban: r.hasCounterpartyIban,
    archived: r.archived,
    accountIbanMasked: r.accountIbanMasked,
    autoBook: r.autoBook,
    autoBookMaxCents: r.autoBookMaxCents,
    autoBookEnabledDay: r.autoBookEnabledAt ? berlinDateKey(r.autoBookEnabledAt) : null,
  }));

  return (
    <div className="space-y-6">
      <SettingsTabs active="bankregeln" />
      <h1 className="text-[1.75rem] font-bold leading-tight tracking-[-0.02em]">Bankregeln</h1>
      <p className="max-w-3xl text-sm text-ink-soft">
        {ACCOUNTING_DISCLAIMER} Eine Regel schlägt für passende Bankumsätze eine Kategorie vor. Die automatische Buchung ist je Regel standardmäßig aus und lässt sich nur hier einschalten, mit Obergrenze und Bestätigung.
      </p>
      {!setUp ? (
        <p className="rounded-[var(--radius-card)] bg-well px-4 py-3 text-sm">
          Die Buchhaltung ist noch nicht eingerichtet.{" "}
          <Link href="/einstellungen/buchhaltung" className="font-medium text-pen hover:underline">
            Zur Einrichtung
          </Link>
        </p>
      ) : (
        <>
          {!enabled && <p className="rounded-[var(--radius-card)] bg-well px-4 py-3 text-sm">Die Buchhaltung ist nicht eingeschaltet. Regeln lassen sich erst nach dem Einschalten ändern.</p>}
          <BankRuleTable rules={rows} categories={categories} enabled={enabled} />
          <Card title="Regel anlegen">
            <BankRuleForm categories={categories.map((c) => ({ ...c, defaultTaxCode: defaultTaxCodeFor(c.defaultTaxCode, org.smallBusiness) }))} initialKey={randomUUID()} enabled={enabled} />
          </Card>
          <Card title="Gelernte Vorschläge für Belege">
            <p className="mb-3 max-w-3xl text-sm text-ink-soft">
              Für neue Belege schlägt die App vor, was bei den letzten fünf Buchungen desselben Lieferanten am häufigsten war, oder die feste Vorgabe „immer so“ vom Beleg. Gebucht wird nie von selbst. „Vergessen“ ändert keine Buchung.
            </p>
            <LearnedSuppliers rows={learned} enabled={enabled} />
          </Card>
          <section aria-label="Trefferprotokoll" className="space-y-2">
            <h2 className="text-[0.9375rem] font-semibold">Trefferprotokoll</h2>
            <BankRuleHits
              rules={rules.map((r) => ({ id: r.id, name: r.name }))}
              hits={hits.map((h) => ({ id: h.id, ruleId: h.ruleId, outcome: h.outcome, reasonCode: h.reasonCode, day: berlinDateKey(h.createdAt) }))}
            />
          </section>
        </>
      )}
    </div>
  );
}
