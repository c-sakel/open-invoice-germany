/**
 * Kassenbuch zum Ausdrucken (PDF, Querformat) und als Tabelle (CSV): ein Monat oder ein ganzes Jahr, dieselben Zeilen wie in
 * der Ansicht (`listCashBook`). Stornierte Einträge bleiben stehen, der Gegeneintrag nennt die Nummer des Originals. Nur lesend.
 */
import { berlinDateKey } from "@/lib/berlin-time";
import { dbInternal } from "@/lib/db";
import { formatCents } from "@/lib/money";
import { createPdfDocument } from "@/lib/pdf/document";
import { concatPdfChunks } from "@/lib/pdf/marks";
import { col, csvTable } from "@/domain/export/csv-writer";
import { AccountingError } from "../errors";
import { taxCodeByValue } from "../tax-code/codes";
import { listCashBook, type CashBookMonthView, type CashBookRowView } from "./read";

export interface CashExportPeriod {
  year: number;
  /** Ohne Monat: das ganze Jahr. */
  month?: number | undefined;
}

export interface CashExportData {
  bookName: string;
  issuerName: string;
  months: CashBookMonthView[];
  /** `2026-12` oder `2026`. */
  period: string;
}

export async function loadCashExport(orgId: string, cashBookId: string, p: CashExportPeriod, now: Date = new Date()): Promise<CashExportData> {
  const all = p.month === undefined ? Array.from({ length: 12 }, (_, i) => i + 1) : [p.month];
  const current = berlinDateKey(now).slice(0, 7);
  const months: CashBookMonthView[] = [];
  for (const month of all) {
    // Monate in der Zukunft sind leer und gehören nicht auf das Papier.
    if (p.month === undefined && `${p.year}-${String(month).padStart(2, "0")}` > current) break;
    months.push(await listCashBook(orgId, cashBookId, { year: p.year, month }));
  }
  const first = months[0];
  if (first === undefined) throw new AccountingError("VALIDATION");
  const org = await dbInternal.organization.findUniqueOrThrow({ where: { id: orgId }, select: { legalName: true } });
  return { bookName: first.cashBook.name, issuerName: org.legalName, months, period: p.month === undefined ? String(p.year) : `${p.year}-${String(p.month).padStart(2, "0")}` };
}

function taxText(code: string | null): string {
  const t = code === null ? null : taxCodeByValue(code);
  return t === null || t === undefined || t.rateBasisPoints === 0 ? "ohne" : `${t.rateBasisPoints / 100} %`;
}

const categoryText = (r: CashBookRowView): string =>
  r.parts.length > 1 ? r.parts.map((p) => `${p.categoryName} ${formatCents(p.amountCents)}`).join(", ") : (r.parts[0]?.categoryName ?? "");
const taxOf = (r: CashBookRowView): string => [...new Set(r.parts.map((p) => taxText(p.taxCode)))].join(", ");

export function cashBookCsv(data: CashExportData): string {
  type Row = CashBookRowView;
  return csvTable<Row>(
    [
      col("Nr.", "int", (r) => r.cashNumber),
      col("Datum", "text", (r) => germanDay(r.day)),
      col("Text", "text", (r) => r.text),
      col("Kategorie", "text", (r) => categoryText(r)),
      col("Steuersatz", "text", (r) => taxOf(r)),
      col("Einnahme", "cents", (r) => (r.inCents > 0 ? r.inCents : null)),
      col("Ausgabe", "cents", (r) => (r.outCents > 0 ? r.outCents : null)),
      col("Bestand", "cents", (r) => r.balanceCents),
      col("Beleg", "text", (r) => (r.receipt === null ? null : (r.receipt.number ?? "vorhanden"))),
      col("Storno zu Nr.", "int", (r) => r.reversesNumber),
      col("Buchung", "text", (r) => r.journalNumber),
      col("Erfasst von", "text", (r) => r.createdBy),
      col("Erfasst am", "berlinDate", (r) => r.createdAt),
    ],
    data.months.flatMap((m) => m.rows),
  );
}

function germanDay(iso: string): string {
  return `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(0, 4)}`;
}

const MONTHS = ["Januar", "Februar", "März", "April", "Mai", "Juni", "Juli", "August", "September", "Oktober", "November", "Dezember"];

interface Column {
  label: string;
  width: number;
  right?: boolean;
}

const COLUMNS: readonly Column[] = [
  { label: "Nr.", width: 34 },
  { label: "Datum", width: 58 },
  { label: "Text", width: 210 },
  { label: "Kategorie", width: 160 },
  { label: "Steuer", width: 48 },
  { label: "Einnahme", width: 70, right: true },
  { label: "Ausgabe", width: 70, right: true },
  { label: "Bestand", width: 76, right: true },
  { label: "Beleg", width: 56 },
];

/** Je Monat eine neue Seite mit Anfangs- und Endbestand und einer Zeile für die Unterschrift. */
export function renderCashBookPdf(data: CashExportData, options: { now?: Date; compress?: boolean } = {}): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const now = options.now ?? new Date();
    const margin = 30;
    const doc = createPdfDocument({
      size: [841.89, 595.28],
      margins: { top: margin, bottom: margin, left: margin, right: margin },
      compress: options.compress ?? true,
      pdfa: true,
      info: { Title: `Kassenbuch ${data.bookName} ${data.period}`, Author: data.issuerName, CreationDate: now, ModDate: now },
    });
    const chunks: Buffer[] = [];
    doc.on("data", (c: Buffer) => chunks.push(c));
    doc.on("end", () => resolve(concatPdfChunks(chunks)));
    doc.on("error", reject);
    const bottom = doc.page.height - margin - 24;
    const width = COLUMNS.reduce((sum, c) => sum + c.width, 0);

    const rule = (y: number, weight = 0.5): void => {
      doc.moveTo(margin, y).lineTo(margin + width, y).lineWidth(weight).strokeColor("#999").stroke();
    };
    const line = (y: number, cells: readonly string[], bold = false): number => {
      doc.font(bold ? "Helvetica-Bold" : "Helvetica").fontSize(8.5).fillColor("#000");
      let height = 0;
      for (const [i, c] of COLUMNS.entries()) height = Math.max(height, doc.heightOfString(cells[i] || " ", { width: c.width - 8 }));
      let x = margin;
      for (const [i, c] of COLUMNS.entries()) {
        if (cells[i]) doc.text(cells[i], x + 4, y + 4, { width: c.width - 8, align: c.right ? "right" : "left" });
        x += c.width;
      }
      return height + 8;
    };
    const head = (m: CashBookMonthView, more: boolean): number => {
      doc.font("Helvetica-Bold").fontSize(16).fillColor("#000").text(`Kassenbuch ${data.bookName}`, margin, margin, { width: width / 2 });
      doc.font("Helvetica").fontSize(10).text(`${MONTHS[m.month - 1]} ${m.year}${more ? " (Fortsetzung)" : ""}`, margin, margin + 22, { width: width / 2 });
      doc.text(data.issuerName, margin + width / 2, margin + 4, { width: width / 2, align: "right" });
      const y = margin + 44;
      const h = line(y, COLUMNS.map((c) => c.label), true);
      rule(y + h, 1);
      return y + h;
    };

    data.months.forEach((m, index) => {
      if (index > 0) doc.addPage();
      let y = head(m, false);
      const put = (cells: readonly string[], bold = false): void => {
        doc.font(bold ? "Helvetica-Bold" : "Helvetica").fontSize(8.5);
        const need = Math.max(...COLUMNS.map((c, i) => doc.heightOfString(cells[i] || " ", { width: c.width - 8 }))) + 8;
        if (y + need > bottom) {
          doc.addPage();
          y = head(m, true);
        }
        y += line(y, cells, bold);
        rule(y);
      };
      put(["", "", "Anfangsbestand", "", "", "", "", formatCents(m.openingCents), ""], true);
      for (const r of m.rows) {
        put([
          r.cashNumber === null ? "–" : String(r.cashNumber),
          germanDay(r.day),
          r.text,
          categoryText(r),
          taxOf(r),
          r.inCents > 0 ? formatCents(r.inCents) : "",
          r.outCents > 0 ? formatCents(r.outCents) : "",
          formatCents(r.balanceCents),
          r.receipt === null ? "" : (r.receipt.number ?? "ja"),
        ]);
      }
      const sum = (pick: (r: CashBookRowView) => number): number => m.rows.reduce((s, r) => s + pick(r), 0);
      put(["", "", "Endbestand", "", "", formatCents(sum((r) => r.inCents)), formatCents(sum((r) => r.outCents)), formatCents(m.closingCents), ""], true);
      if (y + 50 > bottom) {
        doc.addPage();
        y = margin;
      }
      doc.moveTo(margin, y + 40).lineTo(margin + 240, y + 40).lineWidth(0.5).strokeColor("#000").stroke();
      doc.font("Helvetica").fontSize(8).fillColor("#000").text("Datum, Unterschrift", margin, y + 44, { width: 240, lineBreak: false });
    });

    const pages = doc.bufferedPageRange();
    for (let i = 0; i < pages.count; i++) {
      doc.switchToPage(pages.start + i);
      // Die Fusszeile liegt im unteren Rand: ohne Rand bricht pdfkit sonst auf eine neue Seite um.
      doc.page.margins.bottom = 0;
      doc.font("Helvetica").fontSize(7.5).fillColor("#555").text(`Erstellt am ${germanDay(berlinDateKey(now))}. Seite ${i + 1} von ${pages.count}`, margin, doc.page.height - margin - 6, { width, align: "right", lineBreak: false });
    }
    doc.end();
  });
}
