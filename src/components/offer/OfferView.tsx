/**
 * Ein Angebot oder eine Auftragsbestaetigung, wie der Kunde sie sieht (Annahme-Link und Kundenportal). Zeigt nur
 * Absender, Eckdaten, Texte, Positionen und Betraege, nie `internalNotes`. Server-Komponente.
 */
import type { ReactNode } from "react";
import { buildDocEInvoiceData } from "@/domain/document/pdf-data";
import type { ResolvedQuote } from "@/domain/quote-share/link";
import { docStrings, formatDocDate, formatDocMoney, resolveDocLanguage, type DocLanguage } from "@/lib/i18n/doc";
import type { DocStrings } from "@/lib/i18n/doc/types";
import { LineItemsTable } from "@/components/LineItemsTable";
import { buttonClass } from "@/components/ui/Button";

const KIND_TITLE = {
  ANGEBOT: "ANGEBOT",
  AUFTRAGSBESTAETIGUNG: "AUFTRAGSBESTAETIGUNG",
  PROFORMA: "PROFORMA",
} as const satisfies Record<string, keyof DocStrings["titles"]>;

export function offerTitle(quote: Pick<ResolvedQuote, "kind" | "number">, lang: DocLanguage): string {
  const ds = docStrings(lang);
  const kind = quote.kind in KIND_TITLE ? ds.titles[KIND_TITLE[quote.kind as keyof typeof KIND_TITLE]] : ds.titles.DOCUMENT;
  return `${kind} ${quote.number ?? ""}`.trim();
}

/** `notice` steht ueber den Eckdaten (z. B. „schon angenommen“), `children` unter den Betraegen (Entscheidung). */
export function OfferView({ quote, pdfHref, notice, children }: { quote: ResolvedQuote; pdfHref: string; notice?: ReactNode; children?: ReactNode }) {
  const data = buildDocEInvoiceData(quote);
  const isSmallBusiness = quote.taxScheme === "KLEINUNTERNEHMER";
  const lang = resolveDocLanguage(data.language);
  const ds = docStrings(lang);
  const t = ds.publicOffer;
  const money = (cents: number) => formatDocMoney(cents, data.currency, lang);

  return (
    <div lang={lang} className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-[1.75rem] font-bold leading-tight tracking-[-0.02em]">
          {offerTitle(quote, lang)}
        </h1>
        <a
          href={pdfHref}
          className={buttonClass("secondary", "sm")}
        >
          {t.downloadPdf}
        </a>
      </div>

      {notice}

      <div className="grid gap-4 sm:grid-cols-2">
        <div className="card p-5 text-sm">
          <h2 className="mb-2 font-semibold text-ink">{t.sender}</h2>
          <p className="text-ink-soft">{data.seller.name}</p>
          <p className="text-ink-soft">{data.seller.addressLine1}</p>
          <p className="text-ink-soft">
            {data.seller.postalCode} {data.seller.city}
          </p>
          {data.seller.email && <p className="text-ink-soft">{data.seller.email}</p>}
        </div>
        <div className="card p-5 text-sm">
          <h2 className="mb-2 font-semibold text-ink">{t.keyData}</h2>
          <dl className="grid grid-cols-2 gap-y-1 text-ink-soft">
            <dt>{t.quoteNumber}</dt>
            <dd className="text-right">{data.number}</dd>
            <dt>{t.date}</dt>
            <dd className="text-right">{formatDocDate(data.issueDate, lang)}</dd>
            {quote.validUntil && (
              <>
                <dt>{t.validUntil}</dt>
                <dd className="text-right">{formatDocDate(quote.validUntil, lang)}</dd>
              </>
            )}
          </dl>
        </div>
      </div>

      {data.headerText && <p className="whitespace-pre-line text-sm text-ink-soft">{data.headerText}</p>}

      <LineItemsTable lines={data.lines} currency={data.currency} labels={ds.columns} lang={lang} hideTax={isSmallBusiness} />

      <div className="ml-auto max-w-xs space-y-1 text-sm">
        {(data.allowanceTotalCents ?? 0) + (data.chargeTotalCents ?? 0) > 0 && (
          <>
            <div className="flex justify-between text-ink-soft">
              <span>{isSmallBusiness ? ds.totals.subtotal : ds.totals.subtotalNet}</span>
              <span className="tabular">{money(data.lineTotalCents ?? data.netTotalCents)}</span>
            </div>
            {(data.allowanceTotalCents ?? 0) > 0 && (
              <div className="flex justify-between text-ink-soft">
                <span>{ds.totals.lessDiscount}</span>
                <span className="tabular">–{money(data.allowanceTotalCents ?? 0)}</span>
              </div>
            )}
            {(data.chargeTotalCents ?? 0) > 0 && (
              <div className="flex justify-between text-ink-soft">
                <span>{quote.documentChargeReason ? ds.totals.surchargeWithReason(quote.documentChargeReason) : ds.totals.surcharge}</span>
                <span className="tabular">{money(data.chargeTotalCents ?? 0)}</span>
              </div>
            )}
          </>
        )}
        {!isSmallBusiness && (
          <>
            <div className="flex justify-between">
              <span className="text-ink-soft">{t.net}</span>
              <span className="tabular font-medium">{money(data.netTotalCents)}</span>
            </div>
            <div className="flex justify-between text-ink-soft">
              <span>{t.vat}</span>
              <span className="tabular">{money(data.taxTotalCents)}</span>
            </div>
          </>
        )}
        <div className="flex justify-between border-t border-rule pt-1 text-base font-semibold">
          <span>{t.gross}</span>
          <span className="tabular">{money(data.grossTotalCents)}</span>
        </div>
      </div>

      {data.footerText && <p className="whitespace-pre-line text-sm text-ink-soft">{data.footerText}</p>}
      {isSmallBusiness && data.notes && <p className="whitespace-pre-line text-sm text-ink-soft">{data.notes}</p>}

      {children}
    </div>
  );
}
