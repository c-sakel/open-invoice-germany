import { dayLabel } from "../accounting-ui";
import { PREPAYMENT_MISSING_TEXT, type PrepaymentMissingDetail, type SpecialPrepaymentView } from "@/domain/accounting/report/vat/prepayment";
import { eur } from "./report-ui";

const MISSING_DETAIL_TEXT: Readonly<Record<PrepaymentMissingDetail, string>> = {
  PRIOR_YEAR_MISSING: "Für das Vorjahr gibt es kein Geschäftsjahr.",
  PRIOR_YEAR_PARTIAL: "Das Vorjahr ist unvollständig.",
  PRIOR_YEAR_NOT_COVERED: "Das Vorjahr ist nicht über zwölf Voranmeldungen abgedeckt.",
  PRIOR_YEAR_NOT_ENDED: "Das Vorjahr ist noch nicht beendet.",
  PRIOR_YEAR_NO_RETURNS: "Für das Vorjahr gibt es keine Voranmeldungen.",
  PRIOR_YEAR_CLARIFY: "Im Vorjahr gibt es offene Klärposten.",
  FORM_YEAR_MISSING: "Für das Vorjahr liegt keine Formulartabelle vor.",
};

/** Sondervorauszahlung (USt 1 H): festgesetzter Betrag, Vorschlag aus dem Vorjahr, Fälligkeit und Anrechnung in Kz 39. */
export function PrepaymentCard({ view }: { view: SpecialPrepaymentView }) {
  return (
    <section aria-labelledby="svz" className="space-y-2">
      <h2 id="svz" className="text-base font-semibold">
        {`Sondervorauszahlung ${view.year}`}
      </h2>
      <dl className="grid max-w-xl grid-cols-[1fr_auto] gap-x-6 gap-y-1 rounded-[var(--radius-card)] bg-sheet px-4 py-3 text-sm shadow-[var(--shadow-card)] print:shadow-none">
        <dt>Festgesetzt (Kz 38)</dt>
        <dd className="text-right tabular-nums" data-svz="stored">
          {view.storedCents === null ? "nicht erfasst" : eur(view.storedCents)}
        </dd>
        <dt>Vorschlag aus dem Vorjahr (1/11)</dt>
        <dd className="text-right tabular-nums" data-svz="suggestion">
          {view.suggestion === null ? "–" : eur(view.suggestion.cents)}
        </dd>
        {view.due !== null && (
          <>
            <dt>Fälligkeit</dt>
            <dd className="text-right tabular-nums">{dayLabel(view.due)}</dd>
          </>
        )}
        {view.credit !== null && (
          <>
            <dt>Anrechnung in der Voranmeldung Dezember (Kz 39)</dt>
            <dd className="text-right tabular-nums">{view.credit.cents === null ? "–" : eur(view.credit.cents)}</dd>
          </>
        )}
        <dd className="col-span-2 text-xs text-ink-muted">{view.dueNote}</dd>
      </dl>
      {view.suggestionMissing !== null && (
        <p className="max-w-3xl rounded bg-well px-3 py-1.5 text-sm text-ink-soft" data-notice="SVZ_SUGGESTION_MISSING">
          {`${PREPAYMENT_MISSING_TEXT}: ${MISSING_DETAIL_TEXT[view.suggestionMissing.detail]} Der festgesetzte Betrag ist in den Einstellungen einzugeben.`}
        </p>
      )}
      {!view.rounding.verified && <p className="max-w-3xl text-xs text-ink-muted">{view.rounding.note}</p>}
    </section>
  );
}
