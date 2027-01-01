/**
 * Pruefer-Export: Geschaeftsbriefe und Nebenbelege (Angebote, Auftragsbestaetigungen, Lieferscheine, Abos) und die Verweise
 * zwischen Belegen. Entwuerfe und interne Notizen bleiben draussen.
 */
import { dbInternal } from "@/lib/db";
import { exportTable, paged, type ExportTable, type TableContext } from "./define";
import { invoiceNumbers } from "./lookup";

/** Mit Nummer: auch ein Angebot, das noch als Entwurf gefuehrt wird, kann von Hand verschickt worden sein. */
const quotes = (ctx: TableContext) => ({ orgId: ctx.orgId, number: { not: null }, issueDate: ctx.window });
const notes = quotes;
/** Festgeschriebene Rechnungen des Zeitraums, wie in rechnungen.csv. */
const invoices = (ctx: TableContext) => ({ orgId: ctx.orgId, status: { not: "DRAFT" }, number: { not: null }, issueDate: ctx.window });

interface TaxBucket {
  taxCategory: string;
  taxRate: number;
  netCents: number;
  taxCents: number;
}

/** Aufteilung je Steuersatz aus dem Beleg; eine unlesbare Angabe ergibt keine Zeilen (die Summen stehen in rechnungen.csv). */
function taxBuckets(json: string): TaxBucket[] {
  try {
    const raw: unknown = JSON.parse(json);
    if (!Array.isArray(raw)) return [];
    return raw.filter((b): b is TaxBucket => typeof b === "object" && b !== null && typeof b.taxRate === "number" && typeof b.netCents === "number" && typeof b.taxCents === "number");
  } catch {
    return [];
  }
}

export const DOCUMENT_TABLES: readonly ExportTable[] = [
  exportTable({
    file: "rechnungen_steuersaetze.csv",
    name: "Rechnungen Steuersaetze",
    description: "Netto und Steuer jeder Rechnung des Zeitraums je Steuersatz in Belegwaehrung",
    key: 2,
    refs: [{ columns: ["beleg"], file: "rechnungen.csv" }],
    source: async function* (ctx) {
      for await (const page of paged((p) => dbInternal.invoice.findMany({ where: invoices(ctx), orderBy: { id: "asc" }, ...p, select: { id: true, number: true, currency: true, taxBreakdownJson: true } }))) {
        yield page.flatMap((i) => taxBuckets(i.taxBreakdownJson).map((b, n) => ({ ...b, number: i.number, currency: i.currency, position: n + 1 })));
      }
    },
    cols: [["beleg", "text", "number"], ["zeile", "int", "position"], ["steuerkategorie", "text", "taxCategory"], ["steuersatz", "rate", "taxRate"], ["netto", "amount", "netCents"], ["steuer", "amount", "taxCents"], ["waehrung", "text", "currency"]],
  }),
  exportTable({
    file: "abschlagsabzuege.csv",
    name: "Abgesetzte Abschlaege",
    description: "In Schlussrechnungen des Zeitraums abgesetzte Abschlagsrechnungen je Steuersatz",
    key: 1,
    refs: [{ columns: ["schlussrechnung"], file: "rechnungen.csv" }],
    source: (ctx) =>
      paged((p) => dbInternal.finalInvoiceDeduction.findMany({ where: { finalInvoice: invoices(ctx) }, orderBy: { id: "asc" }, ...p, include: { finalInvoice: { select: { number: true } } } })),
    cols: [
      ["abzug_id", "text", "id"], ["schlussrechnung", "text", (r) => r.finalInvoice.number], ["abschlagsrechnung", "text", "number"], ["abschlagsdatum", "date", "issueDate"],
      ["steuerkategorie", "text", "taxCategory"], ["steuersatz", "rate", "taxRate"], ["netto", "amount", "netCents"], ["steuer", "amount", "taxCents"], ["brutto", "amount", "grossCents"],
    ],
  }),
  exportTable({
    file: "angebote.csv",
    name: "Angebote",
    description: "Angebote, Auftragsbestaetigungen und Proforma-Rechnungen mit Nummer und Datum im Zeitraum, auch noch nicht versendete (status DRAFT) (art ANGEBOT, AUFTRAGSBESTAETIGUNG, PROFORMA)",
    key: 1,
    refs: [{ columns: ["kunde_id"], file: "kundenstamm.csv" }, { columns: ["projekt_id"], file: "projekte.csv" }],
    source: async function* (ctx) {
      const pages = paged((p) =>
        dbInternal.quote.findMany({
          where: quotes(ctx), orderBy: { id: "asc" }, ...p,
          select: {
            id: true, number: true, kind: true, status: true, issueDate: true, validUntil: true, currency: true, taxScheme: true, customerId: true, subject: true, headerText: true, footerText: true, notes: true,
            deliveryTerms: true, paymentTerms: true, customerReference: true, projectId: true, netTotalCents: true, taxTotalCents: true, grossTotalCents: true, documentDiscountPermille: true,
            documentDiscountCents: true, documentChargePermille: true, documentChargeCents: true, sentAt: true, decidedAt: true, createdAt: true, updatedAt: true,
            convertedToInvoiceId: true,
          },
        }),
      );
      for await (const page of pages) {
        const numbers = await invoiceNumbers(ctx.orgId, page.map((q) => q.convertedToInvoiceId));
        yield page.map((q) => ({ ...q, invoiceNumber: q.convertedToInvoiceId === null ? null : numbers.get(q.convertedToInvoiceId) }));
      }
    },
    cols: [
      ["angebot_id", "text", "id"], ["nummer", "text", "number"], ["art", "text", "kind"], ["status", "text", "status"], ["datum", "date", "issueDate"], ["gueltig_bis", "date", "validUntil"],
      ["waehrung", "text", "currency"], ["steuerschema", "text", "taxScheme"], ["kunde_id", "text", "customerId"], ["betreff", "text", "subject"], ["kopftext", "text", "headerText"], ["fusstext", "text", "footerText"],
      ["hinweise", "text", "notes"], ["lieferbedingungen", "text", "deliveryTerms"], ["zahlungsbedingungen", "text", "paymentTerms"], ["kundenreferenz", "text", "customerReference"], ["projekt_id", "text", "projectId"],
      ["netto", "amount", "netTotalCents"], ["steuer", "amount", "taxTotalCents"], ["brutto", "amount", "grossTotalCents"], ["rabatt_promille", "int", "documentDiscountPermille"],
      ["rabatt_betrag", "amount", "documentDiscountCents"], ["aufschlag_promille", "int", "documentChargePermille"], ["aufschlag_betrag", "amount", "documentChargeCents"],
      ["rechnung", "text", "invoiceNumber"], ["versendet_am", "datetime", "sentAt"], ["entschieden_am", "datetime", "decidedAt"], ["erfasst_am", "datetime", "createdAt"], ["geaendert_am", "datetime", "updatedAt"],
    ],
  }),
  exportTable({
    file: "angebot_positionen.csv",
    name: "Angebotspositionen",
    description: "Positionen der Angebote des Zeitraums",
    key: 1,
    refs: [{ columns: ["angebot_id"], file: "angebote.csv" }, { columns: ["artikel_id"], file: "artikel.csv" }],
    source: (ctx) => paged((p) => dbInternal.quoteLine.findMany({ where: { quote: quotes(ctx) }, orderBy: { id: "asc" }, ...p })),
    cols: [
      ["zeile_id", "text", "id"], ["angebot_id", "text", "quoteId"], ["position", "int", "position"], ["positionsart", "text", "lineType"], ["artikelnummer", "text", "articleNumber"], ["artikel_id", "text", "productId"],
      ["beschreibung", "text", "description"], ["beschreibung_lang", "text", "descriptionLong"], ["menge", "quantity", "quantityMilli"], ["einheit", "text", "unit"], ["einzelpreis_netto", "amount", "unitNetPriceCents"],
      ["einzelpreis_exakt", "amount5", "unitNetPriceMilliCents"], ["steuersatz", "rate", "taxRate"], ["steuerkategorie", "text", "taxCategory"], ["rabatt_promille", "int", "discountPermille"],
      ["rabatt_betrag", "amount", "discountCents"], ["zeilensumme_netto", "amount", "lineNetCents"],
    ],
  }),
  exportTable({
    file: "angebot_entscheidungen.csv",
    name: "Angebotsentscheidungen",
    description: "Online angenommene oder abgelehnte Angebote des Zeitraums: wer wann entschieden hat (ohne Zugangslink und IP-Adresse)",
    key: 1,
    refs: [{ columns: ["angebot_id"], file: "angebote.csv" }],
    source: (ctx) =>
      paged((p) =>
        dbInternal.quoteShareLink.findMany({
          where: { orgId: ctx.orgId, decision: { not: null }, quote: quotes(ctx) }, orderBy: { id: "asc" }, ...p,
          select: { id: true, quoteId: true, decision: true, decidedAt: true, deciderName: true, deciderEmail: true, deciderComment: true, createdBy: true, createdAt: true },
        }),
      ),
    cols: [
      ["entscheidung_id", "text", "id"], ["angebot_id", "text", "quoteId"], ["entscheidung", "text", "decision"], ["entschieden_am", "datetime", "decidedAt"], ["name", "text", "deciderName"], ["email", "text", "deciderEmail"],
      ["bemerkung", "text", "deciderComment"], ["link_erstellt_von", "text", "createdBy"], ["link_erstellt_am", "datetime", "createdAt"],
    ],
  }),
  exportTable({
    file: "lieferscheine.csv",
    name: "Lieferscheine",
    description: "Lieferscheine mit Nummer und Datum im Zeitraum",
    key: 1,
    refs: [{ columns: ["kunde_id"], file: "kundenstamm.csv" }],
    source: (ctx) =>
      paged((p) =>
        dbInternal.deliveryNote.findMany({
          where: notes(ctx), orderBy: { id: "asc" }, ...p,
          select: { id: true, number: true, status: true, issueDate: true, deliveryDate: true, shippingDate: true, customerId: true, notes: true, headerText: true, footerText: true, sentAt: true, deliveredAt: true, createdAt: true, updatedAt: true },
        }),
      ),
    cols: [
      ["lieferschein_id", "text", "id"], ["nummer", "text", "number"], ["status", "text", "status"], ["datum", "date", "issueDate"], ["lieferdatum", "date", "deliveryDate"], ["versanddatum", "date", "shippingDate"],
      ["kunde_id", "text", "customerId"], ["hinweise", "text", "notes"], ["kopftext", "text", "headerText"], ["fusstext", "text", "footerText"], ["versendet_am", "datetime", "sentAt"], ["geliefert_am", "datetime", "deliveredAt"],
      ["erfasst_am", "datetime", "createdAt"], ["geaendert_am", "datetime", "updatedAt"],
    ],
  }),
  exportTable({
    file: "lieferschein_positionen.csv",
    name: "Lieferscheinpositionen",
    description: "Positionen der Lieferscheine des Zeitraums",
    key: 1,
    refs: [{ columns: ["lieferschein_id"], file: "lieferscheine.csv" }, { columns: ["artikel_id"], file: "artikel.csv" }],
    source: (ctx) => paged((p) => dbInternal.deliveryNoteLine.findMany({ where: { deliveryNote: notes(ctx) }, orderBy: { id: "asc" }, ...p })),
    cols: [
      ["zeile_id", "text", "id"], ["lieferschein_id", "text", "deliveryNoteId"], ["position", "int", "position"], ["artikelnummer", "text", "articleNumber"], ["artikel_id", "text", "productId"], ["beschreibung", "text", "description"],
      ["menge", "quantity", "quantityMilli"], ["einheit", "text", "unit"], ["einzelpreis_netto", "amount", "unitNetPriceCents"], ["steuersatz", "rate", "taxRate"],
    ],
  }),
  exportTable({
    file: "belegverweise.csv",
    name: "Belegverweise",
    description: "Verweise zwischen Belegen, angelegt bis Ende des Zeitraums (z. B. Angebot wurde Rechnung, Storno zu Rechnung, Lieferschein zu Rechnung); von_nummer und zu_nummer nennen die Belegnummern",
    key: 1,
    source: async function* (ctx) {
      for await (const page of paged((p) => dbInternal.documentRelation.findMany({ where: { orgId: ctx.orgId, createdAt: { lte: ctx.window.lte } }, orderBy: { id: "asc" }, ...p }))) {
        const ids = [...new Set(page.flatMap((r) => [r.fromId, r.toId]))];
        const select = { id: true, number: true } as const;
        const numbers = new Map<string, string | null>();
        for (const found of await Promise.all([
          dbInternal.invoice.findMany({ where: { orgId: ctx.orgId, id: { in: ids } }, select }),
          dbInternal.quote.findMany({ where: { orgId: ctx.orgId, id: { in: ids } }, select }),
          dbInternal.deliveryNote.findMany({ where: { orgId: ctx.orgId, id: { in: ids } }, select }),
          dbInternal.dunning.findMany({ where: { invoice: { orgId: ctx.orgId }, id: { in: ids } }, select }),
        ])) for (const r of found) numbers.set(r.id, r.number);
        yield page.map((r) => ({ ...r, from: numbers.get(r.fromId), to: numbers.get(r.toId) }));
      }
    },
    cols: [
      ["verweis_id", "text", "id"], ["art", "text", "relationType"], ["von_art", "text", "fromType"], ["von_nummer", "text", "from"], ["zu_art", "text", "toType"], ["zu_nummer", "text", "to"],
      ["von_id", "text", "fromId"], ["zu_id", "text", "toId"], ["angelegt_am", "datetime", "createdAt"],
    ],
  }),
  exportTable({
    file: "abos.csv",
    name: "Abos",
    description: "Vorlagen fuer wiederkehrende Rechnungen (aktueller Stand); die daraus entstandenen Rechnungen stehen in rechnungen.csv",
    key: 1,
    refs: [{ columns: ["kunde_id"], file: "kundenstamm.csv" }],
    source: (ctx) =>
      paged((p) =>
        dbInternal.recurringInvoice.findMany({
          where: { orgId: ctx.orgId, startDate: { lte: ctx.window.lte } }, orderBy: { id: "asc" }, ...p,
          select: {
            id: true, title: true, status: true, customerId: true, interval: true, intervalCount: true, anchorDay: true, billingTiming: true, startDate: true, nextRunDate: true, endDate: true, maxRuns: true, issuedCount: true,
            taxScheme: true, currency: true, paymentTermsDays: true, autoFinalize: true, autoSend: true, createdAt: true, updatedAt: true,
          },
        }),
      ),
    cols: [
      ["abo_id", "text", "id"], ["bezeichnung", "text", "title"], ["status", "text", "status"], ["kunde_id", "text", "customerId"], ["intervall", "text", "interval"], ["intervall_anzahl", "int", "intervalCount"],
      ["stichtag", "int", "anchorDay"], ["abrechnung", "text", "billingTiming"], ["beginn", "date", "startDate"], ["naechster_lauf", "date", "nextRunDate"], ["ende", "date", "endDate"], ["laeufe_hoechstens", "int", "maxRuns"],
      ["laeufe_bisher", "int", "issuedCount"], ["steuerschema", "text", "taxScheme"], ["waehrung", "text", "currency"], ["zahlungsziel_tage", "int", "paymentTermsDays"], ["sofort_festschreiben", "bool", "autoFinalize"],
      ["sofort_versenden", "bool", "autoSend"], ["erfasst_am", "datetime", "createdAt"], ["geaendert_am", "datetime", "updatedAt"],
    ],
  }),
  exportTable({
    file: "abo_positionen.csv",
    name: "Abopositionen",
    description: "Positionen der Abos (aktueller Stand; billing USAGE = nach Verbrauch)",
    key: 1,
    refs: [{ columns: ["abo_id"], file: "abos.csv" }],
    source: (ctx) => paged((p) => dbInternal.recurringInvoiceLine.findMany({ where: { recurringInvoice: { orgId: ctx.orgId, startDate: { lte: ctx.window.lte } } }, orderBy: { id: "asc" }, ...p })),
    cols: [
      ["zeile_id", "text", "id"], ["abo_id", "text", "recurringInvoiceId"], ["position", "int", "position"], ["positionsart", "text", "lineType"], ["artikelnummer", "text", "articleNumber"], ["beschreibung", "text", "description"],
      ["menge", "quantity", "quantityMilli"], ["einheit", "text", "unit"], ["einzelpreis_netto", "amount", "unitNetPriceCents"], ["einzelpreis_exakt", "amount5", "unitNetPriceMilliCents"], ["steuersatz", "rate", "taxRate"],
      ["steuerkategorie", "text", "taxCategory"], ["rabatt_promille", "int", "discountPermille"], ["rabatt_betrag", "amount", "discountCents"], ["abrechnung", "text", "billing"],
    ],
  }),
  exportTable({
    file: "abo_verbrauch.csv",
    name: "Aboverbrauch",
    description: "Erfasste Verbrauchsmengen zu Abos mit Datum im Zeitraum, auch zurueckgenommene",
    key: 1,
    refs: [{ columns: ["abo_id"], file: "abos.csv" }, { columns: ["rechnung"], file: "rechnungen.csv" }],
    source: (ctx) =>
      paged((p) => dbInternal.recurringUsage.findMany({ where: { orgId: ctx.orgId, usageDate: ctx.window }, orderBy: { id: "asc" }, ...p, include: { invoice: { select: { number: true } } } })),
    cols: [
      ["verbrauch_id", "text", "id"], ["abo_id", "text", "recurringInvoiceId"], ["abo_zeile_id", "text", "recurringLineId"], ["datum", "date", "usageDate"], ["zeitraum_von", "date", "periodStart"], ["zeitraum_bis", "date", "periodEnd"],
      ["menge", "quantity", "quantityMilli"], ["text", "text", "note"], ["quelle", "text", "source"], ["rechnung", "text", (r) => r.invoice?.number], ["abgerechnet_am", "datetime", "billedAt"],
      ["zurueckgenommen_am", "datetime", "voidedAt"], ["zurueckgenommen_von", "text", "voidedBy"], ["grund", "text", "voidReason"], ["erfasst_von", "text", "createdBy"], ["erfasst_am", "datetime", "createdAt"],
    ],
  }),
];
