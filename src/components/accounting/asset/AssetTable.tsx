import Link from "next/link";
import { formatCents } from "@/lib/money";
import type { AssetListItem } from "@/domain/accounting/asset/read";
import { dayLabel } from "../accounting-ui";
import { GROUP_LABEL, METHOD_LABEL, STATUS_LABEL } from "./asset-ui";

/** Anlagenverzeichnis: Nr., Bezeichnung, Gruppe, Methode, Anschaffung, AK, Buchwert, Status. */
export function AssetTable({ items }: { items: readonly AssetListItem[] }) {
  if (items.length === 0) return <p className="rounded-[var(--radius-card)] bg-well px-4 py-3 text-sm">Noch keine Anlagegüter erfasst.</p>;
  return (
    <div className="overflow-x-auto rounded-[var(--radius-card)] bg-sheet shadow-[var(--shadow-card)]">
      <table className="w-full min-w-[52rem] text-left text-sm">
        <caption className="sr-only">Anlagenverzeichnis</caption>
        <thead className="border-b border-rule text-xs text-ink-muted">
          <tr>
            <th className="px-4 py-2 font-medium">Nr.</th>
            <th className="px-4 py-2 font-medium">Bezeichnung</th>
            <th className="px-4 py-2 font-medium">Gruppe</th>
            <th className="px-4 py-2 font-medium">Methode</th>
            <th className="px-4 py-2 font-medium">Anschaffung</th>
            <th className="px-4 py-2 text-right font-medium">AK</th>
            <th className="px-4 py-2 text-right font-medium">Buchwert</th>
            <th className="px-4 py-2 font-medium">Status</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-rule">
          {items.map((a) => (
            <tr key={a.id} className={a.status === "ACTIVE" ? undefined : "text-ink-muted"}>
              <td className="px-4 py-2 tabular-nums">{a.number}</td>
              <td className="px-4 py-2">
                <Link href={`/buchhaltung/anlagen/${encodeURIComponent(a.id)}`} className="font-medium text-pen hover:underline">
                  {a.name}
                </Link>
              </td>
              <td className="px-4 py-2">{GROUP_LABEL[a.group]}</td>
              <td className="px-4 py-2">{METHOD_LABEL[a.method]}</td>
              <td className="px-4 py-2">{dayLabel(a.acquisitionDate)}</td>
              <td className="px-4 py-2 text-right tabular-nums">{formatCents(a.costCents)}</td>
              <td className="px-4 py-2 text-right tabular-nums">{formatCents(a.bookValueCents)}</td>
              <td className="px-4 py-2">{STATUS_LABEL[a.status]}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
