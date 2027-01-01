/**
 * PDF der Auswertungen (BWA, GuV, EÜR, Umsatzsteuer, ZM, Summen und Salden, offene Posten, Kontenblatt) im Briefpapier der
 * Firma: Hintergrund, Logo, Farben, Schrift, Ränder und Fußzeile kommen aus demselben `PdfTheme` wie bei den Belegen. Ein
 * Bericht ist eine Liste aus Abschnitten mit Tabellen; der Renderer kennt keinen Bericht. Framework- und datenbankfrei.
 */
import type { PdfTheme } from "./theme";
import { createPdfDocument } from "./document";
import { buildFooterColumns, type FooterFacts } from "./footer";
import { drawBackground, drawLogo, marginsFromMm, mm, pdfMargins } from "./layout";
import { mergeFooterColumns } from "./layouts/columns";
import { layoutForTheme } from "./layouts/registry";
import { footerZoneHeight } from "./layouts/shared";
import type { LayoutFrame } from "./layouts/types";
import { concatPdfChunks, drawPageNumbers } from "./marks";
import { drawWrappedLine, wrapRuns } from "./text-wrap";

export interface ReportPdfColumn {
  header: string;
  /** Anteil an der Textbreite (beliebige Einheit, wird verhältnismäßig verteilt). */
  weight: number;
  align?: "left" | "right";
}

export interface ReportPdfRow {
  cells: readonly string[];
  /** `sum`: Zwischensumme (fett, Linie darüber), `total`: Endergebnis (fett, getönt), `group`: Überschrift (fett), `sub`: eingerückt. */
  style?: "sum" | "total" | "group" | "sub";
}

export interface ReportPdfSection {
  heading?: string;
  columns: readonly ReportPdfColumn[];
  rows: readonly ReportPdfRow[];
  /** Satz statt einer leeren Tabelle. */
  emptyText?: string;
}

export interface ReportPdfData {
  title: string;
  /** Zeitraum bzw. Stichtag. */
  subtitle: string;
  /** Auffällig unter dem Titel (Entwurf, unvollständig, Vorerfassung). */
  banner: readonly string[];
  /** Kurze Sätze vor der Tabelle. */
  intro: readonly string[];
  sections: readonly ReportPdfSection[];
  /** Hinweise am Ende. */
  notes: readonly string[];
  /** „Erstellt am 01.01.2027“. */
  createdText: string;
  createdAt: Date;
  seller: FooterFacts["seller"];
  bank: Pick<FooterFacts, "iban" | "bic" | "bankName" | "accountHolder">;
}

const GAP = 6;
const SUM_LINE = "#9aa0a6";
const TOTAL_FILL = "#eef1f4";

export function renderReportPdf(data: ReportPdfData, theme: PdfTheme): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const layout = layoutForTheme(theme);
    const margins = layout.marginsMm ? marginsFromMm(layout.marginsMm) : pdfMargins(theme);
    const doc = createPdfDocument({
      size: "A4",
      margins,
      compress: theme.compress ?? true,
      pdfa: true,
      fontFamily: layout.font,
      info: { Title: `${data.title}, ${data.subtitle}`, Author: data.seller.name, CreationDate: data.createdAt, ModDate: data.createdAt },
    });
    const chunks: Buffer[] = [];
    doc.on("data", (c: Buffer) => chunks.push(c));
    doc.on("end", () => resolve(concatPdfChunks(chunks)));
    doc.on("error", reject);
    drawBackground(doc, theme);

    const left = margins.left;
    const right = doc.page.width - margins.right;
    const width = right - left;
    // Berichte sind dicht: eine Stufe kleiner als Belege, aber nie unter 7,5 pt.
    const base = Math.max(8.5, (layout.fontSizePt ?? theme.brand.fontSizePt) + layout.fontDelta - 1);
    const cell = Math.max(7.5, base - 1);
    const primary = layout.colors?.primary ?? theme.brand.primaryColor;
    const ink = layout.colors?.text ?? "#000";
    const frame: LayoutFrame = { doc, theme, margins, left, right, width, primary, base };
    doc.on("pageAdded", () => drawBackground(doc, theme));

    const brand = layout.footerMode ? { ...theme.brand, footerMode: layout.footerMode } : theme.brand;
    const built = buildFooterColumns({ seller: data.seller, ...data.bank, ...theme.footerFacts }, brand, "de");
    const footer = layout.footerColumnCount ? mergeFooterColumns(built, layout.footerColumnCount) : built;
    const footerZone = theme.options.showFooter ? footerZoneHeight(frame, layout, footer) + 6 : 0;
    const bottom = doc.page.height - margins.bottom - footerZone;
    const logoWidth = theme.logoBuffer ? mm(theme.brand.logoWidthMm) + 12 : 0;

    // Kopf: Firma, Titel, Zeitraum links; Logo rechts (höchstens 22 mm, der Kopf bleibt flach).
    drawLogo(doc, theme, right, margins.top, 22);
    const textWidth = width - logoWidth;
    doc.font("Helvetica").fontSize(base - 1).fillColor("#555").text(data.seller.name, left, margins.top, { width: textWidth });
    doc.moveDown(0.3);
    doc.font("Helvetica-Bold").fontSize(base + 7).fillColor(primary).text(data.title, left, doc.y, { width: textWidth });
    doc.font("Helvetica").fontSize(base + 1).fillColor(ink).text(data.subtitle, left, doc.y + 1, { width: textWidth });
    let y = Math.max(doc.y, theme.logoBuffer ? margins.top + mm(22) : 0) + 8;

    const paragraph = (text: string, size: number, color: string, font = "Helvetica"): void => {
      doc.font(font).fontSize(size);
      const h = doc.heightOfString(text, { width });
      if (y + h > bottom) {
        doc.addPage();
        y = margins.top;
        doc.font(font).fontSize(size);
      }
      doc.fillColor(color).text(text, left, y, { width });
      y = doc.y + 3;
    };
    for (const b of data.banner) paragraph(b, cell + 0.5, "#8a1c1c", "Helvetica-Bold");
    if (data.banner.length > 0) y += 3;
    for (const s of data.intro) paragraph(s, base, ink);
    if (data.intro.length > 0) y += 5;

    for (const section of data.sections) {
      const weights = section.columns.reduce((s, c) => s + c.weight, 0);
      const usable = width - GAP * (section.columns.length - 1);
      let x = left;
      const cols = section.columns.map((c) => {
        const w = (usable * c.weight) / weights;
        const out = { ...c, x, width: w };
        x += w + GAP;
        return out;
      });
      const drawCells = (cells: readonly string[], font: string, color: string, indent = 0, pad = 3): number => {
        const wrapped = cols.map((c, i) => wrapRuns(doc, [{ text: cells[i] ?? "", font }], i === 0 ? c.width - indent : c.width, cell));
        doc.font(font).fontSize(cell);
        const lineHeight = doc.currentLineHeight(true);
        doc.fillColor(color);
        cols.forEach((c, i) => {
          wrapped[i].forEach((l, li) => {
            const dx = c.align === "right" ? Math.max(c.width - l.width, 0) : i === 0 ? indent : 0;
            drawWrappedLine(doc, l, c.x + dx, y + pad + li * lineHeight, cell);
          });
        });
        return Math.max(1, ...wrapped.map((w) => w.length)) * lineHeight + 2 * pad;
      };
      const heightOf = (cells: readonly string[], font: string, indent = 0): number => {
        const n = Math.max(1, ...cols.map((c, i) => wrapRuns(doc, [{ text: cells[i] ?? "", font }], i === 0 ? c.width - indent : c.width, cell).length));
        doc.font(font).fontSize(cell);
        return n * doc.currentLineHeight(true) + 6;
      };
      const head = (): void => {
        const h = drawCells(cols.map((c) => c.header), "Helvetica-Bold", primary);
        y += h;
        doc.moveTo(left, y).lineTo(right, y).lineWidth(0.9).strokeColor(primary).stroke();
        y += 2;
      };
      if (section.heading !== undefined) {
        doc.font("Helvetica-Bold").fontSize(base + 1);
        if (y + 60 > bottom) {
          doc.addPage();
          y = margins.top;
        }
        doc.font("Helvetica-Bold").fontSize(base + 1).fillColor(ink).text(section.heading, left, y + 4, { width });
        y = doc.y + 3;
      }
      if (section.rows.length === 0) {
        paragraph(section.emptyText ?? "Keine Einträge.", base, "#555");
        y += 6;
        continue;
      }
      if (y + 40 > bottom) {
        doc.addPage();
        y = margins.top;
      }
      head();
      for (const r of section.rows) {
        const bold = r.style === "sum" || r.style === "total" || r.style === "group";
        const font = bold ? "Helvetica-Bold" : "Helvetica";
        const indent = r.style === "sub" ? 10 : 0;
        const h = heightOf(r.cells, font, indent);
        if (y + h > bottom) {
          doc.addPage();
          y = margins.top;
          head();
        }
        if (r.style === "total") doc.rect(left - 2, y, width + 4, h).fill(TOTAL_FILL);
        if (r.style === "sum" || r.style === "total") doc.moveTo(left, y).lineTo(right, y).lineWidth(0.4).strokeColor(SUM_LINE).stroke();
        drawCells(r.cells, font, ink, indent);
        y += h;
      }
      y += 10;
    }
    if (data.notes.length > 0) {
      y += 2;
      for (const n of data.notes) paragraph(n, cell, "#444");
    }
    paragraph(data.createdText, cell, "#777");

    if (theme.options.showFooter) {
      const footY = doc.page.height - margins.bottom - footerZone + 6;
      const range = doc.bufferedPageRange();
      for (let i = 0; i < range.count; i += 1) {
        doc.switchToPage(range.start + i);
        layout.drawFooter(frame, footer, footY);
      }
    }
    drawPageNumbers(doc, theme, "de");
    doc.end();
  });
}
