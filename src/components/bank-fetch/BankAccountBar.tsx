/**
 * Kontenleiste der Bankseite: je Konto Name, Stand, letzter Abruf und ob etwas zu tun ist. Ein Klick filtert die Umsaetze
 * auf dieses Konto, der zweite zeigt wieder alle.
 */
import Link from "next/link";
import { IfAllowed } from "@/components/auth/RoleProvider";
import type { AccountHealth, BankAccountOverview } from "@/domain/bank-fetch/overview";
import { formatCents } from "@/lib/money";
import { formatDateTime, formatDay } from "./bank-fetch-ui";

const STATUS: Record<AccountHealth, { text: string; cls: string }> = {
  OK: { text: "Verbunden", cls: "bg-ledger-tint/12 text-ledger" },
  RENEW_SOON: { text: "Bald erneut freigeben", cls: "bg-seal-tint/12 text-seal" },
  EXPIRED: { text: "Freigabe abgelaufen", cls: "bg-stamp-tint/12 text-stamp" },
  ERROR: { text: "Abruf gestört", cls: "bg-stamp-tint/12 text-stamp" },
  MANUAL: { text: "Datei von Hand", cls: "bg-well text-ink-soft" },
};

function lastText(a: BankAccountOverview): string {
  if (a.lastAt === null) return a.source === "FILE" ? "Noch keine Datei" : "Noch nicht abgerufen";
  return a.source === "FILE" ? `Letzte Datei ${formatDay(a.lastAt.toISOString())}` : `Abgerufen ${a.health === "EXPIRED" ? formatDay(a.lastAt.toISOString()) : formatDateTime(a.lastAt.toISOString())}`;
}

export function BankAccountBar({ accounts, selected, hrefOf }: { accounts: BankAccountOverview[]; selected: string | null; hrefOf: (key: string | null) => string }) {
  return (
    <ul aria-label="Konten" className="-mx-4 flex snap-x scroll-px-4 gap-3 overflow-x-auto px-4 pt-1 pb-6 -mb-2 [scrollbar-width:thin]">
      {accounts.map((a) => {
        const active = a.key === selected;
        const s = STATUS[a.health];
        return (
          <li key={a.key} className="w-64 shrink-0 snap-start">
            <div className={`flex h-full flex-col gap-2 card p-4 text-sm ${active ? "ring-2 ring-pen" : ""}`}>
              <Link href={hrefOf(active ? null : a.key)} aria-current={active ? "true" : undefined} aria-label={active ? `${a.name}: wieder alle Konten zeigen` : `${a.name}: nur dieses Konto zeigen`} className="block min-w-0 flex-1 space-y-1">
                <span className="flex items-baseline justify-between gap-2">
                  <span className="truncate font-semibold text-ink">{a.name}</span>
                  {a.openCount > 0 ? <span className="shrink-0 text-xs text-ink-muted">{a.openCount} offen</span> : null}
                </span>
                {a.ibanMasked ? <span className="block text-xs text-ink-muted">{a.ibanMasked}</span> : null}
                <span className="block text-lg font-bold text-ink">{a.balanceCents === null ? <span className="text-sm font-normal text-ink-muted">Stand nicht bekannt</span> : <span className="tabular">{formatCents(a.balanceCents)}</span>}</span>
                <span className="block text-xs text-ink-muted">{lastText(a)}</span>
                {a.consentUntil && a.health !== "EXPIRED" ? <span className="block text-xs text-ink-muted">Freigabe gilt bis {formatDay(a.consentUntil.toISOString())}</span> : null}
              </Link>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className={`rounded-full px-2.5 py-1 text-xs font-medium ${s.cls}`}>{s.text}</span>
                {a.health === "EXPIRED" || a.health === "RENEW_SOON" || a.health === "ERROR" ? (
                  <IfAllowed href="/bankabgleich/verbinden">
                    <Link href="/bankabgleich/verbinden#verbunden" className="inline-flex min-h-8 items-center font-medium text-pen underline">
                      {a.health === "ERROR" ? "Beheben" : "Freigeben"}
                    </Link>
                  </IfAllowed>
                ) : null}
              </div>
            </div>
          </li>
        );
      })}
    </ul>
  );
}
