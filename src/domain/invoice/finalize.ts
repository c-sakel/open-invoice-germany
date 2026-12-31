/**
 * Festschreiben einer Rechnung (DRAFT → FINALIZED).
 *
 * Reihenfolge in EINER Transaktion:
 *   1. Pflichtangaben prüfen (§ 14 UStG)  → bei Fehlern Abbruch, Nummer wird NICHT vergeben
 *   2. Summen + Steueraufschlüsselung neu berechnen (Snapshot)
 *   3. Belegnummer transaktional aus dem Nummernkreis vergeben (lückenlos, kein "Loch" durch Entwürfe)
 *   4. Status auf FINALIZED, Nummer + finalizedAt setzen
 *   5. FINALIZE-Eintrag in die Hash-Chain
 *
 * Nach dem Festschreiben blockt der Guard in src/lib/db.ts jede direkte Änderung.
 */
import { Prisma } from "@/generated/prisma/client";
import { dbInternal } from "@/lib/db";
import { computeTaxBreakdown, type TaxBreakdownEntry } from "@/lib/tax";
import { lockRow, lockRows } from "@/lib/db-lock";
import { assignDocumentNumber } from "@/domain/numbering/ranges";
import { appendChangeLog } from "@/domain/audit";
import { withChangeLogRetry, CHAIN_RETRY_ATTEMPTS } from "@/lib/chain-retry";
import { notifyOnlinePaymentWithinTx, onInvoiceFinalizedKu, onInvoiceFinalizedOss } from "@/domain/notifications/hooks";
import { logActivity } from "@/domain/activity/log";
import { emitEvent } from "@/domain/webhook/emit";
import { serializeInvoice } from "@/api/serializers/invoice";
import { buildSellerSnapshot, buildContactSnapshot } from "@/domain/snapshot";
import { resolveBuyerSnapshot } from "@/domain/document/snapshot-input";
import { capRoundingExcess, deductionsFor, type DeductionInput } from "@/lib/pricing/partial";
import { PricingError } from "@/lib/pricing/errors";
import type { RateBucket } from "@/lib/pricing/allocate";
import type { SnapshotSource } from "@/schemas";
import { loadDocumentSettings } from "@/domain/document/settings";
import { loadPrintSettings, freezePrintOptionsJson, effectivePrintOptions } from "@/domain/settings/print";
import { loadBrandingSettings } from "@/domain/settings/branding";
import { resolveLayoutId, invoiceTypeToLayoutDocType } from "@/domain/settings/layout";
import { resolveLayoutSelection } from "@/domain/layout-design/resolve";
import { validateMandatoryFields } from "./mandatory";
import { berlinCalendarDay, berlinDateKey } from "@/lib/berlin-time";
import { FinalizeError } from "./finalize-error";
import { buildDirectDebitSnapshot } from "./direct-debit";
import { assertChainNotOverbilled, lockQuoteChains, quotesOfInvoices } from "./chain-billing";
import { activeQuoteInvoices, downpaymentExcess, effectiveDownpayments, finalizedFinal, invoiceLabel, quoteTotals } from "./quote-billing";
import { assertDeliverySourcesOpen, assertNotBilledViaDeliveryNotes } from "./delivery-billing";
import { payableAmountCents, roundingAllowedFor, roundingWithinLimit } from "./amounts";
import { DIRECT_DEBIT_CODE } from "@/lib/einvoice/payment-means";
import { createPayLinkWithinTx, resolveForFinalizeWithinTx } from "@/domain/online-payment/pay-link";
import { resolveConsumerDefaultNotice } from "./checks";
import { resolveFxSnapshot, deductedTaxEurCents, type DeductionFxEntry } from "@/domain/fx/snapshot";
import { bookSaleWithinTx } from "@/domain/stock/document";
import { enqueuePostingWithinTx } from "@/domain/accounting/posting/enqueue";

const DAY_MS = 24 * 60 * 60 * 1000;

/** Berliner Kalendertag (ohne Uhrzeit) als Millisekunden-Zeitstempel — fuer den
 *  tagesgenauen Vergleich "Entwurf-issueDate liegt in der Vergangenheit" (refreshIssueDateOnFinalize). */
const berlinDay = (d: Date): number => berlinCalendarDay(d).getTime();

export { FinalizeError };

export interface FinalizeOptions {
  actor?: string;
  now?: Date;
  /** Kleinbetragsrechnung (§ 33 UStDV, ≤ 250 € brutto) — reduzierte Pflichtangaben. */
  isSmallAmount?: boolean;
  /**
   * Storno/Teilgutschrift: Snapshot des Originalbelegs unveraendert uebernehmen statt
   * aus dem aktuellen Stamm neu zu bauen. Ein Korrekturbeleg (Storno, Teilgutschrift)
   * berichtigt genau das Original — er muss denselben Empfaenger/Verkaeufer nennen wie
   * dieses, auch wenn sich die Stammdaten zwischenzeitlich geaendert haben. Nur wirksam,
   * wenn BEIDE Werte gesetzt sind; sonst greift der bisherige Live-Pfad (Herkunft FINALIZE).
   */
  inheritSnapshotFrom?: { sellerSnapshotJson: string | null; buyerSnapshotJson: string | null; contactSnapshotJson?: string | null };
  /**
   * Explizites Rechnungsdatum fuer diese Festschreibung (Phase 7, §33). Ist es gesetzt,
   * greift `refreshIssueDateOnFinalize` NICHT (Ruling Task-2-Facts) — der Aufrufer hat
   * das Datum bewusst gewaehlt.
   */
  issueDate?: Date;
}

/**
 * Zwischen Anlage und Festschreiben kann dieselbe Leistung auf einem anderen Weg berechnet worden sein (auch
 * parallel). Deshalb hier noch einmal pruefen, unter Zeilensperre auf der Quelle und vor der Nummernvergabe.
 */
async function assertSourceNotSettled(
  tx: Prisma.TransactionClient,
  invoice: { id: string; orgId: string; type: string; sourceType: string | null; sourceId: string | null; taxBreakdownJson: string; lines: { sourceLineId: string | null }[] },
): Promise<void> {
  const { orgId, type, sourceType, sourceId } = invoice;
  const toError = (m: string) => new FinalizeError(m);
  const quoteIds = await quotesOfInvoices(tx, orgId, [invoice.id]);
  if (type === "PARTIAL" && sourceType === "DELIVERY_NOTE" && sourceId) {
    await lockRow(tx, "DeliveryNote", sourceId, orgId);
    const noteLineIds = invoice.lines.flatMap((l) => (l.sourceLineId && l.sourceLineId !== sourceId ? [l.sourceLineId] : []));
    await assertDeliverySourcesOpen(tx, orgId, sourceId, noteLineIds.length > 0 ? noteLineIds : undefined, toError);
  }
  await lockQuoteChains(tx, orgId, quoteIds);
  if (type === "DOWNPAYMENT" && sourceId) {
    const final = finalizedFinal(await activeQuoteInvoices(tx, orgId, sourceId));
    if (final) throw new FinalizeError(`Zu dieser Quelle besteht bereits die Schlussrechnung ${invoiceLabel(final)} — der Abschlag waere dort nicht abgezogen.`);
    const quote = await tx.quote.findFirst({ where: { id: sourceId, orgId }, include: { lines: true } });
    if (quote) {
      const earlier = await effectiveDownpayments(tx, orgId, sourceId);
      const excess = downpaymentExcess(quoteTotals(quote), [...earlier.flatMap((d) => d.rows), ...(JSON.parse(invoice.taxBreakdownJson) as TaxBreakdownEntry[])], earlier.length + 1);
      if (excess) throw new FinalizeError(excess);
    }
  } else if (type === "INVOICE") {
    await assertNotBilledViaDeliveryNotes(tx, orgId, invoice.id, toError);
  }
  await assertChainNotOverbilled(tx, orgId, quoteIds, invoice.id, toError, { finalizedOnly: true });
}

export async function finalizeWithinTx(
  tx: Prisma.TransactionClient,
  invoiceId: string,
  opts: FinalizeOptions = {},
) {
  const now = opts.now ?? new Date();
  const actor = opts.actor ?? "system";

  const invoice = await tx.invoice.findUnique({
    where: { id: invoiceId },
    include: { lines: { orderBy: { position: "asc" } }, org: true, customer: true, paymentMethod: true },
  });
  if (!invoice) throw new FinalizeError("Rechnung nicht gefunden.");
  if (invoice.status !== "DRAFT")
    throw new FinalizeError(`Nur Entwürfe können festgeschrieben werden (Status: ${invoice.status}).`);

  await assertSourceNotSettled(tx, invoice);

  // 1b) refreshIssueDateOnFinalize (Phase 7, §33): ein Entwurf-Rechnungsdatum, das
  // gegenueber dem TATSAECHLICHEN Berliner Kalendertag ("heute", Systemuhr — bewusst NICHT
  // `opts.now`, siehe unten) in der Vergangenheit liegt, wird beim Festschreiben auf
  // `now` nachgezogen — Faelligkeit um dieselbe Tagesdifferenz verschoben. Greift NICHT
  // bei explizit uebergebenem `opts.issueDate` (Ruling) und NICHT auf das Leistungsdatum.
  //
  // "heute" ist die Systemuhr (`new Date()`), nicht `opts.now`: `opts.now` ist ein
  // deterministischer Zeitpunkt-Override fuer Tests/Backdating (ueberall im Repo, z. B.
  // Mahnlauf-Fixtures mit Jahren weit in der Zukunft) — ein Entwurf, dessen issueDate rein
  // durch einen solchen Override "in der Vergangenheit" gegenueber `opts.now` erscheint,
  // ist kein echter stehen gebliebener Entwurf und darf nicht faelschlich nachgezogen
  // werden (sonst wuerden rueckdatierte Testfixtures ihre Faelligkeit verlieren).
  const today = new Date();
  let issueDateBefore: Date | null = null;
  let issueDate = opts.issueDate ?? invoice.issueDate ?? now;
  let dueDate = invoice.dueDate;
  if (!opts.issueDate) {
    const settings = await loadDocumentSettings(invoice.orgId, tx);
    if (settings.refreshIssueDateOnFinalize && invoice.issueDate && berlinDay(invoice.issueDate) < berlinDay(today)) {
      issueDateBefore = invoice.issueDate;
      const diffDays = Math.round((berlinDay(now) - berlinDay(invoice.issueDate)) / DAY_MS);
      issueDate = now;
      if (invoice.dueDate) dueDate = new Date(invoice.dueDate.getTime() + diffDays * DAY_MS);
    }
  }

  // 1) Pflichtangaben. C1 (Fix-Welle): isCorrection wird aus Invoice.correctsInvoiceId
  // abgeleitet — cancel.ts (Vollstorno) UND credit.ts (Teilgutschrift) setzen dieses Feld
  // beim Anlegen des Korrekturbelegs (siehe dort), ein kuenftiger CORRECTION-Beleg ebenso.
  // Damit muessen die neuen Phase-12b-Blocker/die verschaerfte Hinweispruefung NICHT den
  // einzigen GoBD-konformen Korrekturweg fuer bereits festgeschriebene Rechnungen sperren.
  const [billingAddr, shippingAddr] = await Promise.all([
    invoice.billingAddressId
      ? tx.customerAddress.findFirst({ where: { id: invoice.billingAddressId, orgId: invoice.orgId, customerId: invoice.customerId }, select: { countryCode: true } })
      : null,
    invoice.shippingAddressId
      ? tx.customerAddress.findFirst({ where: { id: invoice.shippingAddressId, orgId: invoice.orgId, customerId: invoice.customerId }, select: { countryCode: true } })
      : null,
  ]);
  const problems = validateMandatoryFields(
    {
      taxScheme: invoice.taxScheme,
      deliveryCountryCode: shippingAddr?.countryCode ?? billingAddr?.countryCode ?? null,
      issueDate,
      deliveryDate: invoice.deliveryDate,
      deliveryStart: invoice.deliveryStart,
      deliveryEnd: invoice.deliveryEnd,
      notes: invoice.notes,
      isSmallAmount: opts.isSmallAmount,
      lines: invoice.lines.map((l) => ({
        description: l.description,
        quantityMilli: l.quantityMilli,
        taxRate: l.taxRate,
        taxCategory: l.taxCategory,
        lineType: l.lineType,
      })),
      org: invoice.org,
      customer: { ...invoice.customer, countryCode: billingAddr?.countryCode ?? invoice.customer.countryCode },
    },
    { isCorrection: invoice.correctsInvoiceId != null },
  );
  if (problems.length > 0) {
    throw new FinalizeError("Pflichtangaben unvollständig:\n- " + problems.join("\n- "));
  }

  // 2) Summen-Snapshot. Nicht-ITEM-Zeilen (HEADING/TEXT/SUBTOTAL) gehen nie in Summen/
  // Steuerberechnung ein (§8) — sie tragen zwar bereits lineNetCents=0/taxRate=0
  // (normalizeLines), koennten aber ohne Filter eine zusaetzliche 0-Betrags-Steuergruppe
  // fuer ihre (unveraenderte) taxCategory erzeugen (Fix-Welle, K1).
  const itemLinesForTotals = invoice.lines.filter((l) => l.lineType === "ITEM");
  const totals = computeTaxBreakdown(
    itemLinesForTotals.map((l) => ({ lineNetCents: l.lineNetCents, taxRate: l.taxRate, taxCategory: l.taxCategory })),
    {
      discountPermille: invoice.documentDiscountPermille,
      discountCents: invoice.documentDiscountCents,
      chargePermille: invoice.documentChargePermille,
      chargeCents: invoice.documentChargeCents,
    },
  );

  // Snapshot der Zahlungsmethode (Phase 4a): ab jetzt bleibt der zum Festschreibungs-
  // zeitpunkt gewaehlte Zahlungsweg unveraendert, auch wenn sich die Stammdaten der
  // Zahlungsmethode spaeter aendern (gleiches Prinzip wie Seller-/Buyer-Snapshot).
  const paymentMethodSnapshotJson = invoice.paymentMethod
    ? JSON.stringify({
        code: invoice.paymentMethod.code,
        name: invoice.paymentMethod.name,
        invoiceText: invoice.paymentMethod.invoiceText,
        untdidCode: invoice.paymentMethod.untdidCode,
        bankIban: invoice.paymentMethod.bankIban,
        bankBic: invoice.paymentMethod.bankBic,
        bankName: invoice.paymentMethod.bankName,
      })
    : null;

  // Lastschrift-Snapshot (Phase 18e, BG-19): Glaeubiger-ID/Mandat/Kunden-IBAN werden einmalig
  // eingefroren, damit spaetere Stammdatenaenderungen XML/PDF nicht veraendern. Nur fuer
  // Lastschrift-Methode (Code 59), nie fuer Gutschriften/Storno; unvollstaendig -> NULL.
  const directDebit =
    invoice.paymentMethod?.untdidCode === DIRECT_DEBIT_CODE && invoice.type !== "CREDIT_NOTE"
      ? buildDirectDebitSnapshot(invoice.org, invoice.customer)
      : null;
  const directDebitSnapshotJson = directDebit ? JSON.stringify(directDebit) : null;

  // Parteien-Snapshot (Phase 0): ab jetzt rendern PDF/XML aus diesem Stand.
  // Storno/Teilgutschrift erben den Snapshot des Originals (siehe FinalizeOptions.inheritSnapshotFrom),
  // damit der Korrekturbeleg denselben Empfaenger/Verkaeufer nennt wie das Original.
  const inherited = opts.inheritSnapshotFrom;
  const explicitInherit = !!inherited?.sellerSnapshotJson && !!inherited?.buyerSnapshotJson;
  // Fix-Welle B4 (Ruling Koordinator): eine Abschlags-/Teil-/Schlussrechnung traegt bereits
  // BEI ANLAGE (createDownpaymentInvoice/createPartialInvoice/createFinalInvoice) einen von
  // der Quelle geerbten Snapshot (snapshotSource "INHERITED"). Wurde der Snapshot NICHT
  // explizit ueber opts.inheritSnapshotFrom uebergeben (Storno-Pfad), aber der Entwurf
  // traegt bereits einen solchen geerbten, vollstaendigen Snapshot, bleibt er beim
  // Festschreiben UNVERAENDERT bestehen — ohne diese Ausnahme baute die Festschreibung
  // bislang still einen frischen Live-Snapshot aus dem DANN aktuellen Kundenstamm und
  // ueberschrieb damit z. B. den Namen des Kunden zum Zeitpunkt des Ursprungsangebots.
  const draftInherited = !explicitInherit && invoice.snapshotSource === "INHERITED" && !!invoice.sellerSnapshotJson && !!invoice.buyerSnapshotJson;
  const canInherit = explicitInherit || draftInherited;
  const sellerSnapshotJson = explicitInherit
    ? inherited!.sellerSnapshotJson
    : draftInherited
      ? invoice.sellerSnapshotJson
      : JSON.stringify(buildSellerSnapshot(invoice.org));
  // Phase 8a (§29/§31): der Buyer-Snapshot beruecksichtigt die AM BELEG gewaehlte
  // Rechnungsadresse (`billingAddressId`) und die Kunden-Zusatzfelder — dieselbe Funktion
  // wie bei Anlage eines Geschaeftsdokuments (resolveBuyerSnapshot), damit Erstellung und
  // Festschreibung denselben Snapshot bauen. Phase 14a (Task 5, BG-13/BG-15): zusaetzlich
  // die am Beleg gewaehlte Lieferadresse (`invoice.shippingAddressId`) — nur Rechnungen
  // kennen dieses Feld (Quote/Geschaeftsdokument nicht), daher NUR hier uebergeben.
  const buyerSnapshotJson = explicitInherit
    ? inherited!.buyerSnapshotJson
    : draftInherited
      ? invoice.buyerSnapshotJson
      : JSON.stringify(
          await resolveBuyerSnapshot(tx, invoice.orgId, invoice.customer, invoice.contactPersonId, invoice.billingAddressId, invoice.shippingAddressId),
        );
  // Ansprechpartner-Snapshot (§30): Storno/Teilgutschrift bzw. ein bereits vererbter
  // Entwurf-Snapshot erben den Snapshot des Originals (fehlt er dort — Altbelege vor
  // Phase 8a —, bleibt er `null`); sonst wird er aus dem am Beleg gewaehlten
  // Ansprechpartner gebaut.
  let contactSnapshotJson: string | null;
  if (explicitInherit) {
    contactSnapshotJson = inherited!.contactSnapshotJson ?? null;
  } else if (draftInherited) {
    contactSnapshotJson = invoice.contactSnapshotJson ?? null;
  } else if (invoice.contactPersonId) {
    const contact = await tx.contactPerson.findFirst({ where: { id: invoice.contactPersonId, orgId: invoice.orgId } });
    contactSnapshotJson = contact
      ? JSON.stringify(buildContactSnapshot({ firstName: contact.firstName, lastName: contact.lastName, role: contact.role, email: contact.email, phone: contact.phone }))
      : null;
  } else {
    contactSnapshotJson = null;
  }
  const snapshotSource: SnapshotSource = canInherit ? "INHERITED" : "FINALIZE";

  // S6 (Fix-Welle Final-Review): die effektiven Druckoptionen bei Festschreibung
  // einfrieren (vollstaendig gemergter Satz), damit eine spaetere globale Aenderung
  // (z. B. showTaxRatePerLine org-weit deaktiviert) den Reprint einer bereits
  // festgeschriebenen Rechnung nicht mehr veraendert.
  //
  // Phase 11b, Task 6: dasselbe gilt fuer das PDF-Layout — vor dem Einfrieren wird es
  // GENAU EINMAL ueber `resolveLayoutId` aufgeloest (Beleg-Override aus einem evtl.
  // bereits gesetzten `printOptionsJson.layoutId` > Typ-Map > Organisationsstandard >
  // "standard") und dann in `frozenPrintOptionsJson` eingefroren — eine spaetere Aenderung
  // des Organisations-/Typ-Layouts darf das Layout eines bereits festgeschriebenen Belegs
  // nicht mehr veraendern (analog den zehn Druckoptions-Schaltern oben).
  const globalPrintSettings = await loadPrintSettings(invoice.orgId, tx);
  const brand = await loadBrandingSettings(invoice.orgId, tx);
  const effectiveOptions = effectivePrintOptions(globalPrintSettings, invoice.printOptionsJson);
  const layoutRef = resolveLayoutId({
    overrideLayoutId: effectiveOptions.layoutId ?? null,
    layoutByType: brand.layoutByType,
    orgDefault: brand.layoutId,
    docType: invoiceTypeToLayoutDocType(invoice.type),
  });
  // Phase 16g: ein zugeordnetes Design wird mit seiner aktuellen Version eingefroren (in derselben Tx).
  const layoutSelection = await resolveLayoutSelection(tx, invoice.orgId, { ref: layoutRef, frozenVersionId: effectiveOptions.layoutVersionId ?? null });
  const frozenPrintOptionsJson = freezePrintOptionsJson(globalPrintSettings, invoice.printOptionsJson, layoutSelection.layoutId, layoutSelection.layoutVersionId);

  // 2b) Phase 5 (§14 Abs.5 S.2 UStG): Schlussrechnung -> Abzugs-Snapshot je Abschlagsrechnung/
  // Steuersatz. Laeuft VOR dem Claim, damit eine unzulaessige Ueberdeckung (Abschlaege >
  // Gesamtleistung je Satz) die Rechnung nicht festschreibt und keine Nummer verbraucht.
  let prepaidCents = 0;
  let payableCents: number | null = null;
  // Phase 16b: je Abschlag-Steuerzeile der eingefrorene Kurs DIESES Abschlags (EUR-Ausweis, siehe snapshot.ts).
  const deductionFx: DeductionFxEntry[] = [];
  let creditedDownpayments: { number: string; creditNotes: string[] }[] = [];
  let finalDeductionRows: Array<{
    downpaymentInvoiceId: string;
    number: string;
    issueDate: Date;
    netCents: number;
    taxCents: number;
    grossCents: number;
    taxRate: number;
    taxCategory: string;
  }> = [];

  if (invoice.type === "FINAL") {
    if (!invoice.sourceId) throw new FinalizeError("Schlussrechnung ohne Quellangebot kann nicht festgeschrieben werden.");

    // Quelle, dann Abschlaege sperren: weder ein weiterer Abschlag noch eine Gutschrift dazu laeuft parallel.
    await lockRow(tx, "Quote", invoice.sourceId, invoice.orgId);
    const linked = await activeQuoteInvoices(tx, invoice.orgId, invoice.sourceId);
    await lockRows(tx, invoice.orgId, linked.downpayments.map((d) => ({ table: "Invoice", id: d.id })));
    const downpayments = await effectiveDownpayments(tx, invoice.orgId, invoice.sourceId);

    const overCredited = downpayments.find((d) => d.rows.some((r) => r.netCents < 0 || r.taxCents < 0));
    if (overCredited) {
      throw new FinalizeError(
        `Die Gutschriften ${overCredited.creditNumbers.join(", ")} uebersteigen den Abschlag ${overCredited.number} in mindestens einem Steuersatz — der Abzug kann nicht ermittelt werden.`,
      );
    }
    creditedDownpayments = downpayments.filter((d) => d.creditNumbers.length > 0).map((d) => ({ number: d.number, creditNotes: d.creditNumbers }));

    const finalBuckets: RateBucket[] = totals.breakdown.map((b) => ({
      key: `${b.taxCategory}:${b.taxRate}`,
      taxCategory: b.taxCategory,
      taxRate: b.taxRate,
      netCents: b.netCents,
    }));

    // Abschlag abzueglich seiner Gutschriften; ein voll gutgeschriebener Abschlag entfaellt.
    const deductionInputs = capRoundingExcess(
      finalBuckets,
      downpayments.flatMap((d) =>
        d.rows.map((r): DeductionInput & { downpaymentInvoiceId: string; number: string; issueDate: Date; fxRateMicros: number | null } => ({
          ...r,
          downpaymentInvoiceId: d.id,
          number: d.number,
          issueDate: d.issueDate,
          fxRateMicros: d.fxRateMicros,
        })),
      ),
    ).filter((r) => r.grossCents !== 0);
    deductionFx.push(...deductionInputs.map((r) => ({ taxCents: r.taxCents, fxRateMicros: r.fxRateMicros })));

    try {
      const summary = deductionsFor(finalBuckets, deductionInputs);
      prepaidCents = summary.totalDeductedGrossCents;
    } catch (e) {
      if (e instanceof PricingError) throw new FinalizeError(`Abschlaege uebersteigen die Gesamtleistung: ${e.message}`);
      throw e;
    }

    payableCents = payableAmountCents(totals.grossTotalCents, prepaidCents, invoice.roundingCents);
    if (payableCents < 0) {
      throw new FinalizeError("Abschlaege uebersteigen die Gesamtleistung der Schlussrechnung.");
    }

    finalDeductionRows = deductionInputs.map((d) => ({
      downpaymentInvoiceId: d.downpaymentInvoiceId,
      number: d.number,
      issueDate: d.issueDate,
      netCents: d.netCents,
      taxCents: d.taxCents,
      grossCents: d.grossCents,
      taxRate: d.taxRate,
      taxCategory: d.taxCategory,
    }));
  }

  // 2b') Rundungsbetrag BT-114 (nur aus der Brutto-Eingabe oder als Spiegel im Storno): Zahlbetrag
  // BT-115 = BT-112 - BT-113 + BT-114 (EN 16931 BR-CO-16). Die Grenze (1 Cent je Steuersatz) gilt fuer
  // Ausgangsrechnungen; ein Storno uebernimmt den Betrag des Originals unveraendert mit Gegenvorzeichen.
  if (invoice.roundingCents !== 0) {
    if (invoice.correctsInvoiceId == null && !roundingAllowedFor(invoice.type)) {
      throw new FinalizeError("Ein Rundungsbetrag ist nur bei einer Rechnung zulaessig; Positionen neu speichern.");
    }
    if (invoice.correctsInvoiceId == null && !roundingWithinLimit(invoice.roundingCents, totals.breakdown.length)) {
      throw new FinalizeError("Rundungsbetrag ist groesser als 1 Cent je Steuersatz; Positionen neu speichern.");
    }
    if (invoice.type !== "FINAL") payableCents = payableAmountCents(totals.grossTotalCents, 0, invoice.roundingCents);
  }

  // 2c) Phase 16b: Kurs + EUR-Summen einfrieren (§ 16 Abs. 6 UStG). VOR dem Claim, damit ein
  // fehlender Kurs keine Nummer verbraucht; die Werte landen in derselben Claim-Zeile, also vor
  // jeder Archivierung (16a friert PDF/XML erst bei der ersten Ausgabe ein).
  const fx = await resolveFxSnapshot(tx, {
    orgId: invoice.orgId,
    currency: invoice.currency,
    fxOverrideMicros: invoice.fxOverrideMicros,
    correctsInvoiceId: invoice.correctsInvoiceId,
    deliveryDate: invoice.deliveryDate,
    deliveryEnd: invoice.deliveryEnd,
    issueDate,
    now,
    taxTotalCents: totals.taxTotalCents,
    netTotalCents: totals.netTotalCents,
    taxBreakdown: totals.breakdown,
  });

  // Schlussrechnung in Fremdwaehrung: volle Steuer (BT-110/111) zum Kurs der Schlussrechnung
  // (oben); zusaetzlich die bereits mit Abschlaegen abgerechnete EUR-Steuer je Abschlag zu
  // dessen eigenem Kurs (Hash-Kette; PDF-Ausweis ueber loadDeductedTaxEurCents).
  const deductedTaxEur = invoice.type === "FINAL" && fx.fxRateMicros !== null ? deductedTaxEurCents(deductionFx, fx.fxRateMicros) : null;

  // § 286 Abs. 3 BGB: Verzugshinweis fuer Verbraucher beim Festschreiben einfrieren (Vorgabe am Beleg,
  // sonst Kundentyp und Einstellung); Gutschrift/Storno/Korrektur nie.
  const consumerDefaultNotice = resolveConsumerDefaultNotice({
    status: "DRAFT",
    type: invoice.type,
    stored: invoice.consumerDefaultNotice,
    customerType: invoice.customer.type,
    settingEnabled: (await loadDocumentSettings(invoice.orgId, tx)).consumerDefaultNotice,
  });

  // Skonto-Basis (brutto) einfrieren: der Zahlbetrag nach dem Festschreiben (Schlussrechnung: Brutto minus
  // Abschlaege), nur wenn eine Skonto-Frist gesetzt ist. PDF, E-Rechnung und Bankabgleich rechnen darauf.
  const hasSkonto =
    ((invoice.skonto1Permille ?? 0) > 0 && (invoice.skonto1Days ?? 0) > 0) ||
    ((invoice.skonto2Permille ?? 0) > 0 && (invoice.skonto2Days ?? 0) > 0);
  const skontoBaseCents = hasSkonto ? (payableCents ?? totals.grossTotalCents) : null;

  // Deckt der Abzug die Schlussrechnung vollstaendig, ist nichts mehr zu zahlen.
  const status = invoice.type === "FINAL" && payableCents === 0 ? "PAID" : "FINALIZED";

  // 3) Atomarer Status-Claim: nur wenn noch DRAFT. Verhindert unter Nebenläufigkeit
  //    (Postgres READ COMMITTED) doppelte Festschreibung + doppelten Nummern-Verbrauch.
  const claim = await tx.invoice.updateMany({
    where: { id: invoiceId, status: "DRAFT" },
    data: {
      status,
      finalizedAt: now,
      issueDate,
      dueDate,
      netTotalCents: totals.netTotalCents,
      taxTotalCents: totals.taxTotalCents,
      grossTotalCents: totals.grossTotalCents,
      taxBreakdownJson: JSON.stringify(totals.breakdown),
      sellerSnapshotJson,
      buyerSnapshotJson,
      contactSnapshotJson,
      snapshotSource,
      snapshotAt: now,
      paymentMethodSnapshotJson,
      directDebitSnapshotJson,
      printOptionsJson: frozenPrintOptionsJson,
      consumerDefaultNotice,
      fxRateMicros: fx.fxRateMicros,
      fxRateDate: fx.fxRateDate,
      fxRateSource: fx.fxRateSource,
      taxTotalEurCents: fx.taxTotalEurCents,
      netTotalEurCents: fx.netTotalEurCents,
      skontoBaseCents,
      ...(invoice.type === "FINAL" ? { prepaidCents, payableCents } : {}),
      // Rundungsbetrag: Zahlbetrag neu aus dem festgeschriebenen Gesamtbetrag (Entwurfswert nur Vorschau).
      ...(invoice.type !== "FINAL" && invoice.roundingCents !== 0 ? { payableCents } : {}),
    },
  });
  if (claim.count === 0) {
    throw new FinalizeError("Rechnung wurde zwischenzeitlich bereits festgeschrieben.");
  }

  if (finalDeductionRows.length > 0) {
    await tx.finalInvoiceDeduction.createMany({
      data: finalDeductionRows.map((r) => ({ finalInvoiceId: invoiceId, ...r })),
    });
  }

  // 4) Nummer ERST nach gewonnenem Claim vergeben -> der Verlierer verbraucht keine Nummer (kein Loch).
  const docType = invoice.type === "CREDIT_NOTE" ? "CREDIT_NOTE" : "INVOICE";
  // B3 (Final-Review): ueber assignDocumentNumber() vergeben — liest/schreibt die AKTIVE
  // Zeile (year 0 bei yearlyReset:false), statt hart auf `year: now.getFullYear()` zu
  // vergeben (das ignorierte "jaehrlich zuruecksetzen = aus" komplett).
  const number = await assignDocumentNumber(tx, invoice.orgId, docType, now);
  await tx.invoice.update({ where: { id: invoiceId }, data: { number } });
  // Lagerbestand: Abgang der Artikel mit Bestandsfuehrung, in derselben Transaktion (Bestand unter null haelt nie auf).
  await bookSaleWithinTx(tx, { orgId: invoice.orgId, invoiceId, type: invoice.type, lines: invoice.lines, actor, now });
  // Buchhaltung (Outbox): nur eine Buchungsaufgabe, wenn eingeschaltet; gebucht wird im seriellen Lauf (A4).
  await enqueuePostingWithinTx(tx, { orgId: invoice.orgId, origin: "INVOICE", originId: invoiceId, createdBy: actor });

  // 4b) Bezahllink (Online-Zahlung): Anbieter aufloesen und Link in derselben Transaktion anlegen
  // (kein Netzaufruf; der Vorgang beim Anbieter entsteht erst beim Klick des Kunden). Alle Wege
  // (UI, REST, MCP, Abo-Lauf, Sammelrechnung) laufen ueber diese Stelle.
  const payLinkChoice = await resolveForFinalizeWithinTx(tx, {
    orgId: invoice.orgId,
    invoiceType: invoice.type,
    payableCents: payableCents ?? totals.grossTotalCents,
    currency: invoice.currency,
    paymentMethod: invoice.paymentMethod ? { code: invoice.paymentMethod.code, onlineProvider: invoice.paymentMethod.onlineProvider } : null,
    customerOnlineProvider: invoice.customer.onlinePaymentProvider,
    hasDirectDebitMandate: directDebit !== null,
  });
  if (payLinkChoice) {
    await createPayLinkWithinTx(tx, { orgId: invoice.orgId, invoiceId, provider: payLinkChoice.provider, onDocument: payLinkChoice.onDocument, actor, now });
    if (payLinkChoice.missingBaseUrl) {
      // Der Link steht dann nur in Mail/Portal; das festgeschriebene Dokument bleibt unveraendert (Archiv = Beleg).
      await notifyOnlinePaymentWithinTx(tx, invoice.orgId, {
        type: "ONLINE_PAYMENT_ISSUE",
        title: "Bezahllink nicht auf dem Beleg: APP_BASE_URL fehlt",
        body: "Beim Festschreiben war APP_BASE_URL nicht gesetzt; der Bezahllink steht nicht auf dem Beleg. In Mail und Portal erscheint er erst, wenn APP_BASE_URL gesetzt ist. APP_BASE_URL vor dem Festschreiben setzen.",
        invoiceId,
        dedupeKey: `online:nobaseurl:${berlinDateKey(now)}`,
        at: now,
      });
    }
  }

  // 5) Audit
  await appendChangeLog(tx, {
    orgId: invoice.orgId,
    entity: "INVOICE",
    entityId: invoiceId,
    action: "FINALIZE",
    actor,
    at: now,
    diff: {
      number,
      status,
      grossTotalCents: totals.grossTotalCents,
      snapshotSource,
      ...(skontoBaseCents !== null ? { skontoBaseCents } : {}),
      ...(invoice.roundingCents !== 0 ? { roundingCents: invoice.roundingCents, payableCents } : {}),
      // Bezahllink: nur Anbieter und Dokumentanzeige, nie das Token.
      ...(payLinkChoice ? { payLink: { provider: payLinkChoice.provider, onDocument: payLinkChoice.onDocument } } : {}),
      // Phase 16b: eingefrorener Kurs in der Hash-Kette (nur Fremdwaehrung; EUR ohne Kurs).
      ...(fx.fxRateMicros !== null
        ? {
            currency: invoice.currency,
            fxRateMicros: fx.fxRateMicros,
            fxRateDate: fx.fxRateDate?.toISOString() ?? null,
            fxRateSource: fx.fxRateSource,
            taxTotalEurCents: fx.taxTotalEurCents,
            netTotalEurCents: fx.netTotalEurCents,
            ...(deductedTaxEur !== null ? { deductedTaxEurCents: deductedTaxEur } : {}),
          }
        : {}),
      ...(issueDateBefore
        ? { issueDateBefore: issueDateBefore.toISOString(), issueDateAfter: issueDate.toISOString() }
        : {}),
      // B9 (Fix-Welle): der Abzugs-Snapshot ist der rechtlich entscheidende Teil einer
      // Schlussrechnung (Abschn. 14.8 UStAE) — er gehoert in die Hash-Kette, nicht nur
      // in die (davon unabhaengige) `FinalInvoiceDeduction`-Tabelle. Nur bei type FINAL
      // nicht-leer; bei allen anderen Rechnungstypen bleiben es leere Defaults.
      ...(invoice.type === "FINAL"
        ? { prepaidCents, payableCents, deductedInvoiceNumbers: finalDeductionRows.map((r) => r.number), ...(creditedDownpayments.length > 0 ? { creditedDownpayments } : {}) }
        : {}),
    },
  });
  await logActivity(tx, { orgId: invoice.orgId, entityType: "INVOICE", entityId: invoiceId, type: "FINALIZED", actor, at: now, data: { number } });

  const result = await tx.invoice.findUnique({
    where: { id: invoiceId },
    include: { lines: { orderBy: { position: "asc" } }, org: true, customer: true },
  });

  // Webhook-Outbox (Phase 10, Task 5, task-5-facts.md): IN DERSELBEN Tx wie der obige
  // ChangeLog-Eintrag. Deckt automatisch JEDEN Aufrufer von finalizeWithinTx ab (direktes
  // Festschreiben, Storno-Gutschrift, Teil-/Abschlags-/Schlussrechnung, Abo-Lauf,
  // Angebotsannahme) — genau ein Emit-Call-Site fuer "invoice.finalized".
  await emitEvent(tx, {
    orgId: invoice.orgId,
    type: "invoice.finalized",
    objectName: "Invoice",
    objectId: invoiceId,
    data: serializeInvoice(result!, new Set()),
    now,
  });

  return result!;
}

/** Fertiger Erfolgssatz (wie das Ergebnis von `finalizeWithinTx`), falls die Rechnung bereits festgeschrieben ist; sonst `undefined`. */
export async function loadFinalizedInvoice(invoiceId: string) {
  const inv = await dbInternal.invoice.findUnique({
    where: { id: invoiceId },
    include: { lines: { orderBy: { position: "asc" } }, org: true, customer: true },
  });
  return inv && inv.status !== "DRAFT" && inv.number ? inv : undefined;
}

export async function finalizeInvoice(invoiceId: string, opts: FinalizeOptions = {}) {
  // Kettenkonflikt mit einem parallelen ChangeLog-Schreiber: die ganze Transaktion (inkl. Nummernvergabe) rollt
  // zurueck und wird wiederholt; ist die Rechnung zwischenzeitlich festgeschrieben, wird dieser Satz geliefert.
  const result = await withChangeLogRetry(() => dbInternal.$transaction((tx) => finalizeWithinTx(tx, invoiceId, opts)), {
    attempts: CHAIN_RETRY_ATTEMPTS,
    alreadyDone: () => loadFinalizedInvoice(invoiceId),
  });
  // Phase 16e: OSS-Schwelle erst nach dem Commit pruefen (der Hook wirft nie, Fehler werden dort geloggt).
  await onInvoiceFinalizedOss(result.orgId, invoiceId, opts.now);
  await onInvoiceFinalizedKu(result.orgId, opts.now);
  return result;
}
