/**
 * Eigenbeleg als PDF (PDF/A-3b, eingebettete Schrift wie alle Belege): Ersatzbeleg für einen Vorgang, zu dem kein
 * Originalbeleg vorliegt. Pflichtangaben: Datum des Vorgangs, Betrag, Empfänger, Grund des fehlenden Originalbelegs,
 * Verwendungszweck/Kategorie, Aussteller (Firma) und Ersteller mit Erstellungsdatum. Es steht nichts Internes darin
 * (keine Notizen, keine IBAN). Die Ausgabe hängt nur von den Eingaben ab (Zeitstempel = `createdAt`), gleiche Eingabe ergibt
 * dieselben Bytes.
 */
import { formatCents } from "@/lib/money";
import { berlinDateKey } from "@/lib/berlin-time";
import { createPdfDocument } from "@/lib/pdf/document";
import { concatPdfChunks } from "@/lib/pdf/marks";

/** Fester Hinweis auf dem Beleg. */
export const OWN_RECEIPT_NOTICE = "Ersatzbeleg – Originalbeleg nicht vorhanden";

export interface OwnReceiptPdfData {
  /** Kurzkennung des Belegs (aus dem Idempotenz-Schlüssel abgeleitet). */
  reference: string;
  /** Tag des Vorgangs `JJJJ-MM-TT`. */
  day: string;
  amountCents: number;
  payee: string;
  reason: string;
  categoryName: string;
  issuer: { name: string; addressLine1: string; postalCode: string; city: string };
  createdBy: string;
  createdAt: Date;
}

export interface OwnReceiptPdfOptions {
  /** Nur für Tests (Textextraktion); im Betrieb komprimiert. */
  compress?: boolean;
}

/** `JJJJ-MM-TT` -> `TT.MM.JJJJ`. */
function germanDay(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  return m ? `${m[3]}.${m[2]}.${m[1]}` : iso;
}

export function renderOwnReceiptPdf(data: OwnReceiptPdfData, options: OwnReceiptPdfOptions = {}): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const margin = 57;
    const doc = createPdfDocument({
      size: "A4",
      margins: { top: margin, bottom: margin, left: margin, right: margin },
      compress: options.compress ?? true,
      pdfa: true,
      info: { Title: "Eigenbeleg", Author: data.issuer.name, Subject: `Eigenbeleg ${data.reference}`, CreationDate: data.createdAt, ModDate: data.createdAt },
    });
    const chunks: Buffer[] = [];
    doc.on("data", (c: Buffer) => chunks.push(c));
    doc.on("end", () => resolve(concatPdfChunks(chunks)));
    doc.on("error", reject);

    const left = doc.page.margins.left;
    const width = doc.page.width - doc.page.margins.left - doc.page.margins.right;
    const labelWidth = 150;

    doc.font("Helvetica-Bold").fontSize(22).fillColor("#000").text("Eigenbeleg", left, doc.page.margins.top, { width });
    doc.moveDown(0.3);
    doc.font("Helvetica-Bold").fontSize(11).text(OWN_RECEIPT_NOTICE, { width });
    doc.moveDown(1.2);

    const row = (label: string, value: string): void => {
      const y = doc.y;
      doc.font("Helvetica-Bold").fontSize(10).text(label, left, y, { width: labelWidth });
      const labelBottom = doc.y;
      doc.font("Helvetica").fontSize(10).text(value, left + labelWidth, y, { width: width - labelWidth });
      doc.y = Math.max(labelBottom, doc.y) + 8;
      doc.x = left;
    };

    row("Beleg-Kennung", data.reference);
    row("Datum des Vorgangs", germanDay(data.day));
    row("Betrag (brutto)", formatCents(data.amountCents, "EUR", "de-DE"));
    row("Empfänger", data.payee);
    row("Kategorie", data.categoryName);
    row("Grund, warum kein Originalbeleg vorliegt", data.reason);
    doc.moveDown(0.8);

    const issuerLines = [data.issuer.name, data.issuer.addressLine1, `${data.issuer.postalCode} ${data.issuer.city}`.trim()].filter((l) => l !== "");
    row("Aussteller", issuerLines.join("\n"));
    row("Erstellt von", data.createdBy);
    row("Erstellt am", germanDay(berlinDateKey(data.createdAt)));

    doc.moveDown(2);
    doc.moveTo(left, doc.y).lineTo(left + 220, doc.y).lineWidth(0.5).strokeColor("#000").stroke();
    doc.moveDown(0.3);
    doc.font("Helvetica").fontSize(9).text("Ort, Datum, Unterschrift", left, doc.y, { width: 220 });

    doc.end();
  });
}
