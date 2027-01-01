import Link from "next/link";
import type { PortalOffer, PortalOfferStatus } from "@/domain/portal/offers";
import { docStrings, formatDocDate, formatDocMoney, type DocLanguage } from "@/lib/i18n/doc";
import { buttonClass } from "@/components/ui/Button";

const TONE: Record<PortalOfferStatus, string> = {
  OPEN: "text-seal ring-seal-tint/30",
  ACCEPTED: "text-ledger ring-ledger-tint/30",
  REJECTED: "text-stamp ring-stamp-tint/30",
  EXPIRED: "text-ink-soft ring-rule-strong",
  CONFIRMED: "text-ledger ring-ledger-tint/30",
};

/** Angebote und Auftragsbestaetigungen im Kundenportal: je Beleg eine Zeile, am Handy untereinander. */
export function PortalOfferList({ offers, token, lang }: { offers: PortalOffer[]; token: string; lang: DocLanguage }) {
  const s = docStrings(lang);
  const t = s.publicPortal.offers;
  return (
    <ul className="card divide-y divide-rule">
      {offers.map((o) => (
        <li key={o.id} className="flex flex-col gap-3 p-4 text-sm sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0 space-y-1">
            <p className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <span className="font-medium text-ink">
                {t.kinds[o.kind]} {o.number}
              </span>
              <span className={`inline-flex whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium ring-1 ring-inset ${TONE[o.status]}`}>{t.status[o.status]}</span>
            </p>
            <p className="text-ink-muted">
              {formatDocDate(o.issueDate, lang)}
              {o.validUntil && (o.status === "OPEN" || o.status === "EXPIRED") && ` · ${t.validUntil} ${formatDocDate(o.validUntil, lang)}`}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <span className="w-full font-medium tabular-nums text-ink sm:mr-2 sm:w-auto">{formatDocMoney(o.grossCents, o.currency, lang)}</span>
            <Link href={`/portal/${token}/angebot/${o.id}`} prefetch={false} className={buttonClass(o.status === "OPEN" ? "primary" : "secondary", "sm")}>
              {o.status === "OPEN" ? t.answer : t.view}
            </Link>
            <a href={`/api/public/portal/${token}/QUOTE/${o.id}/PDF`} title={s.publicOffer.downloadPdf} aria-label={`${s.publicOffer.downloadPdf}: ${o.number}`} className={buttonClass("secondary", "sm")}>
              PDF
            </a>
          </div>
        </li>
      ))}
    </ul>
  );
}
