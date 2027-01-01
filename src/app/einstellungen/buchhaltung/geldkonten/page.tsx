import Link from "next/link";
import { getActiveOrg } from "@/lib/org";
import { getAccountingSettings } from "@/domain/accounting/settings";
import { listMoneyAccounts } from "@/domain/accounting/bank/money-accounts";
import { SettingsTabs } from "@/components/SettingsTabs";
import { MoneyAccountTable } from "@/components/accounting/bank/MoneyAccountTable";
import { ACCOUNTING_DISCLAIMER } from "@/components/accounting/accounting-ui";

export const dynamic = "force-dynamic";

export default async function MoneyAccountsPage() {
  const org = await getActiveOrg();
  const settings = await getAccountingSettings(org.id);
  const setUp = settings.setupCompletedAt !== null;
  const enabled = setUp && settings.enabled;
  const list = setUp ? await listMoneyAccounts(org.id) : { accounts: [], unassigned: [] };
  return (
    <div className="space-y-6">
      <SettingsTabs active="geldkonten" />
      <h1 className="text-[1.75rem] font-bold leading-tight tracking-[-0.02em]">Geldkonten</h1>
      <p className="max-w-3xl text-sm text-ink-soft">
        {ACCOUNTING_DISCLAIMER} Jedes Bankkonto aus dem Kontoauszug-Import gehört zu einem Geldkonto des Kontenplans. Über die IBAN ordnet das Programm Umsätze dem richtigen Konto zu. Nach der ersten Buchung auf einem Konto ist seine IBAN gesperrt.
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
          {!enabled && <p className="rounded-[var(--radius-card)] bg-well px-4 py-3 text-sm">Die Buchhaltung ist nicht eingeschaltet. Die Zuordnung ist erst nach dem Einschalten möglich.</p>}
          <MoneyAccountTable accounts={list.accounts} unassigned={list.unassigned} enabled={enabled} />
        </>
      )}
    </div>
  );
}
