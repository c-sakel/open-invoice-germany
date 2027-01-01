// src/app/rechnungen/[id]/_parts/InvoiceStatusCard.tsx
import { AllowedLink } from "@/components/auth/AllowedLink";
import { taxSchemeLabel } from "@/lib/tax-scheme-label";
import { paymentMethodLabel } from "@/lib/payment-method-label";
import { StatusBadge } from "@/components/StatusBadge";
import { ProgressBar } from "@/components/ui/ProgressBar";
import { StatusCard, type StatusRow } from "@/components/detail/StatusCard";
import { TagPicker, type TagPickerItem } from "@/components/tags/TagPicker";
import { formatCents } from "@/lib/money";
import { relativeDueLabel } from "@/lib/relative-date";
import { deDate, type InvoiceDetail } from "./invoice-view-model";
import { deDateKey } from "@/lib/editor/checks";
import { SMALL_AMOUNT_LIMIT_CENTS } from "@/domain/invoice/checks";
import { addressCountryLine } from "@/lib/countries";
import { parseBuyerSnapshot, buildBuyerSnapshot } from "@/domain/snapshot";
import { PaymentDialog } from "./PaymentDialog";
import { ReversePaymentDialog } from "./ReversePaymentDialog";
import { reversedCentsByPayment } from "@/domain/invoice/amounts";
import type { InvoicePaymentRuleRun } from "@/domain/payment-rule/views";
import { PROVIDER_LABEL } from "@/domain/online-payment/ui";
import { AutoSendRetryButton } from "@/components/recurring/AutoSendRetryButton";
import { PaymentRuleRunLines } from "@/components/payment-rules/PaymentRuleRunLines";

const XML_FORMAT_LABEL: Record<string, string> = { XRECHNUNG: "XRechnung", ZUGFERD: "ZUGFeRD" };

function skontoText(invoice: Pick<InvoiceDetail, "skonto1Permille" | "skonto1Days" | "skonto2Permille" | "skonto2Days">): string {
  const first = `${(invoice.skonto1Permille! / 10).toString().replace(".", ",")} % bei Zahlung innerhalb ${invoice.skonto1Days} Tagen`;
  if (invoice.skonto2Permille != null && invoice.skonto2Days != null) {
    return `${first}, ${(invoice.skonto2Permille / 10).toString().replace(".", ",")} % innerhalb ${invoice.skonto2Days} Tagen.`;
  }
  return `${first}.`;
}

/**
 * Statuskarten der Rechnungsdetailseite (Phase 11d, Task 3, `aside`-Slot; Phase 13c, Task 2:
 * aus EINER Karte werden ZWEI). "Kunde & Betrag" (mit Status-Chips) buendelt die frueheren
 * "Empfänger"/"Eckdaten"-Zeilen (Kunde als Link plus Anschrift, M2 Fix-Welle — direkt aus
 * `customer`, kein Snapshot auf `Invoice`) sowie Rechnungsdatum/Brutto und, solange
 * `showPaymentBlock`, Bezahlt/Offen. "Details" (ohne Status-Chips) buendelt relative
 * Faelligkeit (13a `relativeDueLabel`, Titel-Tooltip mit dem absoluten Datum), Leistungs-
 * datum, versendet am + Kanal (Fix-Welle 1, S6 — juengster `EmailLog`-Eintrag, kein neues
 * Feld), Zahlungsmethode, Steuerschema, USt-IdNr., Skonto, E-Rechnung-Badge und
 * "Festgeschrieben am" — darunter die beschriftete Zahlungsliste (S8). Der Mahnblock
 * (`PaymentSection`) sitzt seit Fix-Welle 1 (S7, Spec C) nicht mehr hier, sondern volle
 * Breite unter der PDF-Vorschau (`page.tsx`, `children`-Slot von `DocumentDetailLayout`).
 *
 * Phase 13c, Task 3: das Zahlungs**formular** (frueher hier per CollapsibleSection/
 * PaymentForm eingebettet) wandert in `PaymentDialog` — genau EINE Instanz auf der
 * Belegseite, `canPay`-gated, mit `id="zahlung"` als weiterhin gueltigem Sprungziel der
 * Primaeraktion (Kopfzeile, Liste, Mahnwesen). Die `children` (AttachmentPanel,
 * DocumentChain) reicht der Aufrufer seit Fix-Welle 1 (M1) ohne eigene `DetailCard`-Huelle
 * direkt weiter — kein `children`-Prop mehr auf dieser Komponente.
 *
 * Fix-Welle 1 (should 5, Koordinator-Ruling): der `TagPicker` sitzt seit dieser Fix-Welle
 * am Ende der "Details"-Karte statt im `nav`-Slot von `page.tsx` — die Spec listet Tags in
 * der Aufzaehlung der Karte "Details".
 */
export function InvoiceStatusCard({
  invoice,
  openCents,
  isOverdue,
  paymentMethodName,
  hasSkonto,
  showPaymentBlock,
  showPaymentList,
  canPay,
  paymentMethods,
  defaultPaymentMethod,
  lastSentAt,
  tags,
  tagOptions,
  archive,
  paymentRuleRuns = [],
  smallAmount = false,
  issueDeadlineKey = null,
  issueDeadlineMissed = false,
  consumerNotice = null,
  autoSend = null,
}: {
  invoice: InvoiceDetail;
  openCents: number;
  isOverdue: boolean;
  paymentMethodName: string | null;
  hasSkonto: boolean;
  /** isInvoiceType && !isDraft && !isCancelled — schaltet Zahlung/Mahnwesen frei. */
  showPaymentBlock: boolean;
  /** isInvoiceType && !isDraft (auch storniert) — Zahlungsliste mit "Zahlung korrigieren":
   *  nach Storno einer bezahlten Rechnung wird die Gegenbuchung (Erstattung) gerade dort gebraucht. */
  showPaymentList: boolean;
  /** !isDraft && !isCancelled && isInvoiceType && openCents > 0 — schaltet PaymentDialog frei. */
  canPay: boolean;
  paymentMethods: { code: string; name: string }[];
  defaultPaymentMethod: string;
  /** Juengster erfolgreich versendeter EmailLog-Eintrag (sentAt bzw. createdAt als Rueckfall) — `null` ohne Versand. */
  lastSentAt: Date | null;
  /** Fix-Welle 1 (should 5, Koordinator-Nachtrag): Tags dieser Rechnung UND die volle
   *  Tag-Liste der Organisation — der TagPicker sitzt seit dieser Fix-Welle in der
   *  Details-Karte statt im `nav`-Slot (page.tsx). */
  tags: TagPickerItem[];
  tagOptions: TagPickerItem[];
  /** Phase 16a: PDF-Eintrag des Belegarchivs (`null` = noch nicht archiviert). */
  archive: { createdAt: Date; sha256: string } | null;
  /** Laeufe der Regeln nach Zahlungseingang dieser Rechnung (nur eigene Organisation). */
  paymentRuleRuns?: InvoicePaymentRuleRun[];
  /** Kleinbetragsrechnung (§ 33 UStDV), nur Kennzeichnung. */
  smallAmount?: boolean;
  /** Ausstellfrist (§ 14a UStG) als `yyyy-mm-dd`, `null` = keine. */
  issueDeadlineKey?: string | null;
  issueDeadlineMissed?: boolean;
  /** Festgeschrieben: gedruckt ja/nein; Entwurf: Vorgabe (`null` = automatisch). */
  consumerNotice?: boolean | null;
  /** Automatischer Versand dieser Rechnung (Abo): Anzeigetext + ob "Erneut versuchen" angeboten wird; `null` = kein Auftrag. */
  autoSend?: { status: string; text: string; canRetry: boolean } | null;
}) {
  // Fix 1 (Review): Bezahlt/Offen gehoerten frueher zum guarded "Zahlung & Mahnwesen"-
  // Abschnitt (isInvoiceType && !isDraft && !isCancelled) — fuer Entwuerfe, Gutschriften und
  // stornierte Rechnungen gibt es keine sinnvolle Bezahlt/Offen-Aussage. Zahlungsmethode
  // gehoerte dagegen in der alten "Eckdaten"-Karte NICHT zu diesem Abschnitt und stand dort
  // unbedingt (nur an `paymentMethodName` geknuepft) — I4 (Fix-Welle) nimmt das zurueck, nachdem
  // eine fruehere Fassung sie faelschlich mitguardete.
  // Land immer (Snapshot, GoBD) — wie in der PDF-Anschrift.
  const countryLine = addressCountryLine(
    parseBuyerSnapshot(invoice.buyerSnapshotJson, buildBuyerSnapshot(invoice.customer), invoice.id).countryCode,
  );
  const customerRows: StatusRow[] = [
    {
      label: "Kunde",
      value: (
        <AllowedLink href={`/kunden/${invoice.customer.id}`} className="text-pen hover:underline">
          {invoice.customer.name}
        </AllowedLink>
      ),
    },
    {
      label: "Anschrift",
      value: (
        <span className="block text-right">
          <span className="block">{invoice.customer.addressLine1}</span>
          <span className="block">
            {invoice.customer.postalCode} {invoice.customer.city}
          </span>
          {countryLine && <span className="block">{countryLine}</span>}
        </span>
      ),
    },
    { label: "Rechnungsdatum", value: deDate(invoice.issueDate) },
    { label: invoice.taxScheme === "KLEINUNTERNEHMER" ? "Gesamtbetrag" : "Brutto", value: <span className="text-base font-semibold">{formatCents(invoice.grossTotalCents, invoice.currency)}</span> },
  ];
  if (showPaymentBlock) {
    customerRows.push(
      { label: "Bezahlt", value: formatCents(invoice.paidAmountCents, invoice.currency) },
      { label: "Offen", value: <strong>{formatCents(openCents, invoice.currency)}</strong> },
    );
  }

  const due = relativeDueLabel(invoice.dueDate, new Date(), invoice.status);
  const detailRows: StatusRow[] = [
    {
      label: "Fällig",
      value: (
        <span title={deDate(invoice.dueDate)} className={due?.overdue ? "text-stamp" : undefined}>
          {due ? due.text : "—"}
        </span>
      ),
    },
  ];
  // Wie im PDF: Leistungsdatum (falls gesetzt) und Zeitraum (BG-14) nebeneinander; Abo-Rechnungen haben nur den Zeitraum.
  if (invoice.deliveryDate || !(invoice.deliveryStart && invoice.deliveryEnd)) {
    detailRows.push({ label: "Leistungsdatum", value: deDate(invoice.deliveryDate) });
  }
  if (invoice.deliveryStart && invoice.deliveryEnd) {
    detailRows.push({ label: "Leistungszeitraum", value: `${deDate(invoice.deliveryStart)}\u00A0–\u00A0${deDate(invoice.deliveryEnd)}` });
  }
  // S6 (Fix-Welle 1): "Kanal" ist bislang immer E-Mail (einziger Versandweg), daher statisch
  // angehaengt statt aus einem eigenen Feld gelesen.
  if (lastSentAt) detailRows.push({ label: "Versendet am", value: `${deDate(lastSentAt)} · E-Mail` });
  if (autoSend) {
    detailRows.push({
      label: "Automatischer Versand",
      value: (
        <span className="block space-y-1 text-right">
          <span className="block">{autoSend.text}</span>
          {autoSend.canRetry && <AutoSendRetryButton invoiceId={invoice.id} status={autoSend.status} />}
        </span>
      ),
    });
  }
  if (paymentMethodName) detailRows.push({ label: "Zahlungsmethode", value: paymentMethodName });
  detailRows.push({ label: "Steuerschema", value: taxSchemeLabel(invoice.taxScheme) });
  if (invoice.customer.vatId) detailRows.push({ label: "USt-IdNr.", value: invoice.customer.vatId });
  if (smallAmount) detailRows.push({ label: "Kleinbetragsrechnung", value: `§ 33 UStDV (bis ${formatCents(SMALL_AMOUNT_LIMIT_CENTS, "EUR")})` });
  if (issueDeadlineKey) {
    detailRows.push({
      label: "Ausstellfrist",
      value: (
        <span className={issueDeadlineMissed ? "font-medium text-stamp" : undefined}>
          bis {deDateKey(issueDeadlineKey)} (§ 14a UStG){issueDeadlineMissed ? " — überschritten" : ""}
        </span>
      ),
    });
  }
  if (invoice.status === "DRAFT") {
    if (consumerNotice !== null) detailRows.push({ label: "Verzugshinweis", value: consumerNotice ? "Immer drucken (§ 286 Abs. 3 BGB)" : "Nie drucken" });
  } else if (consumerNotice === true) {
    detailRows.push({ label: "Verzugshinweis", value: "Gedruckt (§ 286 Abs. 3 BGB)" });
  }
  if (hasSkonto) detailRows.push({ label: "Skonto", value: skontoText(invoice) });
  if (invoice.xmlFormat) {
    detailRows.push({
      label: "E-Rechnung",
      value: (
        <span className="rounded bg-pen-wash px-1.5 py-0.5 text-xs font-medium text-pen">
          {XML_FORMAT_LABEL[invoice.xmlFormat] ?? invoice.xmlFormat}
        </span>
      ),
    });
  }
  if (invoice.finalizedAt) detailRows.push({ label: "Festgeschrieben am", value: deDate(invoice.finalizedAt) });
  if (invoice.status !== "DRAFT") {
    detailRows.push({
      label: "Archiv",
      value: archive ? (
        <span title={archive.sha256}>
          Archiviert am {deDate(archive.createdAt)} · SHA-256 {archive.sha256.slice(0, 8)}…
        </span>
      ) : (
        <span className="text-ink-muted">Noch nicht archiviert — wird bei der ersten Ausgabe eingefroren</span>
      ),
    });
  }

  const reversedCents = reversedCentsByPayment(invoice.payments);

  return (
    <>
      <StatusCard
        title="Kunde & Betrag"
        status={
          <>
            <StatusBadge status={invoice.status} />
            {isOverdue && <span className="rounded bg-stamp-tint/12 px-1.5 py-0.5 text-xs text-stamp">überfällig</span>}
          </>
        }
        rows={customerRows}
      >
        {showPaymentBlock && (
          <ProgressBar
            valueCents={invoice.paidAmountCents}
            totalCents={invoice.payableCents ?? invoice.grossTotalCents}
            label="Bezahlt"
            currency={invoice.currency}
          />
        )}
      </StatusCard>
      <StatusCard title="Details" status={null} rows={detailRows}>
        {(showPaymentBlock || showPaymentList) && (
          <div className="space-y-4">
            {canPay && (
              <PaymentDialog invoiceId={invoice.id} openCents={openCents} methods={paymentMethods} defaultMethod={defaultPaymentMethod} />
            )}

            {invoice.payments.length > 0 && (
              <div className="space-y-1 text-sm">
                {/* S8 (Fix-Welle 1): Ueberschrift ergaenzt — ohne sie war nicht erkennbar,
                    dass die nackten Zeilen darunter die gebuchten Zahlungen sind. */}
                <p className="text-xs font-medium tracking-wide text-ink-muted uppercase">Zahlungen</p>
                {invoice.payments.map((p) => {
                  if (p.kind === "REVERSAL") {
                    const original = invoice.payments.find((o) => o.id === p.reversesPaymentId);
                    return (
                      <div key={p.id} className="space-y-0.5 border-t border-rule pt-1 text-ink-soft">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span>
                            {deDate(p.paidAt)} · <span className="text-stamp">{formatCents(p.amountCents, invoice.currency)}</span> · {paymentMethodLabel(p.method)}
                            <span className="ml-2 rounded bg-stamp-tint/12 px-1.5 py-0.5 text-xs font-medium text-stamp">Gegenbuchung</span>
                          </span>
                        </div>
                        <p className="text-xs text-ink-muted">
                          {original ? `korrigiert Zahlung vom ${deDate(original.paidAt)}` : "korrigiert eine Zahlung"}
                          {p.reason ? ` · Grund: ${p.reason}` : ""}
                        </p>
                      </div>
                    );
                  }
                  const reversed = reversedCents.get(p.id) ?? 0;
                  const restCents = p.amountCents - reversed;
                  const canReverse = p.kind === "PAYMENT" && p.method !== "CREDIT_NOTE" && !p.skontoForPaymentId && restCents > 0;
                  return (
                    <div key={p.id} className="flex flex-wrap items-center justify-between gap-2 border-t border-rule pt-1 text-ink-soft">
                      <span className={restCents <= 0 ? "line-through decoration-ink-muted" : undefined}>
                        {deDate(p.paidAt)} · {formatCents(p.amountCents, invoice.currency)} · {paymentMethodLabel(p.method)}
                        {p.isSkonto && (
                          <span className="ml-2 rounded bg-ledger-tint/12 px-1.5 py-0.5 text-xs font-medium text-ledger">Skonto</span>
                        )}
                        {(p.provider === "MOLLIE" || p.provider === "STRIPE") && (
                          <span className="ml-2 rounded bg-pen/10 px-1.5 py-0.5 text-xs font-medium text-pen">Online ({PROVIDER_LABEL[p.provider]})</span>
                        )}
                        {p.provider === "BANK" && (
                          <span className="ml-2 rounded bg-pen/10 px-1.5 py-0.5 text-xs font-medium text-pen">Bankabgleich</span>
                        )}
                      </span>
                      <span className="flex items-center gap-3">
                        {p.reference && <span className="text-xs text-ink-muted">{p.reference}</span>}
                        {canReverse && <ReversePaymentDialog invoiceId={invoice.id} paymentId={p.id} restCents={restCents} currency={invoice.currency} />}
                      </span>
                      <PaymentRuleRunLines runs={paymentRuleRuns.filter((x) => x.paymentId === p.id)} />
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}
        <TagPicker docType="INVOICE" docId={invoice.id} tags={tags} options={tagOptions} />
      </StatusCard>
    </>
  );
}
