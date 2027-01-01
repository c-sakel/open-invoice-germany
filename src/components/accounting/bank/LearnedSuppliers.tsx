"use client";

import { useState, useTransition } from "react";
import { AllowedLink } from "@/components/auth/AllowedLink";
import { useRouter } from "next/navigation";
import { forgetSupplierAction } from "@/app/actions/incoming-learning";
import { ErrorBanner } from "@/components/forms/fields";
import { KEY_KIND_LABEL, postingLabel } from "@/components/incoming/IncomingLearning";
import { Button } from "@/components/ui/Button";
import type { LearnedSupplier } from "@/domain/accounting/incoming/supplier-rule";

const rowKey = (r: LearnedSupplier): string => r.incomingInvoiceId ?? r.ruleId ?? r.label;

/** Was je Lieferant für neue Belege vorgeschlagen wird, mit „vergessen“. Buchungen bleiben unverändert. */
export function LearnedSuppliers({ rows, enabled }: { rows: readonly LearnedSupplier[]; enabled: boolean }) {
  const router = useRouter();
  const [busy, start] = useTransition();
  const [asking, setAsking] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  function forget(r: LearnedSupplier) {
    setError(null);
    start(async () => {
      try {
        const res = await forgetSupplierAction({ incomingInvoiceId: r.incomingInvoiceId, ruleId: r.ruleId });
        if (!res.ok) return setError(res.error);
        setAsking(null);
        router.refresh();
      } catch {
        setError("Die Aktion ist fehlgeschlagen.");
      }
    });
  }

  if (rows.length === 0) return <p className="text-sm text-ink-muted">Noch nichts gelernt. Vorschläge entstehen aus den gebuchten Belegen.</p>;
  return (
    <div className="space-y-2">
      {error !== null ? <ErrorBanner message={error} /> : null}
      <div className="overflow-x-auto">
        <table className="w-full text-left text-sm">
          <caption className="sr-only">Gelernte Vorschläge je Lieferant</caption>
          <thead className="text-xs text-ink-muted">
            <tr>
              <th className="py-1 pr-3 font-medium">Lieferant</th>
              <th className="py-1 pr-3 font-medium">Vorschlag</th>
              <th className="py-1 pr-3 font-medium">Grundlage</th>
              <th className="py-1 font-medium">
                <span className="sr-only">Aktion</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={rowKey(r)} className="border-t border-rule align-top">
                <td className="py-2 pr-3 [overflow-wrap:anywhere]">
                  {r.incomingInvoiceId !== null ? (
                    <AllowedLink href={`/eingang/${r.incomingInvoiceId}`} className="underline">
                      {r.label}
                    </AllowedLink>
                  ) : (
                    r.label
                  )}
                  <span className="block text-xs text-ink-muted">erkannt an: {KEY_KIND_LABEL[r.kind]}</span>
                </td>
                <td className="py-2 pr-3">{postingLabel(r.kind === "NAME" ? { ...r, taxCode: null } : r)}</td>
                <td className="py-2 pr-3 text-ink-soft">{r.pinned ? "immer so (feste Vorgabe)" : `${r.count} von ${r.total} letzten Buchungen`}</td>
                <td className="py-2 text-right">
                  {asking === rowKey(r) ? (
                    <span className="inline-flex flex-wrap justify-end gap-2">
                      <Button variant="danger-quiet" size="sm" disabled={busy} aria-label={`Gelerntes zu ${r.label} wirklich vergessen`} onClick={() => forget(r)}>
                        Ja, vergessen
                      </Button>
                      <Button variant="quiet" size="sm" disabled={busy} onClick={() => setAsking(null)}>
                        Abbrechen
                      </Button>
                    </span>
                  ) : (
                    <Button variant="quiet" size="sm" disabled={busy || !enabled} aria-label={`Gelerntes zu ${r.label} vergessen`} onClick={() => setAsking(rowKey(r))}>
                      Vergessen
                    </Button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
