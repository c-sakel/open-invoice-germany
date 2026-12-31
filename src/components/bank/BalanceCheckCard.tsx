import { AmountText } from "./AmountText";
import { formatCents } from "@/lib/money";
import type { BalanceCheck } from "@/domain/accounting/bank/balance-check";
import { MISSING_BANK_LINK_TEXT } from "./bank-view";

const dayFmt = new Intl.DateTimeFormat("de-DE", { timeZone: "UTC" });
const fmtDay = (iso: string): string => dayFmt.format(new Date(`${iso}T00:00:00.000Z`));

const STATUS_LABEL = { OK: "stimmt", DEVIATION: "Abweichung", NO_STATEMENT: "kein Saldo" } as const;
const CODE_LABEL = { CLBD: "Schlusssaldo", ITBD: "Zwischensaldo", CLAV: "verfügbarer Saldo" } as const;

/** Saldo-Abgleich je Geldkonto: Journalsaldo gegen den Saldo des Kontoauszugs, mit Erklärung der Differenz. Nur lesend. */
export function BalanceCheckCard({ check }: { check: BalanceCheck }) {
  return (
    <section aria-label="Saldo-Abgleich" className="space-y-3 rounded-md border border-rule bg-paper p-4 text-sm">
      <h2 className="font-medium text-ink">Saldo-Abgleich</h2>
      <p className="text-xs text-ink-muted">Journalsaldo des Geldkontos gegen den Saldo des zuletzt importierten Kontoauszugs (Stand {fmtDay(check.asOf)}).</p>
      {check.accounts.length === 0 && <p className="text-ink-soft">Noch kein Geldkonto mit IBAN hinterlegt.</p>}
      <ul className="space-y-3">
        {check.accounts.map((a) => (
          <li key={a.accountNumber} className="space-y-1 rounded-md border border-rule bg-surface p-3">
            <p className="flex flex-wrap items-center gap-2 font-medium text-ink">
              {a.accountNumber} {a.accountName} <span className="font-normal text-ink-muted">{a.ibanMasked}</span>
              <span
                className={`rounded px-1.5 py-0.5 text-xs font-medium ${a.status === "OK" ? "bg-ledger/10 text-ledger" : a.status === "DEVIATION" ? "bg-stamp/10 text-stamp" : "bg-well text-ink-muted"}`}
              >
                {STATUS_LABEL[a.status]}
              </span>
            </p>
            {a.latest === null ? (
              <p className="text-ink-soft">Es wurde noch kein Saldo importiert. Kontoauszüge im Format CAMT.053 enthalten den Schlusssaldo.</p>
            ) : (
              <dl className="grid grid-cols-[auto_1fr] gap-x-4 text-ink-soft">
                <dt>
                  {CODE_LABEL[a.latest.code]} {fmtDay(a.latest.date)}
                </dt>
                <dd className="text-right"><AmountText text={formatCents(a.latest.statementCents)} /></dd>
                <dt>Journalsaldo</dt>
                <dd className="text-right"><AmountText text={formatCents(a.latest.journalCents)} /></dd>
                <dt className="font-medium text-ink">Differenz</dt>
                <dd className="text-right font-medium text-ink"><AmountText text={formatCents(a.latest.differenceCents)} /></dd>
              </dl>
            )}
            {a.status === "DEVIATION" && (
              <div className="space-y-0.5 text-xs text-ink-muted">
                {a.firstDeviationDate && <p>Erster abweichender Tag: {fmtDay(a.firstDeviationDate)}.</p>}
                <p>
                  Noch nicht zugeordnete Umsätze bis dahin: {a.openTransactions.count} (Rest <AmountText text={formatCents(a.openTransactions.restCents)} />).
                </p>
                <p>
                  Umbuchungen ohne Gegenumsatz: {a.openTransit.count} (<AmountText text={formatCents(a.openTransit.cents)} />).
                </p>
              </div>
            )}
          </li>
        ))}
      </ul>
      {check.unassignedIbans.length > 0 && (
        <p role="alert" className="rounded-md border border-seal/30 bg-seal/10 px-3 py-2 text-seal">
          {MISSING_BANK_LINK_TEXT} Betroffen: {check.unassignedIbans.join(", ")}.
        </p>
      )}
    </section>
  );
}
