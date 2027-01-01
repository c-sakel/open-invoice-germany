import { AllowedLink } from "@/components/auth/AllowedLink";
import { formatCents } from "@/lib/money";
import type { AssetCandidate } from "@/domain/accounting/asset/read";
import { buttonClass } from "@/components/ui/Button";
import { dayLabel, entryNumber, originLabel } from "../accounting-ui";

/** Buchungszeilen auf Anlagekonten ohne Anlagegut (Kandidaten); je Zeile ein Link, der das Formular vorbelegt. */
export function AssetCandidates({ candidates }: { candidates: readonly AssetCandidate[] }) {
  if (candidates.length === 0) return <p className="rounded-[var(--radius-card)] bg-well px-4 py-3 text-sm">Keine Buchungszeilen auf Anlagekonten ohne Anlagegut.</p>;
  return (
    <div className="overflow-x-auto card" tabIndex={0}>
      <table className="w-full min-w-[40rem] text-left text-sm">
        <caption className="sr-only">Kandidaten für Anlagegüter</caption>
        <thead className="border-b border-rule text-xs text-ink-muted">
          <tr>
            <th className="px-4 py-2 font-medium">Buchung</th>
            <th className="px-4 py-2 font-medium">Beleg</th>
            <th className="px-4 py-2 font-medium">Herkunft</th>
            <th className="px-4 py-2 font-medium">Text</th>
            <th className="px-4 py-2 text-right font-medium">Betrag</th>
            <th className="px-4 py-2 font-medium" />
          </tr>
        </thead>
        <tbody className="divide-y divide-rule">
          {candidates.map((c) => (
            <tr key={c.lineId}>
              <td className="px-4 py-2 tabular-nums">{entryNumber(c.seq, c.fiscalYear)}</td>
              <td className="px-4 py-2">{dayLabel(c.documentDate)}</td>
              <td className="px-4 py-2">{originLabel(c.origin)}</td>
              <td className="px-4 py-2">{c.text}</td>
              <td className="px-4 py-2 text-right tabular-nums">{formatCents(c.amountCents)}</td>
              <td className="px-4 py-2 text-right">
                <AllowedLink hide href={`/buchhaltung/anlagen?kandidat=${encodeURIComponent(c.lineId)}#neu`} className={buttonClass("secondary", "sm")}>
                  Als Anlagegut übernehmen
                </AllowedLink>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
