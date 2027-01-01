import { AllowedLink } from "@/components/auth/AllowedLink";
import { randomUUID } from "node:crypto";
import { getActiveOrg } from "@/lib/org";
import { prisma } from "@/lib/db";
import { berlinDateKey } from "@/lib/berlin-time";
import { getAccountingSettings } from "@/domain/accounting/settings";
import { defaultTaxCodeFor } from "@/domain/accounting/tax-code/small-business";
import { ManualEntryForm } from "@/components/accounting/ManualEntryForm";
import { ACCOUNTING_DISCLAIMER } from "@/components/accounting/accounting-ui";

export const dynamic = "force-dynamic";

const DIRECTION_ORDER: Readonly<Record<string, number>> = { EXPENSE: 0, INCOME: 1, PRIVATE: 2, TRANSFER: 3, TAX: 4, ASSET: 5 };

export default async function ManualEntryPage() {
  const org = await getActiveOrg();
  const settings = await getAccountingSettings(org.id);
  const setUp = settings.setupCompletedAt !== null;
  const enabled = setUp && settings.enabled;
  const [categories, accounts] = setUp
    ? await Promise.all([
        prisma.bookingCategory.findMany({
          where: { orgId: org.id, archived: false, ledgerAccountId: { not: null } },
          select: { key: true, name: true, direction: true, defaultTaxCode: true },
        }),
        prisma.ledgerAccount.findMany({ where: { orgId: org.id, archived: false }, select: { number: true, name: true, kind: true, systemKey: true }, orderBy: { number: "asc" }, take: 5000 }),
      ])
    : [[], []];
  categories.sort((a, b) => (DIRECTION_ORDER[a.direction] ?? 9) - (DIRECTION_ORDER[b.direction] ?? 9) || a.name.localeCompare(b.name, "de"));

  return (
    <div className="space-y-6">
      <h1 className="text-[1.75rem] font-bold leading-tight tracking-[-0.02em]">Handbuchung</h1>
      <p className="max-w-3xl text-sm text-ink-soft">
        {ACCOUNTING_DISCLAIMER} Für Einnahmen und Ausgaben ohne Beleg im Programm sowie für Privatentnahmen und -einlagen. Eine Buchung wird nie geändert; Korrekturen laufen über eine Gegenbuchung im Journal.
      </p>
      {!setUp ? (
        <p className="rounded-[var(--radius-card)] bg-well px-4 py-3 text-sm">
          Die Buchhaltung ist noch nicht eingerichtet.{" "}
          <AllowedLink href="/einstellungen/buchhaltung" className="font-medium text-pen hover:underline">
            Zur Einrichtung
          </AllowedLink>
        </p>
      ) : (
        <ManualEntryForm categories={categories.map((c) => ({ ...c, defaultTaxCode: defaultTaxCodeFor(c.defaultTaxCode, org.smallBusiness) }))} accounts={accounts} today={berlinDateKey(new Date())} initialKey={randomUUID()} enabled={enabled} />
      )}
    </div>
  );
}
