import { randomUUID } from "node:crypto";
import Link from "next/link";
import { getActiveOrg } from "@/lib/org";
import { getAccountingSettings } from "@/domain/accounting/settings";
import { listCashBooks } from "@/domain/accounting/cash/read";
import { CASH_BOOK_NOTICE } from "@/domain/accounting/cash/texts";
import { CashBookManager } from "@/components/accounting/cash/CashBookManager";
import { ACCOUNTING_DISCLAIMER } from "@/components/accounting/accounting-ui";

export const dynamic = "force-dynamic";

export default async function CashBooksPage() {
  const org = await getActiveOrg();
  const settings = await getAccountingSettings(org.id);
  const setUp = settings.setupCompletedAt !== null;
  const enabled = setUp && settings.enabled;
  // Das Kassenbuch ist eine GoBD-Aufzeichnung: bei ausgeschalteter Buchhaltung weiter lesbar, nur ohne Aktionen.
  const books = setUp ? await listCashBooks(org.id) : [];

  return (
    <div className="space-y-6">
      <h1 className="text-[1.75rem] font-bold leading-tight tracking-[-0.02em]">Kasse</h1>
      <p className="max-w-3xl text-sm text-ink-soft">
        {ACCOUNTING_DISCLAIMER} Das Kassenbuch zeichnet Bareinnahmen und -ausgaben mit laufender Nummer auf. Einträge werden nie geändert; Korrekturen laufen über einen Storno-Eintrag.
      </p>
      <p className="max-w-3xl rounded-[var(--radius-card)] bg-well px-4 py-3 text-sm">{CASH_BOOK_NOTICE}</p>
      {!setUp ? (
        <p className="rounded-[var(--radius-card)] bg-well px-4 py-3 text-sm">
          Die Buchhaltung ist noch nicht eingerichtet.{" "}
          <Link href="/einstellungen/buchhaltung" className="font-medium text-pen hover:underline">
            Zur Einrichtung
          </Link>
        </p>
      ) : (
        <>
          {!enabled && (
            <p className="rounded-[var(--radius-card)] bg-well px-4 py-3 text-sm">
              Die Buchhaltung ist nicht eingeschaltet. Das Kassenbuch bleibt lesbar; Einträge, Anlegen und Archivieren sind erst nach dem Einschalten möglich.
            </p>
          )}
          <CashBookManager initialKey={randomUUID()} books={books.map((b) => ({ id: b.id, name: b.name, accountNumber: b.accountNumber, archived: b.archived, balanceCents: b.balanceCents }))} enabled={enabled} />
        </>
      )}
    </div>
  );
}
