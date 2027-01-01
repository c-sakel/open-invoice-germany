import { AllowedLink } from "@/components/auth/AllowedLink";
import type { ReconcileReport } from "@/domain/accounting/report/bwa/reconcile";
import { Card } from "@/components/ui/Card";
import { formatCents } from "@/lib/money";
import { REPORTS_BASE, signedText } from "./result-ui";

/** Warum BWA und EÜR verschiedene Ergebnisse zeigen: Schritt für Schritt vom einen zum anderen. */
export function ReconcileCard({ report }: { report: ReconcileReport }) {
  const { year, resultCents, surplusCents, steps } = report;
  return (
    <Card title="Warum zeigt die EÜR etwas anderes?">
      <p className="mb-3 max-w-3xl text-sm text-ink-soft">
        {steps.length === 0
          ? `BWA und EÜR kommen für ${year} auf dasselbe Ergebnis.`
          : "Die BWA zählt eine Rechnung, wenn sie geschrieben ist. Die EÜR zählt sie, wenn das Geld da ist. So kommst du vom einen Ergebnis zum anderen:"}
      </p>
      <dl className="max-w-3xl text-sm" data-reconcile={surplusCents}>
        <div className="flex justify-between gap-4 border-b border-rule py-2 font-semibold text-ink">
          <dt>Vorläufiges Ergebnis der BWA {year}</dt>
          <dd className="tabular">{formatCents(resultCents)}</dd>
        </div>
        {steps.map((s) => (
          <div key={s.key} data-step={s.key} className="flex justify-between gap-4 border-b border-rule py-2">
            <dt className="text-ink">
              {s.label}
              <span className="block text-[0.8125rem] text-ink-muted">{s.help}</span>
            </dt>
            <dd className="tabular whitespace-nowrap text-ink">{signedText(s.cents)}</dd>
          </div>
        ))}
        <div className="flex justify-between gap-4 py-2 font-semibold text-ink">
          <dt>
            <AllowedLink href={`${REPORTS_BASE}/euer?year=${year}`} className="text-pen hover:underline">Gewinn laut EÜR {year}</AllowedLink>
          </dt>
          <dd className="tabular">{formatCents(surplusCents)}</dd>
        </div>
      </dl>
    </Card>
  );
}
