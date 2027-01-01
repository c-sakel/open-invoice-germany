import { randomUUID } from "node:crypto";
import { AllowedLink } from "@/components/auth/AllowedLink";
import { redirect } from "next/navigation";
import { berlinParts } from "@/lib/berlin-time";
import { prisma } from "@/lib/db";
import { getActiveOrg } from "@/lib/org";
import { getAccountingSettings } from "@/domain/accounting/settings";
import { listCashBooks } from "@/domain/accounting/cash/read";
import { CASH_BOOK_NOTICE } from "@/domain/accounting/cash/texts";
import { CashBookManager } from "@/components/accounting/cash/CashBookManager";
import { StartCashCard } from "@/components/accounting/cash/StartCashCard";
import { YearMissing } from "@/components/accounting/cash/YearMissing";
import { IfAllowed, IfReadOnly } from "@/components/auth/RoleProvider";
import { PageHeader } from "@/components/PageHeader";
import { buttonClass } from "@/components/ui/Button";

export const dynamic = "force-dynamic";

export default async function CashBooksPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const org = await getActiveOrg();
  const settings = await getAccountingSettings(org.id);
  const setUp = settings.setupCompletedAt !== null;
  const enabled = setUp && settings.enabled;
  // Das Kassenbuch ist eine GoBD-Aufzeichnung: bei ausgeschalteter Buchhaltung weiter lesbar, nur ohne Aktionen.
  const books = setUp ? await listCashBooks(org.id) : [];
  const year = berlinParts(new Date()).year;
  const yearReady = !enabled || (await prisma.fiscalYear.count({ where: { orgId: org.id, year } })) > 0;
  const active = books.filter((b) => !b.archived);
  // Eine Kasse ist der Normalfall: dann ohne Zwischenseite hinein. Die Liste steht unter `?alle=1`.
  if (active.length === 1 && (await searchParams).alle === undefined) redirect(`/buchhaltung/kasse/${active[0]!.id}`);

  return (
    <div className="space-y-6">
      <PageHeader title={books.length > 0 ? "Kassenbücher" : "Kassenbuch"} subtitle="Bargeld aufschreiben: was reinkommt, was rausgeht und was in der Kasse liegt." />
      {!setUp || !enabled ? (
        <div className="card max-w-2xl space-y-3 p-5 sm:p-7">
          <h2 className="text-lg font-semibold text-ink">{setUp ? "Die Buchhaltung ist ausgeschaltet" : "Zuerst die Buchhaltung einrichten"}</h2>
          <p className="text-sm text-ink-soft">{setUp ? "Vorhandene Kassenbücher kannst du weiter ansehen. Für neue Einträge schalte die Buchhaltung wieder ein." : "Das dauert wenige Minuten und ist nur einmal nötig. Danach startest du hier dein Kassenbuch."}</p>
          <IfAllowed href="/einstellungen/buchhaltung">
            <AllowedLink hide href="/einstellungen/buchhaltung" className={buttonClass("primary")}>
              {setUp ? "Zur Buchhaltung" : "Jetzt einrichten"}
            </AllowedLink>
          </IfAllowed>
        </div>
      ) : null}
      {yearReady ? null : <YearMissing year={year} />}
      {enabled && books.length === 0 ? (
        <>
          <IfAllowed>
            <StartCashCard initialKey={randomUUID()} enabled={enabled} />
          </IfAllowed>
          <IfReadOnly>
            <p className="text-sm text-ink-soft">Es gibt noch kein Kassenbuch.</p>
          </IfReadOnly>
        </>
      ) : null}
      {books.length > 0 ? <CashBookManager initialKey={randomUUID()} books={books.map((b) => ({ id: b.id, name: b.name, accountNumber: b.accountNumber, archived: b.archived, balanceCents: b.balanceCents }))} enabled={enabled} /> : null}
      <p className="max-w-3xl text-xs text-ink-muted">{CASH_BOOK_NOTICE}</p>
    </div>
  );
}
