/**
 * PDF eines Lieferscheins. Layout an invoice-pdf.ts angelehnt.
 * Phase 7, Task 3 (§35-§36): Briefpapier + Druckoptionen kommen aus einem `PdfTheme`.
 *
 * Phase 11b, Task 3 — Kopf/Tabellenkopf/Summenlinie/Fusszeile kommen jetzt aus einem
 * `PdfLayout` (siehe invoice-pdf.ts), statt aus einer eigenen, fast identischen Kopie der
 * Zeichenlogik. Neu (Nachtrag aus der Erhebung): `ensureSpace`-Paginierungsschutz je
 * Positionszeile (vorher konnte pdfkit bei vielen Positionen unkontrolliert mitten in
 * einer Zeile umbrechen).
 */
import { formatCents, formatQuantity } from "@/lib/money";
import { computeTaxBreakdown } from "@/lib/tax";
import { unitLabel } from "@/lib/units";
import type { PdfTheme } from "./theme";
import { drawFoldMarks, drawPunchMark, drawPageNumbers, drawWatermark, concatPdfChunks } from "./marks";
import { pdfMargins, marginsFromMm, drawBackground, senderLineFallback } from "./layout";
import { addressCountryLine } from "../countries";
import { layoutForTheme } from "./layouts/registry";
import { resolveConfiguredColumns, mergeFooterColumns } from "./layouts/columns";
import type { LayoutColumnKey } from "@/schemas/layout-design";
import { drawTableHeaderRow, footerZoneHeight, type TableHeaderColumn } from "./layouts/shared";
import type { LayoutFrame, KopfMetaRow, PdfLayout } from "./layouts/types";
import { createPdfDocument } from "./document";
import { buildFooterColumns, mandatoryTaxMetaRows } from "./footer";
import { renderPlainTextPdf } from "@/lib/richtext";
import { drawWrappedLine, wrapRuns } from "./text-wrap";
import { docStrings, docLocale, formatDocDate, resolveDocLanguage, type DocLanguage } from "@/lib/i18n/doc";
import { formatTaxPercent } from "@/lib/tax-rate";

export interface DeliveryNotePdfLine {
  pos: number;
  articleNumber?: string | null;
  description: string;
  quantityMilli: number;
  unit: string;
  unitNetPriceCents?: number | null;
  taxRate?: number | null;
}

export interface DeliveryNotePdfParty {
  name: string;
  contactName?: string | null;
  addressLine1: string;
  addressLine2?: string | null;
  postalCode: string;
  city: string;
  /** ISO-Land (Snapshot); steuert die Landeszeile bei Auslandsempfaengern. */
  countryCode?: string | null;
}

export interface DeliveryNotePdfSeller {
  name: string;
  addressLine1: string;
  addressLine2?: string | null;
  email?: string | null;
  phone?: string | null;
  postalCode: string;
  city: string;
  /** ISO-Land des Absenders (Snapshot); fehlt es, gilt DE. */
  countryCode?: string | null;
  taxNumber?: string | null;
  vatId?: string | null;
  iban?: string | null;
  bic?: string | null;
  bankName?: string | null;
  accountHolder?: string | null;
}

/** S7 (Fix-Welle, §36) — zusaetzlicher Block, KEIN Ersatz fuer den Empfaengerblock. */
export interface DeliveryNotePdfShippingAddress {
  addressLine1: string;
  addressLine2?: string | null;
  postalCode: string;
  city: string;
  countryCode?: string | null;
}

export interface DeliveryNotePdfData {
  number: string;
  issueDate: Date;
  deliveryDate?: Date | null;
  shippingDate?: Date | null;
  currency: string;
  /** Belegsprache (Snapshot); fehlt sie, gilt Deutsch. */
  language?: DocLanguage;
  seller: DeliveryNotePdfSeller;
  buyer: DeliveryNotePdfParty;
  lines: DeliveryNotePdfLine[];
  showPrices: boolean;
  showTax: boolean;
  showArticleNumber: boolean;
  showDescription: boolean;
  /**
   * S7 (Fix-Welle, Final-Review, §36): steuert NUR den zusaetzlichen "Lieferadresse"-Block
   * aus der Standard-SHIPPING-Adresse des Kunden (`deliveryAddress`). Der Empfaengerblock
   * (`buyer`) wird davon unabhaengig IMMER gedruckt — ohne ihn waere ein Lieferschein an
   * niemanden adressiert.
   */
  showDeliveryAddress: boolean;
  /** Standard-SHIPPING-CustomerAddress des Kunden, falls vorhanden (siehe showDeliveryAddress). */
  deliveryAddress?: DeliveryNotePdfShippingAddress | null;
  headerText?: string | null;
  footerText?: string | null;
  /** "Hinweis / Notiz" fuer den Empfaenger, wie auf der Rechnung; NIE die interne Notiz (`internalNotes`). */
  notes?: string | null;
  // Nummer des Quellbelegs (Angebot/Rechnung) — Aufloesung von sourceType/sourceId
  // kommt erst mit der Route (Task 5), hier nur durchgereicht.
  sourceNumber?: string | null;
}

function docDate(date: Date | null | undefined, lang: DocLanguage): string {
  return date ? formatDocDate(date, lang) : "—";
}

function lineNetCents(line: DeliveryNotePdfLine): number {
  if (line.unitNetPriceCents == null) return 0;
  return Math.round((line.quantityMilli * line.unitNetPriceCents) / 1000);
}

export interface DeliveryNoteColumn {
  header: string;
  width: number;
  align?: "left" | "right";
  render: (line: DeliveryNotePdfLine) => string;
  /** Beschreibungsspalte: bekommt die Restbreite (siehe buildColumns) statt einer festen. */
  isDescription?: boolean;
}
type Column = DeliveryNoteColumn;

const COLUMN_GAP = 8;

/**
 * Spalten dynamisch je nach Flags — Artikelnr./Beschreibung/Preise/USt sind optional.
 *
 * Hotfix (A2, Tiefenanalyse UI/Ausgabe/Bedienung): die festen Spaltenbreiten (28+70+150+
 * 70+70+35+70 = 493pt plus 6x8pt Abstand = 541pt) passten nur zufaellig in den bei 18mm
 * Rand ~489pt breiten Inhaltsbereich hinein — bei aktivierten Zusatzspalten oder engeren
 * Raendern (5-40mm sind erlaubt) lief die Tabelle ueber den Seitenrand ("Netto" fiel weg,
 * Betraege standen am Papierrand). `buildItemColumns()` in invoice-pdf.ts macht es richtig:
 * alle Spalten AUSSER der Beschreibung haben feste Breiten, die Beschreibung bekommt den
 * Rest von `contentWidth` (mit Mindestbreite 60pt) — dieselbe Rechnung hier uebernommen.
 * Exportiert (wie `buildDeliveryNotePdfData`), damit die Spaltenbreiten-Rechnung direkt
 * unit-testbar ist, ohne ein vollstaendiges PDF zu rendern und zu parsen.
 */
export function buildColumns(data: DeliveryNotePdfData, contentWidth: number, configured?: PdfLayout["columns"]): Column[] {
  const cur = data.currency;
  const lang = resolveDocLanguage(data.language);
  const t = docStrings(lang).columns;
  const locale = docLocale(lang);
  // Phase 16g: konfigurierte Spalten (Design) — sonst der bisherige Code unveraendert.
  if (configured) return buildConfiguredColumns(data, contentWidth, configured);
  const columns: Column[] = [{ header: t.pos, width: 28, render: (l) => String(l.pos) }];
  if (data.showArticleNumber) {
    columns.push({ header: t.articleNumber, width: 70, render: (l) => l.articleNumber ?? "" });
  }
  const descColumn: Column | null = data.showDescription ? { header: t.description, width: 0, isDescription: true, render: (l) => l.description } : null;
  if (descColumn) columns.push(descColumn);
  columns.push({ header: t.quantity, width: 70, align: "right", render: (l) => `${formatQuantity(l.quantityMilli, locale)} ${unitLabel(l.unit, lang)}` });
  if (data.showPrices) {
    columns.push({
      header: t.unitPrice,
      width: 70,
      align: "right",
      render: (l) => (l.unitNetPriceCents != null ? formatCents(l.unitNetPriceCents, cur, locale) : ""),
    });
    if (data.showTax) {
      columns.push({ header: t.vat, width: 35, align: "right", render: (l) => (l.taxRate != null ? formatTaxPercent(l.taxRate, lang) : "") });
    }
    columns.push({ header: t.net, width: 70, align: "right", render: (l) => (l.unitNetPriceCents != null ? formatCents(lineNetCents(l), cur, locale) : "") });
  }
  if (descColumn) {
    const fixedSum = columns.reduce((sum, c) => sum + (c === descColumn ? 0 : c.width), 0);
    const totalGaps = (columns.length - 1) * COLUMN_GAP;
    descColumn.width = Math.max(contentWidth - fixedSum - totalGaps, 60);
  }
  return columns;
}

/** Lieferschein-Spalten eines Designs: Reihenfolge und Breiten aus der Konfiguration. */
function buildConfiguredColumns(data: DeliveryNotePdfData, contentWidth: number, configured: NonNullable<PdfLayout["columns"]>): Column[] {
  const cur = data.currency;
  const lang = resolveDocLanguage(data.language);
  const t = docStrings(lang).columns;
  const locale = docLocale(lang);
  const hasUnitColumn = configured.some((c) => c.key === "unit");
  const visible: Record<LayoutColumnKey, boolean> = {
    pos: true,
    article: data.showArticleNumber,
    description: data.showDescription,
    qty: true,
    unit: true,
    unitPrice: data.showPrices,
    taxRate: data.showPrices && data.showTax,
    discount: false,
    total: data.showPrices,
  };
  const spec: Record<LayoutColumnKey, Omit<Column, "width">> = {
    pos: { header: t.pos, render: (l) => String(l.pos) },
    article: { header: t.articleNumber, render: (l) => l.articleNumber ?? "" },
    description: { header: t.description, isDescription: true, render: (l) => l.description },
    qty: { header: t.quantity, align: "right", render: (l) => `${formatQuantity(l.quantityMilli, locale)}${hasUnitColumn ? "" : ` ${unitLabel(l.unit, lang)}`}` },
    unit: { header: t.unit, render: (l) => unitLabel(l.unit, lang) },
    unitPrice: { header: t.unitPrice, align: "right", render: (l) => (l.unitNetPriceCents != null ? formatCents(l.unitNetPriceCents, cur, locale) : "") },
    taxRate: { header: t.vat, align: "right", render: (l) => (l.taxRate != null ? formatTaxPercent(l.taxRate, lang) : "") },
    discount: { header: t.discount, align: "right", render: () => "" },
    total: { header: t.net, align: "right", render: (l) => (l.unitNetPriceCents != null ? formatCents(lineNetCents(l), cur, locale) : "") },
  };
  return resolveConfiguredColumns(configured, visible, contentWidth, COLUMN_GAP).map((c) => ({ ...spec[c.key], width: c.width }));
}

export function renderDeliveryNotePdf(data: DeliveryNotePdfData, theme: PdfTheme): Promise<Buffer> {
  return new Promise((resolve, reject) => {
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
    doc.on("data", (c: Buffer) => chunks.push(c));
    doc.on("end", () => resolve(concatPdfChunks(chunks)));
    doc.on("error", reject);
    // Der `pageAdded`-Handler selbst wird weiter unten registriert (siehe `chromeStartY`),
    // sobald `frame`/`layout` feststehen — die erste (automatisch von pdfkit angelegte)
    // Seite bekommt den Hintergrund hier dennoch manuell, da `pageAdded` fuer sie nicht feuert.
    drawBackground(doc, theme);

    const cur = data.currency;
    const lang = resolveDocLanguage(data.language);
    const t = docStrings(lang);
    const money = (cents: number): string => formatCents(cents, cur, docLocale(lang));
    const left = margins.left;
    const right = doc.page.width - margins.right;

    // S2 (Fix-Welle, Final-Review): Summenblock aus `right` statt `left + 300` ableiten
    // (siehe invoice-pdf.ts) — sonst wandern die Betraege bei grossen Raendern aus dem
    // Inhaltsbereich heraus.
    const sumValueWidth = 70;
    const sumLabelWidth = 120;
    const sumColGap = 5;
    const sumValueX = right - sumValueWidth;
    const sumLabelX = sumValueX - sumColGap - sumLabelWidth;

    // Phase 11b — Layout-Hooks (Kopf/Tabellenstil/Summenlinie/Fusszeile) statt eigener
    // Kopie der Zeichenlogik; `standard` reproduziert das bisherige Layout.
    const base = (layout.fontSizePt ?? theme.brand.fontSizePt) + layout.fontDelta;
    const frame: LayoutFrame = { doc, theme, margins, left, right, width: right - left, primary: layout.colors?.primary ?? theme.brand.primaryColor, base };
    const cellInk = layout.colors?.text ?? "#000"; // Bestandslayouts: schwarz
    const noteInk = layout.colors?.text ?? "#333";
    // Fix-Runde 1 (Task-5-Review, Minor): dieselbe `rowH`-Formel wie invoice-pdf.ts —
    // die Positionszeilen hatten weiterhin fest 16pt, unabhaengig von `layout.fontDelta`
    // (z. B. `kompakt`). Bei `base = 10` (Default) unveraendert 16.
    const rowH = Math.round((base - 1) * 1.8);

    // Fix-Welle (Abschluss-Review, Block 3 "Minor" — `modern`-Chrome inkonsistent): siehe
    // invoice-pdf.ts fuer die ausfuehrliche Begruendung. `chromeStartY` wird vom
    // `pageAdded`-Handler gesetzt (fuer JEDEN `doc.addPage()`, manuell wie pdfkit-eigen)
    // und von `ensureSpace`/`ensurePlainSpace` unten nur noch GELESEN.
    let chromeStartY: number | undefined;
    doc.on("pageAdded", () => {
      drawBackground(doc, theme);
      const chromeResult = layout.drawPageChrome?.(frame);
      chromeStartY = typeof chromeResult === "number" ? chromeResult : undefined;
    });

    const meta: KopfMetaRow[] = [{ label: t.meta.date, value: docDate(data.issueDate, lang) }];
    if (data.deliveryDate) meta.push({ label: t.meta.deliveryNoteDate, value: docDate(data.deliveryDate, lang) });
    if (data.shippingDate) meta.push({ label: t.meta.shippingDate, value: docDate(data.shippingDate, lang) });
    if (data.sourceNumber) meta.push({ label: t.meta.referenceDocument, value: data.sourceNumber });
    // § 14 Abs. 4 Nr. 2 UStG: ohne AUTO-Fusszeile stehen Steuernummer/USt-IdNr des Leistenden im Kopf.
    meta.push(...mandatoryTaxMetaRows(data.seller, layout.footerMode ? { ...theme.brand, footerMode: layout.footerMode } : theme.brand, theme.options.showFooter, lang));

    // Lieferadresse — S7 (Fix-Welle, §36): zusaetzlicher Block aus der Standard-SHIPPING-
    // Adresse des Kunden, NUR wenn showDeliveryAddress an ist UND eine solche Adresse
    // existiert (ohne sie kein Block, kein leeres "Lieferadresse:"). Der Empfaengerblock
    // (`recipient`) wird davon unabhaengig IMMER gedruckt (siehe `KopfInput`).
    const da = data.showDeliveryAddress ? data.deliveryAddress : null;
    const daCountry = da ? addressCountryLine(da.countryCode, lang) : null;
    let y = layout.drawKopf(frame, {
      title: t.titles.DELIVERY_NOTE,
      numberLabel: t.numberLabels.DELIVERY_NOTE,
      number: data.number,
      meta,
      recipient: { ...data.buyer, countryLine: addressCountryLine(data.buyer.countryCode, lang) },
      extraRecipientBlock: da ? { heading: t.meta.deliveryNoteAddress, lines: [da.addressLine1, ...(da.addressLine2 ? [da.addressLine2] : []), `${da.postalCode} ${da.city}`, ...(daCountry ? [daCountry] : [])] } : undefined,
      senderFallback: senderLineFallback(data.seller, lang),
      intro: data.headerText,
    });

    // Positions-Tabelle — Hotfix (A2): Spaltenbreiten wie invoice-pdf.ts aus dem tatsaechlich
    // verfuegbaren Inhaltsbereich ableiten (`tableX` unten ist `left + 4`, siehe dort).
    const columns = buildColumns(data, right - left - 4, layout.columns);
    const tableX = left + 4;
    // Fix-Runde 2 (Koordinator, Critical): seit Fix-Runde 1 (Punkt 6) zeichnet
    // `layout.drawFooter` die Fusszeile auf JEDER Seite — `pageBottom` reservierte diesen
    // Bereich bisher NICHT, sodass Positions-/Summenzeilen in das Fusszeilen-Band
    // hineinragen konnten (verifiziert: 75 Positionen ueberlappten auf Seite 1). Bei
    // aktiver Fusszeile reserviert `pageBottom` jetzt zusaetzlich `layout.footerHeight`
    // plus 6pt Sicherheitsabstand; `footY` selbst bleibt unveraendert.
    // fix/pdf-umbrueche (B1/B2): Fusszone aus der tatsaechlichen Fusszeile messen.
    const builtFooterColumns = buildFooterColumns(
      {
        seller: data.seller,
        iban: data.seller.iban,
        bic: data.seller.bic,
        bankName: data.seller.bankName,
        accountHolder: data.seller.accountHolder,
        ...theme.footerFacts,
      },
      layout.footerMode ? { ...theme.brand, footerMode: layout.footerMode } : theme.brand,
      lang,
    );
    const footerColumns = layout.footerColumnCount ? mergeFooterColumns(builtFooterColumns, layout.footerColumnCount) : builtFooterColumns;
    const footerZone = footerZoneHeight(frame, layout, footerColumns);
    const pageBottom = theme.options.showFooter ? doc.page.height - margins.bottom - footerZone - 6 : doc.page.height - margins.bottom;

    const drawTableHeader = (atY: number): number => {
      let cursor = 0;
      const headerColumns: TableHeaderColumn[] = columns.map((col) => {
        const x = tableX + cursor;
        cursor += col.width + COLUMN_GAP;
        return { header: col.header, x, width: col.width, align: col.align };
      });
      return drawTableHeaderRow(frame, layout, headerColumns, atY, data.showDescription);
    };

    // Nachtrag (Erhebung): bisher ohne Paginierungsschutz je Zeile — dieselbe Logik wie
    // in invoice-pdf.ts (VOR jeder Zeile pruefen und bei Bedarf explizit umbrechen).
    const ensureSpace = (atY: number, needed: number): number => {
      if (atY + needed <= pageBottom) return atY;
      doc.addPage();
      // Phase 11b, Task 4 — Kopf-"Chrome" auf Folgeseiten (z. B. der Balken von `modern`).
      // Fix-Welle: `chromeStartY` kommt vom `pageAdded`-Handler (siehe oben) — hier NICHT
      // mehr selbst `drawPageChrome` aufrufen (sonst Doppel-Zeichnung).
      return drawTableHeader(typeof chromeStartY === "number" ? chromeStartY : margins.top);
    };

    // Fix-Runde 1 (Koordinator, Punkt 2): der Summenblock braucht KEINEN Tabellenkopf mehr
    // (kein Item-Tabellenkontext) — `ensureSpace` (das bei jedem Seitenumbruch den Kopf neu
    // zeichnet) ist dafuer der falsche Helfer; `ensurePlainSpace` bricht nur um, ohne den
    // Tabellenkopf zu wiederholen (identisch zum Pendant in invoice-pdf.ts).
    const ensurePlainSpace = (atY: number, needed: number): number => {
      if (atY + needed <= pageBottom) return atY;
      doc.addPage();
      return typeof chromeStartY === "number" ? chromeStartY : margins.top;
    };

    y = drawTableHeader(y);

    doc.fillColor(cellInk).fontSize(base - 1);
    // Hotfix (A1, Tiefenanalyse UI/Ausgabe/Bedienung): dasselbe Muster wie invoice-pdf.ts —
    // die Zeilenhoehe war fest `rowH` (eine Zeile); bricht die Beschreibung um, ueberdruckte
    // die naechste Position den Text. Ueber die Zeilenanzahl (gemessene Hoehe / Zeilenhoehe,
    // gerundet) statt ueber die rohe Hoehe gerechnet — eine einzeilige Beschreibung ergibt
    // dadurch exakt `rowH` wie bisher (keine Rundungsdrift durch Gleitkomma-Abweichungen
    // zwischen `heightOfString` und `currentLineHeight`, siehe invoice-pdf.ts). `lineHeight`
    // ist konstant (Font/Groesse aendern sich in dieser Datei nicht) und daher vor der
    // Schleife einmal gemessen.
    // fix/pdf-umbrueche (B4/B1): Zellen selbst umbrechen (nur an Leerzeichen, Bindestriche
    // bleiben erhalten) — die Zeilenzahl der hoechsten Zelle bestimmt die Zeilenhoehe.
    const lineHeight = doc.currentLineHeight(true);
    const cellSize = base - 1;
    for (const line of data.lines) {
      const cells = columns.map((col) => wrapRuns(doc, [{ text: col.render(line), font: "Helvetica" }], col.width, cellSize));
      const extraLines = Math.max(0, ...cells.map((c) => c.length - 1));
      const h = rowH + extraLines * lineHeight;
      y = ensureSpace(y, h);
      let x = tableX;
      columns.forEach((col, ci) => {
        cells[ci]!.forEach((cl, li) => {
          const dx = col.align === "right" ? Math.max(col.width - cl.width, 0) : 0;
          drawWrappedLine(doc, cl, x + dx, y + li * lineHeight, cellSize);
        });
        x += col.width + COLUMN_GAP;
      });
      y += h;
    }

    // Summen — nur mit Preisen (ohne showPrices gibt es keinen Wert, den man summieren koennte).
    if (data.showPrices) {
      y = ensurePlainSpace(y, 40);
      y += 10;
      layout.drawTotalsRule(frame, sumLabelX, y);
      y += 6;
      const sumRow = (label: string, value: string, bold = false) => {
        y = ensurePlainSpace(y, 16);
        doc.font(bold ? "Helvetica-Bold" : "Helvetica").fontSize(base);
        doc.text(label, sumLabelX, y, { width: sumLabelWidth, align: "right" });
        doc.text(value, sumValueX, y, { width: sumValueWidth, align: "right" });
        y += 16;
      };
      if (data.showTax) {
        const breakdown = computeTaxBreakdown(
          data.lines
            .filter((l) => l.unitNetPriceCents != null && l.taxRate != null)
            .map((l) => ({ lineNetCents: lineNetCents(l), taxRate: l.taxRate!, taxCategory: "S" })),
        );
        sumRow(t.totals.net, money(breakdown.netTotalCents));
        for (const tx of breakdown.breakdown) {
          if (tx.taxCents !== 0) sumRow(t.totals.taxRow(tx.taxRate), money(tx.taxCents));
        }
        sumRow(t.totals.gross, money(breakdown.grossTotalCents), true);
      } else {
        const net = data.lines.reduce((sum, l) => sum + lineNetCents(l), 0);
        // Kleinunternehmer (alle Zeilen ohne Steuersatz): eine Summe ohne "netto".
        const priced = data.lines.filter((l) => l.unitNetPriceCents != null);
        sumRow(priced.length > 0 && priced.every((l) => l.taxRate === 0) ? t.totals.gross : t.totals.net, money(net), true);
      }
      doc.font("Helvetica");
    }

    // Fusstext (Platzhalter bereits aufgeloest) — nach den Summen.
    // Fix-Runde 2 (Koordinator, Guard a): `ensurePlainSpace` VOR dem Text, damit ein
    // knapp vor dem (jetzt fusszeilen-reservierten) Seitenende endender Summenblock den
    // Fusstext nicht ins Fusszeilen-Band schreibt.
    if (data.footerText) {
      y = ensurePlainSpace(y, 30);
      y += 10;
      doc.fontSize(base - 1).fillColor(noteInk);
      y = renderPlainTextPdf(doc, data.footerText, y, { x: left, width: right - left, fontSize: base - 1, ensureSpace: ensurePlainSpace, color: noteInk });
    }
    if (data.notes) {
      y = ensurePlainSpace(y, 30);
      y += 10;
      doc.fontSize(base - 1).fillColor(noteInk);
      renderPlainTextPdf(doc, data.notes, y, { x: left, width: right - left, fontSize: base - 1, ensureSpace: ensurePlainSpace, color: noteInk });
    }

    // Fix-Runde 1 (Koordinator, Punkt 6): Fusszeile auf JEDER Seite — `layout.drawFooter`
    // wandert in die Seiten-Schleife (vorher nur auf der zuletzt angelegten Seite).
    const footY = doc.page.height - margins.bottom - footerZone;

    // Falz-/Lochmarken + Seitenzahlen + Fusszeile.
    const range = doc.bufferedPageRange();
    for (let i = 0; i < range.count; i++) {
      doc.switchToPage(range.start + i);
      if (theme.options.showFooter) layout.drawFooter(frame, footerColumns, footY);
      if (theme.options.foldMarks) drawFoldMarks(doc);
      if (theme.options.punchMarks) drawPunchMark(doc);
      if (theme.watermark) drawWatermark(doc, theme.watermark);
    }
    if (theme.options.showPageNumbers) drawPageNumbers(doc, theme, lang);

    doc.end();
  });
}
