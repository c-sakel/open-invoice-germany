/**
 * Eigenbeleg fuer Fahrten und Reisen (PDF/A-3b wie der vorhandene Eigenbeleg): je Eintrag Zeitraum, Strecke bzw. Ort, Zweck
 * und Rechenweg, darunter Summe, Aussteller und Ersteller. Die Ausgabe haengt nur von den Eingaben ab.
 */
import { formatCents } from "@/lib/money";
import { berlinDateKey } from "@/lib/berlin-time";
import { createPdfDocument } from "@/lib/pdf/document";
import { concatPdfChunks } from "@/lib/pdf/marks";
import { germanDay } from "./calc";
import { mealsOf, mealText, travelPeriod, travelSteps, travelTitle, type TravelRow } from "./describe";

export interface TravelPdfData {
  reference: string;
  rows: readonly TravelRow[];
  totalCents: number;
  sourceNote: string;
  issuer: { name: string; addressLine1: string; postalCode: string; city: string };
  createdBy: string;
  createdAt: Date;
}

export function renderTravelPdf(data: TravelPdfData, options: { compress?: boolean } = {}): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const margin = 57;
    const doc = createPdfDocument({
      size: "A4",
      margins: { top: margin, bottom: margin, left: margin, right: margin },
      compress: options.compress ?? true,
      pdfa: true,
      info: { Title: "Eigenbeleg Reisekosten", Author: data.issuer.name, Subject: `Eigenbeleg ${data.reference}`, CreationDate: data.createdAt, ModDate: data.createdAt },
    });
    const chunks: Buffer[] = [];
    doc.on("data", (c: Buffer) => chunks.push(c));
    doc.on("end", () => resolve(concatPdfChunks(chunks)));
    doc.on("error", reject);

    const width = doc.page.width - 2 * margin;
    const amountWidth = 90;
    const textWidth = width - amountWidth - 12;
    const bottom = doc.page.height - margin;
    const eur = (c: number): string => formatCents(c, "EUR", "de-DE");

    doc.font("Helvetica-Bold").fontSize(22).fillColor("#000").text("Eigenbeleg Reisekosten", margin, margin, { width });
    doc.moveDown(0.3);
    doc.font("Helvetica").fontSize(10).text(`Beleg-Kennung ${data.reference}`, { width });
    doc.moveDown(1.2);

    for (const row of data.rows) {
      const meals = row.kind === "TRIP" ? mealText(mealsOf(row)) : "";
      const title = `${travelPeriod(row)}\n${travelTitle(row)}`;
      const details = [
        `Zweck: ${row.purpose}${row.customerName ? ` (Kunde: ${row.customerName})` : ""}`,
        `Berechnung: ${travelSteps(row).join(" + ").replace(/ \+ −/g, " −")}`,
        ...(meals ? [`Essen enthalten: ${meals}`] : []),
      ].join("\n");
      doc.font("Helvetica-Bold").fontSize(10);
      const titleHeight = doc.heightOfString(title, { width: textWidth });
      doc.font("Helvetica").fontSize(10);
      const height = titleHeight + 2 + doc.heightOfString(details, { width: textWidth });
      if (doc.y + height > bottom) doc.addPage();
      const y = doc.y;
      doc.font("Helvetica-Bold").text(eur(row.amountCents), margin + width - amountWidth, y, { width: amountWidth, align: "right" });
      doc.text(title, margin, y, { width: textWidth });
      doc.font("Helvetica").text(details, margin, y + titleHeight + 2, { width: textWidth });
      doc.y = y + height + 6;
      doc.moveTo(margin, doc.y).lineTo(margin + width, doc.y).lineWidth(0.5).strokeColor("#bbb").stroke();
      doc.y += 8;
    }

    const issuer = [data.issuer.name, data.issuer.addressLine1, `${data.issuer.postalCode} ${data.issuer.city}`.trim()].filter((l) => l !== "").join(", ");
    const foot = [
      `Pauschalen für den Unternehmer selbst nach ${data.sourceNote}${data.rows.some((r) => r.country) ? "; Auslandssätze von Hand eingetragen" : ""}. Bezahlt aus Privatmitteln, ohne Vorsteuer.`,
      `Aussteller: ${issuer}`,
      `Erstellt von ${data.createdBy} am ${germanDay(berlinDateKey(data.createdAt))}`,
    ].join("\n");
    if (doc.y + 150 > bottom) doc.addPage();
    const y = doc.y + 4;
    doc.font("Helvetica-Bold").fontSize(12).text("Summe", margin, y, { width: textWidth });
    doc.text(eur(data.totalCents), margin + width - amountWidth, y, { width: amountWidth, align: "right" });
    doc.moveDown(1.2);
    doc.font("Helvetica").fontSize(9).text(foot, margin, doc.y, { width, lineGap: 2 });
    doc.moveDown(3);
    doc.moveTo(margin, doc.y).lineTo(margin + 220, doc.y).lineWidth(0.5).strokeColor("#000").stroke();
    doc.moveDown(0.3);
    doc.fontSize(9).text("Ort, Datum, Unterschrift", margin, doc.y, { width: 220 });
    doc.end();
  });
}
