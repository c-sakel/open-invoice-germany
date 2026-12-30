/**
 * Erzeugt ein PDF einer Rechnung ("sonstige Rechnung" i.S.d. § 14 UStG).
 * Layout enthält alle Pflichtangaben; für B2B-E-Rechnungen ist zusätzlich der
 * XRechnung-/ZUGFeRD-Export maßgeblich (XML ist führend).
 *
 * Phase 7, Task 3 (§35-§37): Briefpapier (Logo/Farbe/Ränder/Fusszeilen), Druckoptionen
 * (Spalten/Marken/Seitenzahlen/GiroCode) kommen aus einem `PdfTheme` (siehe
 * `src/domain/settings/theme.ts#loadPdfTheme`) statt aus Konstanten.
 *
 * Phase 11b (PDF-Layouts): Kopf/Tabellenstil/Summenlinie/Fusszeile kommen jetzt aus einem
 * `PdfLayout` (`layouts/registry.ts#getLayout`, aufgeloest über `theme.layoutId`) statt aus
 * fest verdrahteter Zeichenlogik — `standard` ist die byte-fuer-byte-aequivalente Extraktion
 * des bisherigen (Phase-7-)Layouts.
 */
import { formatCents, formatQuantity, formatUnitPrice } from "@/lib/money";
import { unitLabel } from "@/lib/units";
import { resolvePayeeName } from "@/lib/payee-name";
import { parseRichText, renderRichTextPdf, renderPlainTextPdf, measureRichTextPdf } from "@/lib/richtext";
import { drawWrappedLine, wrapPlain, wrapRuns } from "./text-wrap";
import { computeSubtotals } from "@/domain/document/lines";
import { isValidLeitwegId } from "@/lib/einvoice/eas";
import type { EInvoiceData, EInvoiceLine } from "@/lib/einvoice/types";
import type { PdfTheme } from "./theme";
import { mm, drawFoldMarks, drawPunchMark, drawPageNumbers, drawWatermark, concatPdfChunks } from "./marks";
import { pdfMargins, marginsFromMm, drawBackground, senderLineFallback } from "./layout";
import { addressCountryLine } from "../countries";
import { paymentMeansPdfText } from "./payment-means-text";
import { buildEpcPayload, EpcError } from "./epc";
import { renderGiroCode, qrPng } from "./giro";
import { categoryNoticesToPrint, noticeContained } from "@/domain/invoice/mandatory";
import { docStrings, docLocale, formatDocDate, formatDocMoney, resolveDocLanguage, type DocLanguage, type DocStrings } from "@/lib/i18n/doc";
import { fxOf, fxPdfRateLine } from "@/lib/einvoice/fx-note";
import { formatTaxPercent } from "@/lib/tax-rate";
import { layoutForTheme } from "./layouts/registry";
import { resolveConfiguredColumns, mergeFooterColumns } from "./layouts/columns";
import { DEFAULT_BLOCKS, type LayoutBlockKey, type LayoutColumnKey } from "@/schemas/layout-design";
import { drawTableHeaderRow, footerZoneHeight } from "./layouts/shared";
import type { LayoutFrame, KopfMetaRow, PdfLayout } from "./layouts/types";
import { buildFooterColumns, mandatoryTaxMetaRows } from "./footer";
import { createPdfDocument } from "./document";
import { buildFacturXXmp } from "./pdfa-xmp";

/** Anhang fuer den ZUGFeRD-Hybrid-Pfad (Task 6) — ersetzt das bisherige `pdf-lib`-Nach-
 *  bearbeiten des fertigen PDF-Bytestroms durch `doc.file(...)` waehrend des Renderns. */
export interface InvoicePdfAttachment {
  name: string;
  bytes: Buffer;
  relationship: "Alternative" | "Source" | "Data" | "Supplement" | "Unspecified";
  type: string;
  description?: string;
}

export interface RenderInvoicePdfOptions {
  attachments?: InvoicePdfAttachment[];
}

function lineType(line: EInvoiceLine): "ITEM" | "HEADING" | "TEXT" | "SUBTOTAL" {
  return line.lineType ?? "ITEM";
}

/**
 * Phase 12b (COMPLIANCE.md § 11): "Gutschrift" ist umsatzsteuerlich die Selbstabrechnung
 * (§ 14 Abs. 2 S. 5 UStG, TypeCode 389) — diese Software erzeugt aber Storno bzw.
 * Korrektur. Der Titel benennt das korrekt; InvoiceTypeCode bleibt 381, der
 * Nummernkreis CREDIT_NOTE bleibt unveraendert. Ohne aufloesbares Original faellt der
 * Titel auf "Stornorechnung" zurueck (der weit haeufigere Fall).
 */
function documentTitle(data: EInvoiceData, t: DocStrings): string {
  if (data.type === "CREDIT_NOTE") return data.creditNoteKind === "KORREKTUR" ? t.titles.CREDIT_NOTE_CORRECTION : t.titles.CREDIT_NOTE;
  return (t.titles as unknown as Record<string, string>)[data.type] ?? t.titles.DOCUMENT;
}
function documentNumberLabel(data: EInvoiceData, t: DocStrings): string {
  if (data.type === "CREDIT_NOTE") return data.creditNoteKind === "KORREKTUR" ? t.numberLabels.CREDIT_NOTE_CORRECTION : t.numberLabels.CANCELLATION;
  return (t.numberLabels as unknown as Record<string, string>)[data.type] ?? t.numberLabels.DOCUMENT;
}
function documentDateLabel(data: EInvoiceData, t: DocStrings): string {
  if (data.type === "ANGEBOT") return t.meta.quoteDate;
  return data.type === "AUFTRAGSBESTAETIGUNG" || data.type === "PROFORMA" ? t.meta.date : t.meta.invoiceDate;
}

// Phase 7 (§37) — GiroCode nur für die Rechnungs-Familie, nie für Gutschrift oder
// Geschäftsdokumente (Angebot/AB/Proforma erzeugen ohnehin kein giroAmountCents).
const GIRO_ELIGIBLE_TYPES = new Set(["INVOICE", "PARTIAL", "DOWNPAYMENT", "FINAL", "CORRECTION"]);

/** Datum in der Belegsprache; fehlt es, "—". */
function docDate(date: Date | null | undefined, lang: DocLanguage): string {
  return date ? formatDocDate(date, lang) : "—";
}

interface ItemColumn {
  key: "pos" | "artNr" | "desc" | "menge" | "einheit" | "einzel" | "ust" | "rabatt" | "netto";
  header: string;
  width: number;
  align?: "left" | "right";
}

/** Beleg eines Kleinunternehmers (§ 19 UStG, § 34a UStDV): ein Betrag, kein Steuersatz, kein "netto"/"brutto". */
function isSmallBusinessDocument(data: EInvoiceData): boolean {
  return data.taxSubtotals.length > 0 && data.taxSubtotals.every((x) => x.taxCategory === "E" && x.taxCents === 0) && noticeContained("KLEINUNTERNEHMER", data.notes ?? "");
}

/** Baut die Spalten der Positions-Tabelle je nach Druckoptionen (§36) — Artikelnummer
 *  nur, wenn sowohl die Option an ist als auch mindestens eine Zeile eine Nummer trägt;
 *  USt-Satz-/Netto-Spalte je nach `showTaxRatePerLine`/`showLineTotals`. Überschüssiger
 *  Platz geht an die Beschreibung. */
function buildItemColumns(
  data: EInvoiceData,
  options: PdfTheme["options"],
  contentWidth: number,
  labels: PdfLayout["labels"],
  t: DocStrings,
  layout: PdfLayout,
  cellSize: number,
): { columns: ItemColumn[]; x: Partial<Record<ItemColumn["key"], number>> } {
  const showArticleNumber = options.showArticleNumber && data.lines.some((l) => lineType(l) === "ITEM" && l.articleNumber);
  const noTax = isSmallBusinessDocument(data);
  const showTax = options.showTaxRatePerLine && !noTax;
  // Rabattspalte nur, wenn mindestens eine Position einen Rabatt traegt.
  const showDiscount = data.lines.some((l) => lineType(l) === "ITEM" && Boolean(l.discountCents));
  const showNetto = options.showLineTotals;

  const GAP = 8;
  // Phase 16g: konfigurierte Spalten (Design) — sonst der bisherige Code unveraendert.
  if (layout.columns) {
    const visible: Record<LayoutColumnKey, boolean> = {
      pos: true,
      article: showArticleNumber,
      description: true,
      qty: true,
      unit: true,
      unitPrice: true,
      taxRate: showTax,
      discount: showDiscount,
      total: showNetto,
    };
    const itemKey: Record<LayoutColumnKey, ItemColumn["key"]> = {
      pos: "pos",
      article: "artNr",
      description: "desc",
      qty: "menge",
      unit: "einheit",
      unitPrice: "einzel",
      taxRate: "ust",
      discount: "rabatt",
      total: "netto",
    };
    const header: Record<LayoutColumnKey, string> = {
      pos: t.columns.pos,
      article: t.columns.articleNumber,
      description: t.columns.description,
      qty: t.columns.quantity,
      unit: t.columns.unit,
      unitPrice: labels?.colEinzel ?? t.columns.unitPrice,
      taxRate: t.columns.vat,
      discount: t.columns.discount,
      total: labels?.colNetto ?? (noTax ? t.columns.amount : t.columns.net),
    };
    const leftAligned = new Set<LayoutColumnKey>(["pos", "article", "description", "unit"]);
    const resolved = resolveConfiguredColumns(layout.columns, visible, contentWidth, GAP);
    const x: Partial<Record<ItemColumn["key"], number>> = {};
    const configured = resolved.map((c): ItemColumn => {
      x[itemKey[c.key]] = c.x;
      return { key: itemKey[c.key], header: header[c.key], width: c.width, align: leftAligned.has(c.key) ? "left" : "right" };
    });
    return { columns: configured, x };
  }

  const columns: ItemColumn[] = [{ key: "pos", header: t.columns.pos, width: 28 }];
  if (showArticleNumber) columns.push({ key: "artNr", header: t.columns.articleNumber, width: 55 });
  columns.push({ key: "desc", header: t.columns.description, width: 0 }); // Breite unten aufgefüllt
  columns.push({ key: "menge", header: t.columns.quantity, width: 50, align: "right" });
  // Fix-Welle (Abschluss-Review, Block 3 — `schlicht` vs. Referenzbeleg): Spaltenkoepfe
  // "Einzel"/"Netto" sind jetzt ueber `layout.labels` ueberschreibbar (`schlicht` nutzt
  // "Einzelpreis"/"Gesamtpreis", siehe schlicht.ts).
  columns.push({ key: "einzel", header: labels?.colEinzel ?? t.columns.unitPrice, width: 70, align: "right" });
  // Ein Satz mit Nachkommastellen ("12,25 %") braucht bei groesserer Schrift mehr Platz; ganze Saetze unveraendert.
  const ustWidth = data.lines.some((l) => !Number.isInteger(l.taxRate)) ? Math.max(35, 4 * cellSize) : 35;
  if (showTax) columns.push({ key: "ust", header: t.columns.vat, width: ustWidth, align: "right" });
  if (showNetto) columns.push({ key: "netto", header: labels?.colNetto ?? (noTax ? t.columns.amount : t.columns.net), width: 70, align: "right" });

  const fixedSum = columns.reduce((sum, c) => sum + (c.key === "desc" ? 0 : c.width), 0);
  const totalGaps = (columns.length - 1) * GAP;
  const descCol = columns.find((c) => c.key === "desc")!;
  descCol.width = Math.max(contentWidth - fixedSum - totalGaps, 60);

  const x: Partial<Record<ItemColumn["key"], number>> = {};
  let cursor = 0;
  for (const c of columns) {
    x[c.key] = cursor;
    cursor += c.width + GAP;
  }
  return { columns, x };
}

export async function renderInvoicePdf(data: EInvoiceData, theme: PdfTheme, options?: RenderInvoicePdfOptions): Promise<Buffer> {
  // Phase 16g: Design-Konfiguration (Schrift, Raender, Farben) nur, wenn gesetzt.
  const layout = layoutForTheme(theme);
  const margins = layout.marginsMm ? marginsFromMm(layout.marginsMm) : pdfMargins(theme);
  const doc = createPdfDocument({
    size: "A4",
    margins,
    compress: theme.compress ?? true,
    pdfa: true,
    fontFamily: layout.font,
  });
  const chunks: Buffer[] = [];
  const finished = new Promise<Buffer>((resolve, reject) => {
    doc.on("data", (c: Buffer) => chunks.push(c));
    doc.on("end", () => resolve(concatPdfChunks(chunks)));
    doc.on("error", reject);
  });
  // Hintergrundbild zuerst — `pageAdded` feuert nicht für die erste (automatisch von
  // pdfkit angelegte) Seite, daher hier zusätzlich einmal manuell. Der `pageAdded`-
  // Handler selbst wird weiter unten registriert (siehe `chromeStartY`), sobald `frame`/
  // `layout` feststehen.
  drawBackground(doc, theme);

  const cur = data.currency;
  const lang = resolveDocLanguage(data.language);
  const t = docStrings(lang);
  const locale = docLocale(lang);
  const fx = fxOf(data);
  const money = (cents: number): string => formatCents(cents, cur, locale);
  const left = margins.left;
  const right = doc.page.width - margins.right;

  // S2 (Fix-Welle, Final-Review): der Summenblock (SUBTOTAL-Zeilen + sumRow) wird jetzt
  // aus `right` abgeleitet statt aus `left + 300`/`left + 425` — bei den schema-erlaubten
  // Randextremen (marginLeft 5mm, marginRight 40mm) wanderten die Betraege vorher bis zu
  // 27pt aus dem Inhaltsbereich heraus. Layout bleibt identisch zum Standard-18mm-Rand,
  // nur der Ankerpunkt ist jetzt der rechte statt der linke Rand.
  const sumValueWidth = 70;
  const sumLabelWidth = 120;
  const sumColGap = 5;
  const sumValueX = right - sumValueWidth;
  const sumLabelX = sumValueX - sumColGap - sumLabelWidth;

  // Phase 11b — Layout-Hooks (Kopf/Tabellenstil/Summenlinie/Fusszeile) statt fest
  // verdrahteter Zeichenlogik; `standard` reproduziert das bisherige Layout exakt.
  const ink = layout.colors?.text ?? "#333";
  const mutedColor = layout.colors?.muted ?? "#666";
  // Layout-Beschriftungen (schlicht) gelten nur fuer Deutsch; andere Sprachen nutzen die Tabelle der Belegsprache.
  const labels = lang === "de" ? layout.labels : layout.id === "schlicht" ? t.layoutLabels.schlicht : undefined;
  const base = (layout.fontSizePt ?? theme.brand.fontSizePt) + layout.fontDelta; // Phase 11b: fontSizePt wird erstmals konsumiert
  const frame: LayoutFrame = { doc, theme, margins, left, right, width: right - left, primary: layout.colors?.primary ?? theme.brand.primaryColor, base };
  // Phase 11b, Task 5 — Zeilenhoehe der Positionstabelle war bisher fest 16pt (passend
  // zur Standard-Schriftgroesse 10pt); `kompakt` (fontDelta -1, base 9) braucht engere
  // Zeilen. `rowH` skaliert proportional zu `base` (16 bei base 10, 14 bei base 9) und
  // ist byte-kompatibel zum bisherigen Wert fuer alle Layouts ohne `fontDelta`.
  const rowH = Math.round((base - 1) * 1.8);
  const discountRowH = Math.round(rowH * 0.8); // vorher fest 13 (= Math.round(16 * 0.8))
  // Fix-Runde 1 (Task-5-Review, Minor): HEADING- und SUBTOTAL-Zeilen hatten weiterhin
  // fest 26/16pt reservierten Platz statt proportional zu `rowH` zu skalieren — bei
  // `kompakt` blieb dadurch mehr Luft als bei den Positionszeilen. Bei `base = 10`
  // (rowH = 16) unveraendert: `headingRowH` = round(16 * 1.6) = 26, SUBTOTAL bleibt `rowH`
  // = 16.
  const headingRowH = Math.round(rowH * 1.6); // vorher fest 26

  // Fix-Welle (Abschluss-Review, Block 3 "Minor" — `modern`-Chrome inkonsistent):
  // `drawPageChrome` (der farbige Balken von `modern` auf Folgeseiten) wurde bisher NUR
  // von `ensureSpace`/`ensurePlainSpace` direkt nach einem MANUELLEN `doc.addPage()`
  // aufgerufen. Seiten, die pdfkit SELBST automatisch anlegt (z. B. wenn ein `doc.text()`
  // im Schlussblock ohne vorherigen `ensurePlainSpace`-Schutz nahe dem Seitenende
  // umbricht), loesten zwar denselben `pageAdded`-Event aus (der bisher nur den
  // Hintergrund neu zeichnete), aber NIE das Kopf-Chrome — Seite 2 blieb dann ohne
  // Farbbalken. Jetzt zeichnet der `pageAdded`-Handler selbst Hintergrund UND Chrome fuer
  // JEDEN `doc.addPage()` (manuell wie automatisch) und merkt sich die vom Hook
  // gelieferte Start-y in `chromeStartY`; `ensureSpace`/`ensurePlainSpace` lesen diese
  // Variable nur noch, statt den Hook selbst (und damit potenziell doppelt) aufzurufen.
  let chromeStartY: number | undefined;
  doc.on("pageAdded", () => {
    drawBackground(doc, theme);
    const chromeResult = layout.drawPageChrome?.(frame);
    chromeStartY = typeof chromeResult === "number" ? chromeResult : undefined;
  });

  const meta: KopfMetaRow[] = [{ label: documentDateLabel(data, t), value: docDate(data.issueDate, lang) }];
  if (data.deliveryDate) meta.push({ label: t.meta.deliveryDate, value: docDate(data.deliveryDate, lang) });
  // BG-14: Leistungszeitraum im Kopf (Abo-Rechnungen tragen nur den Zeitraum, kein Leistungsdatum).
  if (data.deliveryStart && data.deliveryEnd) {
    meta.push({ label: t.meta.servicePeriod, value: `${docDate(data.deliveryStart, lang)}\u00A0–\u00A0${docDate(data.deliveryEnd, lang)}` }); // geschuetzte Leerzeichen: Zeitraum bricht nie mittendrin um
  }
  if (data.dueDate) meta.push({ label: t.meta.dueDate, value: docDate(data.dueDate, lang) });
  if (data.validUntil) meta.push({ label: t.publicOffer.validUntil, value: docDate(data.validUntil, lang) });
  // Fix-Welle (Abschluss-Review Phase 11b, Block 3 — Referenzbeleg RE-2026-0001): nach den
  // Nummer-/Datumszeilen, fuer ALLE Layouts (die `meta`-Zeilen werden von jedem
  // `layout.drawKopf` gemeinsam genutzt) — "Ihre Kundennummer" nur, wenn der Kaeufer eine
  // hat (Customer.customerNumber, Phase 7 §34); "Ihr Ansprechpartner" nur, wenn der
  // Verkaeufer-Snapshot einen Kontaktnamen traegt (`data.seller.contactName`, aktuell ohne
  // eigene Datenquelle in den Buildern — siehe mapper.ts/pdf-data.ts).
  if (data.buyer.customerNumber) meta.push({ label: t.meta.customerNumber, value: data.buyer.customerNumber });
  // Zuordnungsangaben des Kunden wie im XML (BT-13, BT-10); dieselbe Nummer in beiden Feldern steht nur einmal.
  if (data.orderNumber) meta.push({ label: t.meta.orderNumber, value: data.orderNumber });
  if (data.buyerReference && data.buyerReference !== data.orderNumber) {
    meta.push({ label: isValidLeitwegId(data.buyerReference) ? t.meta.leitwegId : t.meta.customerReference, value: data.buyerReference });
  }
  if (data.customerReference) meta.push({ label: t.meta.customerReference, value: data.customerReference });
  if (data.seller.contactName) meta.push({ label: t.meta.contactPerson, value: data.seller.contactName });
  if (data.buyer.vatId) meta.push({ label: t.meta.buyerVatId, value: data.buyer.vatId });
  // § 14 Abs. 4 Nr. 2 UStG: ohne AUTO-Fusszeile stehen Steuernummer/USt-IdNr des Leistenden im Kopf.
  meta.push(...mandatoryTaxMetaRows(data.seller, layout.footerMode ? { ...theme.brand, footerMode: layout.footerMode } : theme.brand, theme.options.showFooter, lang));
  // Phase 5 — Bezug zur Quelle (Angebot/Auftrag/Lieferschein) bei Teil-/Abschlags-/
  // Schlussrechnung, NUR fürs PDF-Layout (kein XML-Feld).
  if (data.sourceNumber) meta.push({ label: t.meta.reference, value: t.meta.referenceValue(data.sourceLabel ?? t.meta.genericDocument, data.sourceNumber) });

  // Kopf: Logo, Absenderzeile, Empfänger, Titel, Meta, Kopftext (Platzhalter bereits
  // aufgeloest, siehe buildEInvoiceData/buildDocEInvoiceData) — y danach dynamisch
  // (Rueckgabewert des Hooks), kein hartes Ueberschreiben, da pdfkit bei langem Text
  // automatisch umbricht/seitenwechselt.
  // Phase 14a (Task 5, BG-13/BG-15): eigener Block "Lieferanschrift" unter der
  // Empfaengeranschrift, NUR wenn der Beleg eine abweichende Lieferadresse traegt
  // (data.deliverTo) — generischer extraRecipientBlock-Mechanismus, den alle Layouts
  // bereits fuer den Lieferschein-Lieferadressblock zeichnen (siehe delivery-note-pdf.ts).
  const deliverTo = data.deliverTo;
  const deliverToCountry = deliverTo ? addressCountryLine(deliverTo.countryCode, lang) : null;
  const extraRecipientBlock = deliverTo
    ? {
        heading: t.meta.deliveryAddress,
        lines: [
          ...(deliverTo.name ? [deliverTo.name] : []),
          deliverTo.addressLine1,
          ...(deliverTo.addressLine2 ? [deliverTo.addressLine2] : []),
          `${deliverTo.postalCode} ${deliverTo.city}`,
          ...(deliverToCountry ? [deliverToCountry] : []),
        ],
      }
    : undefined;

  let y = layout.drawKopf(frame, {
    title: documentTitle(data, t),
    numberLabel: documentNumberLabel(data, t),
    number: data.number,
    meta,
    recipient: { ...data.buyer, countryLine: addressCountryLine(data.buyer.countryCode, lang) },
    extraRecipientBlock,
    senderFallback: senderLineFallback(data.seller, lang),
    intro: data.headerText,
    subject: data.subject,
  });

  // Positions-Tabelle — Spalten nach Druckoptionen (§36).
  const { columns, x: colX } = buildItemColumns(data, theme.options, right - left - 4, labels, t, layout, base - 1);
  const tableX = left + 4;

  // Manuelle Paginierung: pdfkit bricht bei einem `doc.text(...)` nahe dem unteren Rand
  // selbst eine neue Seite an (auch bei EXPLIZITEN x/y), OHNE unsere eigene, absolut
  // geführte `y`-Variable zu kennen — jede folgende Zeile würde dann mit einem bereits
  // "zu großen" y erneut (und erneut) eine Seite anbrechen (kaskadierende Leerseiten bei
  // langen Belegen). Daher VOR jeder Zeile selbst prüfen und bei Bedarf explizit
  // umbrechen (inkl. wiederholter Tabellenkopf), statt pdfkit entscheiden zu lassen.
  //
  // Fix-Runde 2 (Koordinator, Critical): seit Fix-Runde 1 (Punkt 6) zeichnet
  // `layout.drawFooter` die Fusszeile auf JEDER Seite (footY = Seitenunterkante -
  // `layout.footerHeight`) — `pageBottom` reservierte diesen Bereich bisher NICHT, sodass
  // Positions-/Summenzeilen in das Fusszeilen-Band hineinragen konnten (verifiziert: 60
  // Positionen ueberlappten auf Seite 1). Bei aktiver Fusszeile reserviert `pageBottom`
  // jetzt zusaetzlich `layout.footerHeight` plus 6pt Sicherheitsabstand; `footY` selbst
  // bleibt unveraendert (Fusszeile/GiroCode-Position aendern sich nicht).
  // fix/pdf-umbrueche (B1/B2): die Fusszone wird aus der TATSAECHLICHEN Fusszeile gemessen
  // (umbrochene/mehrzeilige Spalten, siehe `layouts/shared.ts#footerZoneHeight`) statt aus
  // der statischen `layout.footerHeight` — sonst ragt Inhalt in eine hoehere Fusszeile.
  const builtFooterColumns = buildFooterColumns(
    { seller: data.seller, iban: data.iban, bic: data.bic, bankName: data.bankName, accountHolder: data.accountHolder, ...theme.footerFacts },
    layout.footerMode ? { ...theme.brand, footerMode: layout.footerMode } : theme.brand,
    lang,
  );
  const footerColumns = layout.footerColumnCount ? mergeFooterColumns(builtFooterColumns, layout.footerColumnCount) : builtFooterColumns;
  const footerZone = footerZoneHeight(frame, layout, footerColumns);
  const pageBottom = theme.options.showFooter ? doc.page.height - margins.bottom - footerZone - 6 : doc.page.height - margins.bottom;

  const drawTableHeader = (atY: number): number =>
    drawTableHeaderRow(
      frame,
      layout,
      columns.map((col) => ({ header: col.header, x: tableX + colX[col.key]!, width: col.width, align: col.align, isDescription: col.key === "desc" })),
      atY,
      theme.options.showDescription,
    );

  const ensureSpace = (atY: number, needed: number): number => {
    if (atY + needed <= pageBottom) return atY;
    doc.addPage();
    // Phase 11b, Task 4 — Kopf-"Chrome" auf Folgeseiten (z. B. der Balken von `modern`);
    // liefert der Hook eine Zahl, ersetzt sie die bisherige feste Start-y (margins.top).
    // Fix-Welle: `chromeStartY` wird vom `pageAdded`-Handler gesetzt (siehe oben) — hier
    // NICHT mehr selbst `drawPageChrome` aufrufen (sonst Doppel-Zeichnung).
    return drawTableHeader(typeof chromeStartY === "number" ? chromeStartY : margins.top);
  };

  const cellInk = layout.colors?.text ?? "#000"; // Bestandslayouts: schwarz
  const drawLines = (): void => {
    y = drawTableHeader(y);

    // Phase 4b (§8): Zwischensummen (SUBTOTAL) rechnen sich ausschließlich aus den
    // ITEM-Nettobeträgen seit der letzten HEADING/SUBTOTAL-Zeile (computeSubtotals).
    const subtotals = computeSubtotals(data.lines.map((l) => ({ lineType: lineType(l), lineNetCents: l.lineNetCents })));

    const colWidth: Partial<Record<ItemColumn["key"], number>> = {};
    for (const c of columns) colWidth[c.key] = c.width;
    const descX = tableX + colX.desc!;
    const descWidth = columns.find((c) => c.key === "desc")!.width;
    const showDescription = theme.options.showDescription;

    doc.fillColor(cellInk).fontSize(base - 1);
    let itemPos = 0;
    data.lines.forEach((line, i) => {
      const type = lineType(line);

      if (type === "HEADING") {
        y = ensureSpace(y, headingRowH);
        doc.font("Helvetica-Bold").fontSize(base).fillColor(cellInk);
        doc.text(line.description, left, y, { width: right - left });
        doc.font("Helvetica").fontSize(base - 1);
        y = doc.y + 6;
        return;
      }

      if (type === "TEXT") {
        const blocks = parseRichText(line.descriptionLong ?? line.description);
        doc.fillColor(cellInk);
        // renderRichTextPdf schreibt ab doc.y (pdfkit-Cursor) — mit der eigenen
        // Layout-Variablen y synchronisieren, bevor gerendert wird.
        doc.y = y;
        renderRichTextPdf(doc, blocks, { x: left, width: right - left, fontSize: base - 1, ensureSpace, color: cellInk });
        y = doc.y + 4;
        return;
      }

      if (type === "SUBTOTAL") {
        y = ensureSpace(y, rowH);
        doc.font("Helvetica-Bold").fontSize(base - 1).fillColor(cellInk);
        doc.text(line.description, sumLabelX, y, { width: sumLabelWidth, align: "right" });
        if (theme.options.showLineTotals) {
          doc.text(money(subtotals[i] ?? 0), sumValueX, y, { width: sumValueWidth, align: "right" });
        }
        doc.font("Helvetica").fontSize(base - 1);
        y += rowH;
        return;
      }

      // ITEM
      itemPos += 1;
      // Hotfix (A1, Tiefenanalyse UI/Ausgabe/Bedienung): die Zeilenhoehe war bisher fest
      // `rowH` (eine Zeile) — bricht die Beschreibung auf zwei oder mehr Zeilen um (langer
      // Text in einer schmalen Spalte, z. B. bei aktivierten Zusatzspalten), ueberdruckte die
      // naechste Position den umgebrochenen Text. `doc.heightOfString` misst VOR dem
      // Zeichnen mit denselben Optionen (Breite, Schrift, Schriftgroesse) wie beim
      // tatsaechlichen `doc.text(...)` unten — nur so kennt die Seitenumbruchpruefung
      // (`ensureSpace`) die echte Hoehe. Ueber die Zeilenanzahl (gemessene Hoehe / Zeilenhoehe,
      // gerundet) statt ueber die rohe Hoehe gerechnet, damit eine einzeilige Beschreibung
      // (der ueberwaeltigend haeufige Fall) exakt `rowH` ergibt wie bisher (byte-identisch,
      // keine Rundungsdrift durch Gleitkomma-Abweichungen zwischen `heightOfString` und
      // `currentLineHeight` — das haette sich bei vielen Positionen zu einer zusaetzlichen
      // Seite aufsummiert und bestehende, empirisch kalibrierte Paginierungstests gebrochen).
      const descFont = layout.table.boldTitle ? "Helvetica-Bold" : "Helvetica";
      doc.font(descFont).fontSize(base - 1);
      const lineHeight = doc.currentLineHeight(true);
      // fix/pdf-umbrueche (B4): Titel selbst umbrechen (nur an Leerzeichen) statt pdfkit —
      // Zeilenzahl = Hoehe, und ein Bindestrich ("E-Mail-Sicherheit") bleibt im Text erhalten.
      const titleLines = showDescription ? wrapRuns(doc, [{ text: line.description, font: descFont }], descWidth, base - 1) : [];
      doc.font("Helvetica").fontSize(base - 1);
      const extraLines = Math.max(0, titleLines.length - 1);
      const h = rowH + extraLines * lineHeight;
      // fix/pdf-umbrueche (B1): Kopfzeile (Titel + Betraege) nie allein am Seitenende —
      // Rabattzeile und die ersten zwei Zeilen des Langtexts muessen mit auf die Seite passen.
      // Phase 18f: Leistungszeitraum (BG-26) als eigener Absatz unter dem Langtext.
      const periodText =
        line.servicePeriodStart &&
        line.servicePeriodEnd &&
        !(
          data.deliveryStart &&
          data.deliveryEnd &&
          formatDocDate(line.servicePeriodStart, lang) === formatDocDate(data.deliveryStart, lang) &&
          formatDocDate(line.servicePeriodEnd, lang) === formatDocDate(data.deliveryEnd, lang)
        )
          ? t.lines.servicePeriod(formatDocDate(line.servicePeriodStart, lang), formatDocDate(line.servicePeriodEnd, lang))
          : "";
      // Ohne Beschreibungsspalte entfaellt der Langtext, der Leistungszeitraum bleibt (Pflichtangabe BG-26).
      const longSource = (showDescription ? [line.descriptionLong ?? "", periodText] : [periodText]).filter(Boolean).join("\n\n");
      const longBlocks = longSource ? parseRichText(longSource) : [];
      const longOpts = { x: descX, width: right - descX, fontSize: base - 2 };
      const lead = longBlocks.length > 0 ? measureRichTextPdf(doc, longBlocks, longOpts).leadHeight : 0;
      doc.font("Helvetica").fontSize(base - 1);
      // Phase 16g: mit sichtbarer Rabattspalte entfaellt die eigene Rabattzeile.
      const discountRow = Boolean(line.discountCents) && colX.rabatt == null;
      y = ensureSpace(y, h + (discountRow ? discountRowH : 0) + lead);
      if (layout.table.zebra && itemPos % 2 === 0) {
        doc.rect(left, y - 2, right - left, h).fill(layout.table.zebra);
        doc.fillColor(layout.table.textColor);
      }
      // Fix-Welle (Abschluss-Review, Block 3): `schlicht` nummeriert die Referenz-Positionen
      // "1." statt "1" — `labels.colPosSuffix` haengt ein optionales Suffix an.
      if (colX.pos != null) doc.text(`${itemPos}${labels?.colPosSuffix ?? ""}`, tableX + colX.pos, y, { width: colWidth.pos });
      if (colX.artNr != null) doc.text(line.articleNumber ?? "", tableX + colX.artNr, y, { width: colWidth.artNr });
      if (showDescription) {
        if (layout.table.boldTitle) doc.font("Helvetica-Bold");
        titleLines.forEach((tl, ti) => drawWrappedLine(doc, tl, descX, y + ti * lineHeight, base - 1));
        if (layout.table.boldTitle) doc.font("Helvetica");
      }
      doc.text(`${formatQuantity(line.quantityMilli, locale)}${colX.einheit == null ? ` ${unitLabel(line.unit, lang)}` : ""}`, tableX + colX.menge!, y, { width: colWidth.menge, align: "right" });
      if (colX.einheit != null) doc.text(unitLabel(line.unit, lang), tableX + colX.einheit, y, { width: colWidth.einheit });
      if (colX.einzel != null) doc.text(line.unitNetPriceMilliCents != null ? formatUnitPrice(line, cur, locale) : money(line.unitNetPriceCents), tableX + colX.einzel, y, { width: colWidth.einzel, align: "right" });
      if (colX.ust != null) {
        // Schmale Design-Spalte: der Satz ragt nach links, statt in die naechste Zeile umzubrechen.
        const cell = formatTaxPercent(line.taxRate, lang);
        const over = Number.isInteger(line.taxRate) ? 0 : Math.max(0, doc.widthOfString(cell) + 1 - colWidth.ust!);
        doc.text(cell, tableX + colX.ust - over, y, { width: colWidth.ust! + over, align: "right" });
      }
      if (colX.rabatt != null && line.discountCents) {
        const cell = line.discountPermille ? `${formatQuantity(line.discountPermille * 100, locale)} %` : `–${money(Math.abs(line.discountCents))}`;
        doc.text(cell, tableX + colX.rabatt, y, { width: colWidth.rabatt, align: "right" });
      }
      if (colX.netto != null) doc.text(money(line.lineNetCents), tableX + colX.netto, y, { width: colWidth.netto, align: "right" });
      y += h;
      if (layout.table.rowRule) {
        doc.save();
        doc.lineWidth(0.3).strokeColor(layout.table.rowRule);
        doc.moveTo(left, y - 3).lineTo(right, y - 3).stroke();
        doc.restore();
      }
      // Rabattzeile unter der Position (BG-27), z. B. "abzgl. 10 % Rabatt –12,00 €".
      // Fix-Runde 1 (Koordinator, Punkt 7): "–" ist der Halbgeviertstrich (U+2013,
      // WinAnsi-Encoding) — das Minuszeichen "−" (U+2212), das hier zuvor stand, fehlt im
      // Glyphensatz der pdfkit-Standardschrift Helvetica und wird durch `"` ersetzt gerendert.
      if (discountRow) {
        y = ensureSpace(y, discountRowH);
        const pct = line.discountPermille ? ` ${(line.discountPermille / 10).toFixed(2).replace(/\.00$/, "")} %` : "";
        doc.fontSize(base - 2).fillColor("#555");
        if (showDescription) doc.text(t.totals.lineDiscount(pct), descX, y, { width: descWidth });
        if (colX.netto != null) doc.text(`–${money(Math.abs(line.discountCents ?? 0))}`, tableX + colX.netto, y, { width: colWidth.netto, align: "right" });
        doc.fillColor(cellInk).fontSize(base - 1);
        y += discountRowH;
      }
      // Langtext (BT-154) als Rich-Text unter der Bezeichnung, kleinere Schrift.
      if (longBlocks.length > 0) {
        doc.fillColor(ink);
        doc.y = y;
        renderRichTextPdf(doc, longBlocks, { ...longOpts, ensureSpace, color: ink });
        doc.fillColor(cellInk).fontSize(base - 1);
        y = doc.y + 2;
      }
    });
  };

  // Summen: Zwischensumme netto / Rabatt / Aufschlag (je vor der Steuer),
  // dann Steuersätze und Gesamtbetrag. Wie `ensureSpace`, aber ohne Tabellenkopf
  // (kein Item-Tabellenkontext mehr) — verhindert dieselbe Kaskade bei einem knapp
  // vor Seitenende endenden Positionsblock.
  const ensurePlainSpace = (atY: number, needed: number): number => {
    if (atY + needed <= pageBottom) return atY;
    doc.addPage();
    // Fix-Welle: siehe `ensureSpace` oben — `chromeStartY` statt eines eigenen
    // `drawPageChrome`-Aufrufs.
    return typeof chromeStartY === "number" ? chromeStartY : margins.top;
  };
  const drawTotals = (): void => {
    y = ensurePlainSpace(y, 40 + (fx ? 30 : 0));
    y += 10;
    layout.drawTotalsRule(frame, sumLabelX, y);
    y += 6;
    const sumRow = (label: string, value: string, bold = false, wideLabel = false) => {
      y = ensurePlainSpace(y, 16);
      // Fix-Welle (Abschluss-Review, Block 3 "Minor"): war fest `fontSize(10)` — bei
      // `kompakt` (base 9) oder einem hoeheren `fontSizePt` folgte der Summenblock der
      // Tabellenschrift bisher nicht. `base` = `theme.brand.fontSizePt + layout.fontDelta`
      // (siehe oben) — bei den Defaults (fontSizePt 10, `standard`/`kompakt`s eigener
      // fontDelta bereits in `base` eingerechnet) identisch zum bisherigen Wert 10.
      doc.font(bold ? "Helvetica-Bold" : "Helvetica").fontSize(base);
      // wideLabel: "Umsatzsteuer 0 % (Grund)" und "zzgl. Umsatzsteuer 12,25 %" sind laenger als die Standardspalte; links vom
      // Summenblock ist Platz (oberhalb steht nur die Positionstabelle).
      const labelX = wideLabel ? sumLabelX - 70 : sumLabelX;
      doc.text(label, labelX, y, { width: wideLabel ? sumLabelWidth + 70 : sumLabelWidth, align: "right" });
      doc.text(value, sumValueX, y, { width: sumValueWidth, align: "right" });
      y += 16;
    };
    const noTax = isSmallBusinessDocument(data);
    const lineTotal = data.lineTotalCents ?? data.netTotalCents;
    const allowanceTotal = data.allowanceTotalCents ?? 0;
    const chargeTotal = data.chargeTotalCents ?? 0;
    // Gutschriften spiegeln die Betraege (negativ, Bestandskonvention). Der Block wird
    // vorzeichenrichtig ausgegeben (Zwischensumme -100,00 / Rabatt +10,00 / Netto -90,00),
    // nur die Sichtbarkeit prueft den Betrag.
    if (allowanceTotal !== 0 || chargeTotal !== 0) {
      sumRow(noTax ? t.totals.subtotal : t.totals.subtotalNet, money(lineTotal));
      if (allowanceTotal !== 0) sumRow(t.totals.lessDiscount, money(-allowanceTotal));
      if (chargeTotal !== 0) {
        const chargeReason = data.documentCharges?.[0]?.reason;
        sumRow(chargeReason ? t.totals.surchargeWithReason(chargeReason) : t.totals.surcharge, money(chargeTotal));
      }
    }
    // Phase 5 — Schlussrechnung: der Summenblock weist die GESAMTLEISTUNG aus (alle
    // Positionen der Quelle), nicht nur den Restbetrag — daher eigene Beschriftung, die
    // (Fix-Welle, Abschluss-Review Block 3) unveraendert bleibt, auch bei einem Layout mit
    // eigenen `labels` (z. B. `schlicht`) — nur der Nicht-FINAL-Wortlaut ist ueberschreibbar.
    const isFinal = data.type === "FINAL";
    if (!noTax) sumRow(isFinal ? t.totals.finalNet : (labels?.net ?? t.totals.net), money(data.netTotalCents));
    for (const tx of data.taxSubtotals) {
      if (tx.taxCents !== 0) sumRow(labels?.taxRow?.(tx.taxRate) ?? t.totals.taxRow(tx.taxRate), money(tx.taxCents), false, true);
      // A2: 0-%-Gruppe mit Befreiungs-/Nichtsteuerbarkeitsgrund -> Zeile mit benannter Kategorie
      // statt keiner Steuerzeile. E (Kleinunternehmer § 19 / § 25a) bleibt ohne USt-Zeile ("kein Ausweis").
      else if (tx.taxCategory !== "E" && tx.taxCategory !== "S" && t.totals.zeroRateLabel[tx.taxCategory as keyof typeof t.totals.zeroRateLabel]) {
        sumRow(t.totals.zeroRateRow(t.totals.zeroRateLabel[tx.taxCategory as keyof typeof t.totals.zeroRateLabel]), money(0), false, true);
      }
    }
    // Rundungsbetrag BT-114 (nur Brutto-Eingabe): Zeile zwischen Gesamtbetrag und Zahlbetrag; dann ist der
    // Zahlbetrag die hervorgehobene Summe (bei der Schlussrechnung folgt er als Restbetrag nach den Abzuegen).
    const rounding = data.roundingCents ?? 0;
    sumRow(isFinal ? (noTax ? t.totals.finalTotal : t.totals.finalGross) : noTax ? t.totals.gross : (labels?.gross ?? t.totals.gross), money(data.grossTotalCents), rounding === 0 || isFinal);
    if (rounding !== 0 && !isFinal) {
      sumRow(t.totals.rounding, money(rounding));
      sumRow(t.totals.payable, money(data.grossTotalCents + rounding), true);
    }

    // Phase 5 (§14 Abs. 5 S. 2 UStG) — je abgesetzter Abschlagsrechnung eine Abzugszeile,
    // dann fett der Restbetrag (= data.payableCents, aus dem Abzugs-Snapshot berechnet).
    if (isFinal && data.deductions?.length) {
      doc.font("Helvetica").fontSize(base - 1).fillColor(ink);
      for (const d of data.deductions) {
        // Fix-Runde 1, Punkt 7 — "–" (En-Dash, U+2013) statt "−" (Minuszeichen, U+2212):
        // Letzteres fehlt im Glyphensatz von Helvetica (pdfkit-Standardschrift).
        const credited = d.creditNumbers?.length ? `, ${t.notes.deductionAfterCredit(d.creditNumbers.join(", "))}` : "";
        const deductionText = t.totals.deduction(d.number, docDate(d.issueDate, lang), money(d.grossCents), noTax && d.taxCents === 0 ? null : money(d.taxCents)) + credited;
        y = ensurePlainSpace(y, 16);
        y =
          renderPlainTextPdf(doc, deductionText, y, {
            x: sumLabelX,
            width: right - sumLabelX,
            fontSize: base - 1,
            align: "right",
            ensureSpace: ensurePlainSpace,
            color: ink,
          }) + 4;
      }
      doc.fillColor("#000").fontSize(base);
      if (rounding !== 0) sumRow(t.totals.rounding, money(rounding));
      sumRow(t.totals.remaining, money(data.payableCents), true);
    }
    // Phase 16b: Fremdwaehrungsbeleg — Kurs und USt in EUR direkt unter dem Summenblock
    // (§ 14 Abs. 4 Satz 2 UStG i. V. m. § 16 Abs. 6 UStG); beim Entwurf live ermittelt.
    if (fx) {
      const fxText = (text: string): void => {
        y = ensurePlainSpace(y, 14);
        doc.font("Helvetica").fontSize(base - 1).fillColor(ink);
        y = renderPlainTextPdf(doc, text, y, { x: left, width: right - left, fontSize: base - 1, align: "right", ensureSpace: ensurePlainSpace, color: ink }) + 2;
      };
      y += 2;
      fxText(fxPdfRateLine(lang, cur, fx));
      fxText(t.fx.taxEurLine(formatDocMoney(fx.taxTotalEurCents, "EUR", lang)));
      if (isFinal && fx.deductedTaxEurCents) fxText(t.fx.deductedTaxEurLine(formatDocMoney(fx.deductedTaxEurCents, "EUR", lang)));
    }
    doc.font("Helvetica");
  };

  // GiroCode (§37) — Eligibilitaet EINMAL geprueft, fuer beide Platzierungen (siehe unten
  // und der `bottom-right`-Block kurz vor der Fusszeilen-Schleife) wiederverwendet.
  const giroCaptionHeight = (text: string, giroSize: number): number => {
    doc.font("Helvetica").fontSize(base - 3);
    return wrapPlain(doc, text, giroSize, "Helvetica", base - 3).length * doc.currentLineHeight(true);
  };
  const giroEligible = Boolean(
    theme.options.showGiroCode &&
      data.iban &&
      data.currency === "EUR" && // B2 (Final-Review): EPC-QR-Codes tragen "EUR<Betrag>" fest kodiert (epc.ts) —
      // ohne diese Pruefung wuerde eine Fremdwaehrungsrechnung einen GiroCode mit falscher
      // Waehrungsangabe drucken (Kunde zahlt EUR-Betrag statt z. B. USD-Betrag).
      GIRO_ELIGIBLE_TYPES.has(data.type) &&
      (data.giroAmountCents ?? 0) > 0 &&
      // Phase 18e: bei Karte/Lastschrift kein Ueberweisungs-QR (Bestand mit Code 1/58 unveraendert).
      !data.paymentMeans?.card &&
      !data.paymentMeans?.directDebit,
  );
  // Online-Bezahllink: QR (20 mm) nur, wenn kein GiroCode gedruckt wird; vorab erzeugt, damit der Zahlungsblock synchron bleibt.
  const payLinkQr = data.payLinkUrl && !giroEligible ? await qrPng(data.payLinkUrl) : null;
  // Fix (Kontoinhaber): Zahlungsempfaenger-Name im GiroCode — Kontoinhaber, wenn gesetzt,
  // sonst der Firmenname (dieselbe Fallback-Regel wie mapper.ts#payeeAccountName fuer
  // BT-85, EINMAL berechnet fuer beide Platzierungen unten).
  const giroPayeeName = resolvePayeeName(data.accountHolder, data.seller.name);
  // Fix-Welle (Abschluss-Review, Block 3 — `schlicht` vs. Referenzbeleg "RE-2026-0001"):
  // `giroPlacement === "below-totals"` zeichnet den GiroCode links DIREKT unter dem
  // Summenblock statt (wie bisher, siehe der `bottom-right`-Block unten) rechts oberhalb
  // der Fusszeile auf der letzten Seite. Das muss HIER passieren (vor Fusstext/notes/
  // paymentTermsHuman), weil `y` danach fuer diese Bloecke weiterlaeuft — der
  // `bottom-right`-Zweig bleibt dagegen bewusst am Ende der Funktion (er braucht die
  // tatsaechlich LETZTE Seite, die erst nach Fusstext/notes/paymentTermsHuman feststeht).
  const drawGiroInline = async (): Promise<void> => {
    if (!giroEligible) return;
    try {
      const payload = buildEpcPayload({
        name: giroPayeeName,
        iban: data.iban!,
        bic: data.bic,
        amountCents: data.giroAmountCents!,
        remittance: data.number,
      });
      const giroSizeMm = theme.options.giroSizeMm;
      const giroSize = mm(giroSizeMm);
      // fix/pdf-umbrueche (B1): die Bildunterschrift bricht in der schmalen GiroCode-Breite
      // auf mehrere Zeilen um — Hoehe messen statt fest 13 pt anzunehmen.
      const captionText = labels?.giroCaption ?? t.giro.caption;
      const captionH = giroCaptionHeight(captionText, giroSize);
      y = ensurePlainSpace(y, 8 + giroSize + 3 + captionH + 6);
      const giroY = y + 8;
      await renderGiroCode(doc, payload, { x: left, y: giroY, sizeMm: giroSizeMm });
      renderPlainTextPdf(doc, captionText, giroY + giroSize + 3, { x: left, width: giroSize, fontSize: base - 3, align: "center", color: mutedColor });
      y = giroY + giroSize + 3 + captionH + 6;
    } catch (e) {
      // EpcError (Name > 70 Zeichen, Betrag ausserhalb des SEPA-Rahmens, Payload > 331 Byte)
      // ist kein Grund, das PDF scheitern zu lassen — der Beleg wird ohne GiroCode gerendert.
      if (!(e instanceof EpcError)) throw e;
    }
  };

  // Fusstext (Platzhalter bereits aufgeloest) — nach den Summen, vor notes/paymentTerms.
  //
  // Fix-Welle (Abschluss-Review, Block 2 "Important"): dieser gesamte Schlussblock
  // (Fusstext/DOWNPAYMENT-Hinweis/notes/paymentTermsHuman/paymentMethodText) wurde bisher
  // mit reinem `doc.text(...)` OHNE `ensurePlainSpace`-Schutz gezeichnet. `pageBottom`
  // reserviert seit Fix-Runde 2 zwar `layout.footerHeight + 6` am Seitenende, aber pdfkits
  // EIGENE automatische Paginierung kennt nur `margins.bottom` (nicht unsere Reservierung)
  // — ein y-Wert im Band dazwischen (hier 52pt: footerHeight 46 + 6pt Sicherheitsabstand)
  // loeste bei pdfkit KEINEN Seitenumbruch aus und der Text landete auf der Fusszeile.
  // Jeder Block bekommt jetzt vorab `y = ensurePlainSpace(y, 30)` (dieselbe 30pt-Schwelle
  // wie im Pendant `delivery-note-pdf.ts:285-289`) und liest seine tatsaechliche Hoehe
  // danach explizit aus `doc.y` zurueck — die vorherige Kette aus `doc.moveDown(0.4)`-
  // Aufrufen verliess sich auf pdfkits internen Cursor, ohne dass die eigene `y`-Variable
  // je wieder synchronisiert wurde, und war daher fuer eine Paginierungspruefung ungeeignet.
  const drawOutro = (): void => {
    if (data.footerText) {
      y = ensurePlainSpace(y, 30);
      y += 10;
      doc.fontSize(base - 1).fillColor(ink);
      y = renderPlainTextPdf(doc, data.footerText, y, { x: left, width: right - left, fontSize: base - 1, ensureSpace: ensurePlainSpace, color: ink });
    }
  };

  const drawPayment = (): void => {
    // Pflichthinweise / Zahlungsbedingungen (inkl. Skonto-Absatz aus paymentTermsText,
    // siehe skonto.ts — Menschentext; die #SKONTO#-Syntax bleibt dem XML vorbehalten)
    // und Zahlungsmethoden-Text (invoiceText) aus dem Snapshot.
    y += 16;
    doc.fontSize(base - 1).fillColor(ink);
    // Phase 5 (§13 Abs. 1 Nr. 1 Buchst. a Satz 4 UStG) — Anzahlungs-/Sollversteuerungs-
    // Hinweis auf jeder Abschlagsrechnung, vor den übrigen Hinweisen.
    if (data.type === "DOWNPAYMENT") {
      y = ensurePlainSpace(y, 30);
      y = renderPlainTextPdf(doc, t.totals.downpaymentTaxHint, y, { x: left, width: right - left, fontSize: base - 1, ensureSpace: ensurePlainSpace, color: ink }) + 4;
    }
    // § 14 Abs. 4 Nr. 9 / § 14b Abs. 1 Satz 5 UStG — Aufbewahrungshinweis fuer den privaten
    // Leistungsempfaenger (Bauleistung am Grundstueck). Nur auf ausdruecklichen Schalter:
    // "Bauleistung" ist maschinell nicht erkennbar.
    if (data.consumerRetentionHint) {
      y = ensurePlainSpace(y, 30);
      y = renderPlainTextPdf(doc, t.notes.consumerRetentionHint, y, { x: left, width: right - left, fontSize: base - 1, ensureSpace: ensurePlainSpace, color: ink }) + 4;
    }
    // A2 (§ 14 Abs. 4 Satz 1 Nr. 8 UStG): Grund der Steuerfreiheit/Nichtsteuerbarkeit je
    // vorkommender Nicht-S-Kategorie, auch bei Regelbesteuerung — nur wenn der Hinweistext
    // (notes, z. B. Schemahinweis) den Grund nicht bereits nennt. Gutschriften/Stornos wie das Original.
    const categoryNotices = categoryNoticesToPrint(data.taxSubtotals.map((x) => x.taxCategory), data.notes, lang);
    for (const text of categoryNotices) {
      y = ensurePlainSpace(y, 30);
      y = renderPlainTextPdf(doc, text, y, { x: left, width: right - left, fontSize: base - 1, ensureSpace: ensurePlainSpace, color: ink }) + 4;
    }
    if (data.notes) {
      y = ensurePlainSpace(y, 30);
      y = renderPlainTextPdf(doc, data.notes, y, { x: left, width: right - left, fontSize: base - 1, ensureSpace: ensurePlainSpace, color: ink });
    }
    // Fix-Runde 1 (Befund C): paymentTermsHuman traegt bei Skonto den Klartext ohne
    // #SKONTO#-Tags; ohne Skonto identisch zu paymentTerms (Alt-Belege unveraendert).
    // Fix-Runde 1 (Koordinator, §33 DocumentSettings.showPaymentTermsText): diese Zeile
    // ("Zahlbar bis ..."/Skonto-Klartext) nur, wenn die Einstellung an ist.
    const paymentTermsHuman = data.paymentTermsHuman ?? data.paymentTerms;
    if (paymentTermsHuman && theme.showPaymentTermsText) {
      y = ensurePlainSpace(y, 30);
      y += 5; // entspricht in etwa dem vorherigen `doc.moveDown(0.4)` bei 9pt Schrift
      y = renderPlainTextPdf(doc, paymentTermsHuman, y, { x: left, width: right - left, fontSize: base - 1, ensureSpace: ensurePlainSpace, color: ink });
    }
    if (data.deliveryTerms) {
      y = ensurePlainSpace(y, 30);
      y += 5;
      y = renderPlainTextPdf(doc, t.notes.deliveryTerms(data.deliveryTerms), y, { x: left, width: right - left, fontSize: base - 1, ensureSpace: ensurePlainSpace, color: ink });
    }
    // § 286 Abs. 3 BGB: Verzugshinweis fuer Verbraucher, unabhaengig von showPaymentTermsText.
    if (data.consumerDefaultNotice) {
      y = ensurePlainSpace(y, 30);
      y += 5;
      y = renderPlainTextPdf(doc, t.notes.consumerDefaultNotice, y, { x: left, width: right - left, fontSize: base - 1, ensureSpace: ensurePlainSpace, color: ink });
    }
    if (data.paymentMethodText) {
      y = ensurePlainSpace(y, 30);
      y += 5;
      y = renderPlainTextPdf(doc, data.paymentMethodText, y, { x: left, width: right - left, fontSize: base - 1, ensureSpace: ensurePlainSpace, color: ink });
    }
    const paymentMeansText = paymentMeansPdfText(data, lang);
    if (paymentMeansText) {
      y = ensurePlainSpace(y, 30);
      y += 5;
      y = renderPlainTextPdf(doc, paymentMeansText, y, { x: left, width: right - left, fontSize: base - 1, ensureSpace: ensurePlainSpace, color: ink });
    }
    if (data.payLinkUrl) {
      y = ensurePlainSpace(y, 30);
      y += 5;
      y = renderPlainTextPdf(doc, t.paymentMeans.payOnline(data.payLinkUrl), y, { x: left, width: right - left, fontSize: base - 1, ensureSpace: ensurePlainSpace, color: ink });
      if (payLinkQr) {
        const qrSize = mm(20);
        y = ensurePlainSpace(y, qrSize + 10);
        doc.image(payLinkQr, left, y + 4, { width: qrSize, height: qrSize });
        y += qrSize + 8;
      }
    }
  };

  // Phase 16g: Rumpfbloecke in der Reihenfolge des Layouts (Designs); ohne `layout.blocks`
  // gilt DEFAULT_BLOCKS — identisch zur bisherigen festen Reihenfolge. Kopfbloecke
  // (sender/recipient/meta/subject/intro) zeichnet `drawKopf`. GiroCode: `giro` im Layout ->
  // an dieser Stelle; sonst `below-totals` direkt nach den Summen; sonst unten rechts (s. u.).
  const bodyBlocks = (layout.blocks ?? DEFAULT_BLOCKS).filter((k: LayoutBlockKey) => ["lines", "totals", "giro", "outro", "payment"].includes(k));
  // Fusstext: vorhandener Inhalt wird immer gedruckt; fehlt der Block im Design, steht er vor den Zahlungshinweisen.
  if (!bodyBlocks.includes("outro")) {
    const at = bodyBlocks.indexOf("payment");
    bodyBlocks.splice(at >= 0 ? at : bodyBlocks.length, 0, "outro");
  }
  const giroBlock = bodyBlocks.includes("giro");
  const giroInline = giroBlock || layout.giroPlacement === "below-totals";
  for (const key of bodyBlocks) {
    if (key === "lines") drawLines();
    else if (key === "totals") {
      drawTotals();
      if (giroInline && !giroBlock) await drawGiroInline();
    } else if (key === "giro") await drawGiroInline();
    else if (key === "outro") drawOutro();
    else if (key === "payment") drawPayment();
  }

  // Fix-Runde 1 (Koordinator, Punkt 6): die Fusszeile wird jetzt auf JEDER Seite gezeichnet
  // (vorher nur auf der zuletzt angelegten — `layout.drawFooter` lief vor der Seiten-
  // Schleife unten, statt in ihr). `footY` bleibt trotzdem vor der Schleife berechnet, da
  // GiroCode (nur letzte Seite) denselben Wert braucht und alle Seiten dieselbe Groesse
  // haben (kein `doc.page.height`-Unterschied je Seite in diesem Renderer).
  const footY = doc.page.height - margins.bottom - footerZone;

  // GiroCode (§37) — im Zahlungsblock rechts oberhalb der Fusszeile, Kantenlaenge aus
  // `theme.options.giroSizeMm` (Phase 12a, vorher fest 30 mm),
  // NUR auf der zuletzt gerenderten Seite (`doc.page` zeigt hier noch auf sie, vor dem
  // `switchToPage` in der Schleife unten). Fix-Welle: NUR fuer `giroPlacement !==
  // "below-totals"` — der `below-totals`-Zweig hat weiter oben (vor Fusstext/notes/
  // paymentTermsHuman) bereits gezeichnet, `giroEligible` wird von dort wiederverwendet.
  if (giroEligible && !giroInline) {
    try {
      const payload = buildEpcPayload({
        name: giroPayeeName,
        iban: data.iban!,
        bic: data.bic,
        amountCents: data.giroAmountCents!,
        remittance: data.number,
      });
      const giroSizeMm = theme.options.giroSizeMm;
      const giroSize = mm(giroSizeMm);
      const giroX = right - giroSize;
      // Fix-Runde 1 (Koordinator, Punkt 8): 14 -> 22pt Abstand zu `footY` — bei Layouts mit
      // `footerHeight` > 32 (z. B. `schlicht`/`standard` seit der AUTO-Fusszeile, 44/46pt)
      // kollidierte die GiroCode-Bildunterschrift sonst mit der vierten Fusszeilen-Spalte.
      const captionText = labels?.giroCaption ?? t.giro.caption;
      const captionH = giroCaptionHeight(captionText, giroSize);
      // fix/pdf-umbrueche (B1): Unterkante der (mehrzeiligen) Bildunterschrift bleibt 10 pt
      // ueber der Fusszeile (vorher fest 22 pt Abstand fuer eine einzeilige Unterschrift).
      const giroY = footY - giroSize - 3 - captionH - 10;
      // Fix-Welle 12a (M2): `giroY` ist eine feste Position ohne Abgleich mit dem
      // Inhaltscursor `y` (Fusstext/Hinweise/Zahlungsbedingungen). Mit der neuen
      // Obergrenze `giroSizeMm = 40` (vorher fest 30) rueckt der GiroCode auf einer
      // knapp gefuellten letzten Seite weiter nach oben und kann `y` ueberlagern.
      // Kollidiert die berechnete Position mit dem Inhalt, wird der GiroCode auf
      // dieser Seite ausgelassen statt ueberlappend gedruckt — kein Layoutumbau
      // (neue Seite erzwingen) im Rahmen dieser Fix-Welle.
      if (giroY > y + 6) {
        await renderGiroCode(doc, payload, { x: giroX, y: giroY, sizeMm: giroSizeMm });
        // Fix-Welle (Abschluss-Review, Block 3 "Minor"): war fest `fontSize(7)`.
        renderPlainTextPdf(doc, captionText, giroY + giroSize + 3, { x: giroX, width: giroSize, fontSize: base - 3, align: "center", color: mutedColor });
      }
    } catch (e) {
      // EpcError (Name > 70 Zeichen, Betrag ausserhalb des SEPA-Rahmens, Payload > 331 Byte)
      // ist kein Grund, das PDF scheitern zu lassen — der Beleg wird ohne GiroCode gerendert.
      if (!(e instanceof EpcError)) throw e;
    }
  }

  // Fusszeile (jede Seite) + Falz-/Lochmarken + Seitenzahlen — erst nach dem gesamten
  // Inhalt (Seitenzahlen brauchen die fertige Gesamtseitenzahl, `bufferPages: true`).
  const range = doc.bufferedPageRange();
  for (let i = 0; i < range.count; i++) {
    doc.switchToPage(range.start + i);
    if (theme.options.showFooter) layout.drawFooter(frame, footerColumns, footY);
    if (theme.options.foldMarks) drawFoldMarks(doc);
    if (theme.options.punchMarks) drawPunchMark(doc);
    if (theme.watermark) drawWatermark(doc, theme.watermark);
  }
  if (theme.options.showPageNumbers) drawPageNumbers(doc, theme, lang);

  // Task 6 (ZUGFeRD-Hybrid): Anhang + Factur-X-XMP-Erweiterungsschema nur, wenn der
  // Aufrufer (renderZugferdPdf) welche mitgibt — Rechnung/Angebot/Auftragsbestaetigung
  // ohne XML-Anhang bleiben unveraendert.
  for (const attachment of options?.attachments ?? []) {
    // `relationship` fehlt in `@types/pdfkit` (`PDFAttachmentOptions`), wird zur Laufzeit
    // aber ausdruecklich unterstuetzt und setzt `/AFRelationship` im Filespec (siehe
    // `AttachmentsMixin.file` in pdfkit.js) — lokale Erweiterung der Drittanbieter-
    // Deklaration statt `any`.
    const fileOptions: PDFKit.Mixins.PDFAttachmentOptions & { relationship: InvoicePdfAttachment["relationship"] } = {
      name: attachment.name,
      relationship: attachment.relationship,
      type: attachment.type,
      description: attachment.description,
    };
    doc.file(attachment.bytes, fileOptions);
    doc.appendXML(buildFacturXXmp(attachment.name));
  }

  doc.end();
  return finished;
}
