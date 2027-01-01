/**
 * Pruefer-Export: Onlineshop-Bestellungen und Erstattungen, Online-Zahlungen, Zahlungsauftraege, Bankimporte und die
 * Zuordnung der Bankgutschriften zu Rechnungen. Zugangsdaten, Zahlungslinks und Tokens sind nie enthalten.
 */
import { dbInternal } from "@/lib/db";
import { exportTable, paged, type ExportTable, type TableContext } from "./define";
import { withInvoiceNumber } from "./lookup";

const orders = (ctx: TableContext) => ({ orgId: ctx.orgId, orderedAt: ctx.window });

export const paymentOrderFile = (id: string): string => `zahlungsauftraege/${id}.xml`;

export const COMMERCE_TABLES: readonly ExportTable[] = [
  exportTable({
    file: "shops.csv",
    name: "Onlineshops",
    description: "Verbundene Onlineshops (aktueller Stand, ohne Zugangsdaten): wie Bestellungen uebernommen werden (INVOICE = Rechnung, INCOME = Einnahme)",
    key: 1,
    source: async (ctx) =>
      dbInternal.shopConnection.findMany({
        where: { orgId: ctx.orgId }, orderBy: { id: "asc" },
        select: {
          id: true, provider: true, name: true, status: true, host: true, mode: true, invoiceAction: true, incomeGrouping: true, autoBook: true, recordPayments: true, goodsKind: true, deductStock: true, importFrom: true, syncedUntil: true,
          createdBy: true, createdAt: true, updatedAt: true,
        },
      }),
    cols: [
      ["shop_id", "text", "id"], ["anbieter", "text", "provider"], ["name", "text", "name"], ["status", "text", "status"], ["adresse", "text", "host"], ["uebernahme", "text", "mode"], ["rechnung_als", "text", "invoiceAction"],
      ["einnahmen_buendeln", "text", "incomeGrouping"], ["sofort_buchen", "bool", "autoBook"], ["zahlungen_eintragen", "bool", "recordPayments"], ["warenart", "text", "goodsKind"], ["lager_abbuchen", "bool", "deductStock"],
      ["bestellungen_ab", "date", "importFrom"], ["gelesen_bis", "datetime", "syncedUntil"], ["erfasst_von", "text", "createdBy"], ["erfasst_am", "datetime", "createdAt"], ["geaendert_am", "datetime", "updatedAt"],
    ],
  }),
  exportTable({
    file: "shop_bestellungen.csv",
    name: "Shopbestellungen",
    description: "Bestellungen aus Onlineshops mit Bestelldatum im Zeitraum; status DONE = uebernommen (beleg oder einnahme_id), IGNORED = bewusst nicht uebernommen (grund), sonst offen; gebuehr = vom Anbieter einbehalten",
    key: 1,
    refs: [{ columns: ["shop_id"], file: "shops.csv" }, { columns: ["beleg"], file: "rechnungen.csv" }, { columns: ["einnahme_id"], file: "einnahmen.csv" }],
    source: async function* (ctx) {
      const pages = paged((p) =>
        dbInternal.shopOrder.findMany({
          where: orders(ctx), orderBy: { id: "asc" }, ...p,
          select: {
            id: true, connectionId: true, externalId: true, number: true, orderedAt: true, paidAt: true, externalStatus: true, currency: true, netCents: true, taxCents: true, grossCents: true, buyerName: true, buyerCountry: true,
            paymentLabel: true, paymentMethod: true, transactionId: true, feeCents: true, contentHash: true, state: true, reasonCode: true, reasonText: true, invoiceId: true, incomeId: true, paymentAt: true, processedAt: true, createdAt: true,
          },
        }),
      );
      for await (const page of pages) yield await withInvoiceNumber(ctx.orgId, page);
    },
    cols: [
      ["bestellung_id", "text", "id"], ["shop_id", "text", "connectionId"], ["bestellnummer", "text", "number"], ["kennung_im_shop", "text", "externalId"], ["bestelldatum", "date", "orderedAt"], ["bezahlt_am", "date", "paidAt"],
      ["status_im_shop", "text", "externalStatus"], ["waehrung", "text", "currency"], ["netto", "amount", "netCents"], ["steuer", "amount", "taxCents"], ["brutto", "amount", "grossCents"], ["kunde", "text", "buyerName"],
      ["land", "text", "buyerCountry"], ["zahlungsart_im_shop", "text", "paymentLabel"], ["zahlungsart", "text", "paymentMethod"], ["zahlungsreferenz", "text", "transactionId"], ["gebuehr", "amount", "feeCents"],
      ["status", "text", "state"], ["grund_code", "text", "reasonCode"], ["grund", "text", "reasonText"], ["beleg", "text", "invoiceNumber"], ["einnahme_id", "text", "incomeId"], ["zahlung_eingetragen_am", "datetime", "paymentAt"],
      ["verarbeitet_am", "datetime", "processedAt"], ["pruefsumme", "text", "contentHash"], ["erfasst_am", "datetime", "createdAt"],
    ],
  }),
  exportTable({
    file: "shop_erstattungen.csv",
    name: "Shoperstattungen",
    description: "Erstattungen aus Onlineshops mit Datum im Zeitraum (brutto positiv)",
    key: 1,
    refs: [{ columns: ["bestellung_id"], file: "shop_bestellungen.csv" }, { columns: ["gutschrift"], file: "rechnungen.csv" }, { columns: ["einnahme_id"], file: "einnahmen.csv" }],
    source: async function* (ctx) {
      const pages = paged((p) =>
        dbInternal.shopRefund.findMany({
          where: { orgId: ctx.orgId, refundedAt: ctx.window }, orderBy: { id: "asc" }, ...p,
          select: { id: true, orderId: true, externalId: true, refundedAt: true, grossCents: true, state: true, reasonCode: true, reasonText: true, creditInvoiceId: true, incomeId: true, processedAt: true, createdAt: true },
        }),
      );
      for await (const page of pages) yield await withInvoiceNumber(ctx.orgId, page.map((r) => ({ ...r, invoiceId: r.creditInvoiceId })));
    },
    cols: [
      ["erstattung_id", "text", "id"], ["bestellung_id", "text", "orderId"], ["kennung_im_shop", "text", "externalId"], ["datum", "date", "refundedAt"], ["brutto", "amount", "grossCents"], ["status", "text", "state"],
      ["grund_code", "text", "reasonCode"], ["grund", "text", "reasonText"], ["gutschrift", "text", "invoiceNumber"], ["einnahme_id", "text", "incomeId"], ["verarbeitet_am", "datetime", "processedAt"], ["erfasst_am", "datetime", "createdAt"],
    ],
  }),
  exportTable({
    file: "shop_abrufe.csv",
    name: "Shopabrufe",
    description: "Abrufe und Dateiuebernahmen aus Onlineshops im Zeitraum mit Anzahl der gelesenen und uebernommenen Bestellungen",
    key: 1,
    refs: [{ columns: ["shop_id"], file: "shops.csv" }],
    source: (ctx) => paged((p) => dbInternal.shopRun.findMany({ where: { orgId: ctx.orgId, startedAt: ctx.window }, orderBy: { id: "asc" }, ...p })),
    cols: [
      ["abruf_id", "text", "id"], ["shop_id", "text", "connectionId"], ["ausloeser", "text", "trigger"], ["beginn", "datetime", "startedAt"], ["ende", "datetime", "finishedAt"], ["fehler", "text", "errorCode"], ["gelesen", "int", "ordersRead"],
      ["neu", "int", "ordersNew"], ["uebernommen", "int", "done"], ["zu_pruefen", "int", "review"], ["fehlgeschlagen", "int", "failed"],
    ],
  }),
  exportTable({
    file: "online_zahlungen.csv",
    name: "Onlinezahlungen",
    description: "Zahlungsvorgaenge bei Zahlungsanbietern, begonnen im Zeitraum (auch abgebrochene); gebuchte Zahlungen stehen in zahlungen.csv, referenz nennt dort dieselbe Anbieter-Kennung",
    key: 1,
    refs: [{ columns: ["beleg"], file: "rechnungen.csv" }],
    source: (ctx) =>
      paged((p) =>
        dbInternal.paymentProviderAttempt.findMany({
          where: { orgId: ctx.orgId, createdAt: ctx.window }, orderBy: { id: "asc" }, ...p,
          select: {
            id: true, provider: true, providerObjectId: true, providerPaymentRef: true, paypalRef: true, amountCents: true, currency: true, status: true, expiresAt: true, createdAt: true, updatedAt: true,
            payLink: { select: { invoice: { select: { number: true } } } },
          },
        }),
      ),
    cols: [
      ["vorgang_id", "text", "id"], ["beleg", "text", (r) => r.payLink.invoice.number], ["anbieter", "text", "provider"], ["vorgang_beim_anbieter", "text", "providerObjectId"], ["zahlung_beim_anbieter", "text", "providerPaymentRef"],
      ["paypal_vorgang", "text", "paypalRef"], ["betrag", "amount", "amountCents"], ["waehrung", "text", "currency"], ["status", "text", "status"], ["gueltig_bis", "datetime", "expiresAt"], ["begonnen_am", "datetime", "createdAt"],
      ["geaendert_am", "datetime", "updatedAt"],
    ],
  }),
  exportTable({
    file: "online_zahlungsmeldungen.csv",
    name: "Zahlungsmeldungen",
    description: "Meldungen der Zahlungsanbieter mit Eingang im Zeitraum und was das Programm daraus gemacht hat (APPLIED gebucht, IGNORED ohne Wirkung, ERROR)",
    key: 1,
    refs: [{ columns: ["vorgang_id"], file: "online_zahlungen.csv" }],
    source: (ctx) => paged((p) => dbInternal.paymentProviderEvent.findMany({ where: { orgId: ctx.orgId, receivedAt: ctx.window }, orderBy: { id: "asc" }, ...p })),
    cols: [
      ["meldung_id", "text", "id"], ["vorgang_id", "text", "attemptId"], ["anbieter", "text", "provider"], ["meldung_beim_anbieter", "text", "eventId"], ["art", "text", "type"], ["vorgang_beim_anbieter", "text", "objectId"],
      ["ergebnis", "text", "result"], ["hinweis", "text", "detail"], ["eingegangen_am", "datetime", "receivedAt"],
    ],
  }),
  exportTable({
    file: "zahlungsauftraege.csv",
    name: "Zahlungsauftraege",
    description: "Sammelueberweisungen, erstellt im Zeitraum; die Datei fuer die Bank liegt unveraendert im Ordner zahlungsauftraege/ (status REVERTED = zurueckgenommen)",
    key: 1,
    source: (ctx) => paged((p) => dbInternal.paymentOrder.findMany({ where: { orgId: ctx.orgId, createdAt: ctx.window }, orderBy: { id: "asc" }, ...p, omit: { fileXml: true, requestKey: true } })),
    cols: [
      ["auftrag_id", "text", "id"], ["status", "text", "status"], ["nachricht_id", "text", "messageId"], ["ausfuehrung_am", "date", "executionDate"], ["auftraggeber", "text", "debtorName"], ["auftraggeber_iban", "text", "debtorIban"],
      ["auftraggeber_bic", "text", "debtorBic"], ["anzahl", "int", "itemCount"], ["summe", "amount", "totalCents"], ["datei_im_export", "text", (r) => paymentOrderFile(r.id)], ["dateiname", "text", "fileName"], ["sha256", "text", "fileSha256"],
      ["erfasst_von", "text", "createdBy"], ["erfasst_am", "datetime", "createdAt"], ["zurueckgenommen_von", "text", "revertedBy"], ["zurueckgenommen_am", "datetime", "revertedAt"],
    ],
  }),
  exportTable({
    file: "zahlungsauftrag_posten.csv",
    name: "Zahlungsauftragsposten",
    description: "Einzelne Ueberweisungen der Zahlungsauftraege des Zeitraums",
    key: 1,
    refs: [{ columns: ["auftrag_id"], file: "zahlungsauftraege.csv" }, { columns: ["eingang_id"], file: "eingangsrechnungen.csv" }],
    source: (ctx) => paged((p) => dbInternal.paymentOrderItem.findMany({ where: { orgId: ctx.orgId, order: { createdAt: ctx.window } }, orderBy: { id: "asc" }, ...p })),
    cols: [
      ["posten_id", "text", "id"], ["auftrag_id", "text", "orderId"], ["position", "int", "position"], ["eingang_id", "text", "incomingInvoiceId"], ["empfaenger", "text", "creditorName"], ["empfaenger_iban", "text", "creditorIban"],
      ["verwendungszweck", "text", "remittance"], ["end_to_end_id", "text", "endToEndId"], ["betrag", "amount", "amountCents"], ["skonto", "amount", "skontoCents"], ["neue_iban_bestaetigt", "bool", "ibanConfirmed"],
      ["freigegeben_von", "text", "releasedBy"], ["freigegeben_am", "datetime", "releasedAt"],
    ],
  }),
  exportTable({
    file: "bank_importe.csv",
    name: "Bankimporte",
    description: "Uebernommene Kontoauszuege, erfasst im Zeitraum oder mit Auszugszeitraum im Zeitraum, mit Anzahl der gelesenen, uebernommenen und doppelten Umsaetze",
    key: 1,
    source: (ctx) =>
      paged((p) =>
        dbInternal.bankStatementImport.findMany({
          where: { orgId: ctx.orgId, OR: [{ createdAt: ctx.window }, { periodFrom: { lte: ctx.window.lte }, periodTo: { gte: ctx.window.gte } }, { transactions: { some: { bookingDate: ctx.window } } }] }, orderBy: { id: "asc" }, ...p,
        }),
      ),
    cols: [
      ["import_id", "text", "id"], ["dateiname", "text", "fileName"], ["format", "text", "format"], ["fassung", "text", "schemaVersion"], ["konto_iban", "text", "accountIban"], ["auszug", "text", "statementId"], ["auszug_nr", "text", "seqNo"],
      ["zeitraum_von", "date", "periodFrom"], ["zeitraum_bis", "date", "periodTo"], ["gelesen", "int", "entryCount"], ["uebernommen", "int", "importedCount"], ["doppelt", "int", "duplicateCount"], ["uebergangen", "int", "skippedCount"],
      ["hinweise", "text", "warningsJson"], ["weg", "text", "origin"], ["art", "text", "mode"], ["sha256", "text", "fileSha256"], ["erfasst_von", "text", "createdBy"], ["erfasst_am", "datetime", "createdAt"],
    ],
  }),
  exportTable({
    file: "bank_rechnungszuordnungen.csv",
    name: "Bankzuordnungen Rechnungen",
    description: "Zuordnung von Bankumsaetzen des Zeitraums zu Rechnungen (art PAYMENT Zahlung, SKONTO, REVERSAL Rueckbuchung, UNDO Aufhebung)",
    key: 1,
    refs: [{ columns: ["umsatz_id"], file: "bank_umsaetze.csv" }, { columns: ["beleg"], file: "rechnungen.csv" }],
    source: (ctx) => paged((p) => dbInternal.bankMatch.findMany({ where: { orgId: ctx.orgId, transaction: { bookingDate: ctx.window } }, orderBy: { id: "asc" }, ...p, include: { invoice: { select: { number: true } } } })),
    cols: [
      ["zuordnung_id", "text", "id"], ["umsatz_id", "text", "transactionId"], ["beleg", "text", (r) => r.invoice.number], ["zahlung_id", "text", "paymentId"], ["art", "text", "kind"], ["betrag", "amount", "amountCents"],
      ["bezug_zuordnung", "text", "refMatchId"], ["grund", "text", "reason"], ["bestaetigt_von", "text", "confirmedBy"], ["bestaetigt_am", "datetime", "confirmedAt"],
    ],
  }),
];
