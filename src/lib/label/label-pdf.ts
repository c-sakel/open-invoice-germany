/** Zeichnet Etikettenseiten (Elemente in mm) mit pdfkit in Originalgroesse; Codes als Vektor, nicht als Bild. */
import { concatPdfChunks, MM_TO_PT, mm } from "@/lib/pdf/marks";
import { createPdfDocument } from "@/lib/pdf/document";
import type { LabelMark, Measure } from "./label-layout";

export interface LabelPage {
  w: number;
  h: number;
  marks: LabelMark[];
}

const NO_MARGIN = { top: 0, bottom: 0, left: 0, right: 0 };
const font = (bold: boolean) => (bold ? "Helvetica-Bold" : "Helvetica");

/** Misst Text mit derselben eingebetteten Schrift, die das PDF verwendet. */
export function labelMeasure(): Measure {
  const doc = createPdfDocument({ size: [100, 100], margins: NO_MARGIN, pdfa: true });
  doc.on("data", () => {});
  return (text, sizeMm, bold) => doc.font(font(bold)).fontSize(mm(sizeMm)).widthOfString(text) / MM_TO_PT;
}

export async function renderLabelPdf(pages: readonly LabelPage[]): Promise<Buffer> {
  const [first] = pages;
  const doc = createPdfDocument({ size: [mm(first.w), mm(first.h)], margins: NO_MARGIN, pdfa: true, info: { Title: "Etiketten" } });
  const chunks: Buffer[] = [];
  doc.on("data", (c: Buffer) => chunks.push(c));
  const done = new Promise<void>((resolve, reject) => {
    doc.on("end", resolve);
    doc.on("error", reject);
  });
  pages.forEach((page, i) => {
    if (i > 0) doc.addPage({ size: [mm(page.w), mm(page.h)], margins: NO_MARGIN });
    for (const m of page.marks) {
      if (m.kind === "area") {
        if (m.rects.length === 0) continue;
        for (let r = 0; r < m.rects.length; r += 4) doc.rect(mm(m.rects[r]), mm(m.rects[r + 1]), mm(m.rects[r + 2]), mm(m.rects[r + 3]));
        doc.fill("#000000");
      } else if (m.kind === "frame") {
        doc.lineWidth(mm(0.1)).rect(mm(m.x), mm(m.y), mm(m.w), mm(m.h)).stroke("#999999");
      } else {
        doc.font(font(m.bold)).fontSize(mm(m.size)).fillColor("#000000").text(m.text, mm(m.x), mm(m.y), { lineBreak: false, baseline: "alphabetic" });
      }
    }
  });
  doc.end();
  await done;
  return concatPdfChunks(chunks);
}
