/** Kontrollbericht als PDF (zum Ablegen und Vorzeigen) und als Tabelle (CSV). */
import { dbInternal } from "@/lib/db";
import { col, CSV_BOM, csvTable } from "@/domain/export/csv-writer";
import { createPdfDocument } from "@/lib/pdf/document";
import { concatPdfChunks } from "@/lib/pdf/marks";
import { actorNames } from "@/domain/audit/actor-names";
import { getControlReport, groupLabel, type ControlReportDetail, type ReportControl } from "./report";
import { reportTitle, STATE_TEXT } from "./state-text";

export interface ControlReportFile {
  name: string;
  mime: string;
  body: Buffer;
}

export function controlReportCsv(report: ControlReportDetail): string {
  return (
    CSV_BOM +
    csvTable<ReportControl>(
      [
        col("Bereich", "text", (r) => groupLabel(r.group)),
        col("Kontrolle", "text", (r) => r.title),
        col("Ergebnis", "text", (r) => STATE_TEXT[r.state]),
        col("Anzahl", "int", (r) => r.count),
        col("Beschreibung", "text", (r) => r.text),
        col("Einzelheiten", "text", (r) => r.details.join(", ")),
        col("Grundlage", "text", (r) => r.rz),
      ],
      report.rows,
    )
  );
}

const TIME = new Intl.DateTimeFormat("de-DE", { dateStyle: "medium", timeStyle: "short", timeZone: "Europe/Berlin" });
/** Zeitpunkt in deutscher Ortszeit. */
const at = (d: Date): string => `${TIME.format(d)} Uhr`;
/** Ueberschrift: der Monat, beim Zwischenstand sein Tag. */
const heading = (r: ControlReportDetail): string => `Kontrollbericht ${r.kind === "MONTHLY" ? reportTitle(r) : `vom ${TIME.format(r.createdAt).slice(0, 10)}`}`;

const COLOR: Readonly<Record<ReportControl["state"], string>> = { OK: "#1a7f45", HINT: "#9a5b00", ACTION: "#b3261e", UNKNOWN: "#555555" };

export function renderControlReportPdf(report: ControlReportDetail, company: string, name: (actor: string) => string, options: { compress?: boolean } = {}): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const margin = 48;
    const doc = createPdfDocument({
      size: "A4",
      margins: { top: margin, bottom: margin + 12, left: margin, right: margin },
      compress: options.compress ?? true,
      pdfa: true,
      info: { Title: heading(report), Author: company, CreationDate: report.createdAt, ModDate: report.createdAt },
    });
    const chunks: Buffer[] = [];
    doc.on("data", (c: Buffer) => chunks.push(c));
    doc.on("end", () => resolve(concatPdfChunks(chunks)));
    doc.on("error", reject);
    const width = doc.page.width - 2 * margin;
    const textWidth = width - 104;
    const bottom = doc.page.height - margin - 24;

    doc.font("Helvetica-Bold").fontSize(18).fillColor("#000").text(heading(report), { width });
    doc.font("Helvetica").fontSize(10).fillColor("#333").text(company, { width });
    doc.moveDown(0.6);
    doc.text(`Stand ${at(report.createdAt)}, erstellt von ${name(report.actor)}. ${report.controls} Kontrollen, davon ${report.actionCount} mit Handlungsbedarf und ${report.hintCount} mit Hinweis.`, { width });
    doc.moveDown(0.8);

    let group = "";
    for (const r of report.rows) {
      const body = [r.text, r.details.length > 0 ? r.details.join("; ") : "", r.rz].filter(Boolean);
      doc.font("Helvetica-Bold").fontSize(10);
      let need = doc.heightOfString(r.title, { width: textWidth }) + 12;
      doc.font("Helvetica").fontSize(9);
      for (const b of body) need += doc.heightOfString(b, { width: textWidth }) + 1;
      const newGroup = r.group !== group;
      if (doc.y + need + (newGroup ? 26 : 0) > bottom) doc.addPage();
      if (newGroup) {
        group = r.group;
        doc.moveDown(0.4);
        doc.font("Helvetica-Bold").fontSize(12).fillColor("#000").text(groupLabel(group), margin, doc.y, { width });
        doc.moveDown(0.3);
      }
      const top = doc.y;
      doc.font("Helvetica-Bold").fontSize(9).fillColor(COLOR[r.state]).text(STATE_TEXT[r.state], margin, top + 1, { width: 96 });
      doc.font("Helvetica-Bold").fontSize(10).fillColor("#000").text(r.title, margin + 104, top, { width: textWidth });
      doc.font("Helvetica").fontSize(9).fillColor("#222");
      for (const b of body) doc.fillColor(b === r.rz ? "#666" : "#222").text(b, margin + 104, doc.y + 1, { width: textWidth });
      const y = doc.y + 5;
      doc.moveTo(margin, y).lineTo(margin + width, y).lineWidth(0.5).strokeColor("#ccc").stroke();
      doc.y = y + 6;
    }

    const after = [
      ...report.acks.map((a) => `Gesehen am ${at(a.createdAt)} von ${name(a.actor)}${a.note ? `: ${a.note}` : "."}`),
      `Prüfsumme des Inhalts (SHA-256): ${report.contentSha256}. ${report.verified ? "Sie stimmt mit dem Änderungsprotokoll überein." : "Sie stimmt NICHT mit dem Änderungsprotokoll überein."}`,
    ];
    doc.font("Helvetica").fontSize(9).fillColor("#333");
    for (const line of after) {
      if (doc.y + doc.heightOfString(line, { width }) + 6 > bottom) doc.addPage();
      doc.text(line, margin, doc.y + 4, { width });
    }

    const pages = doc.bufferedPageRange();
    for (let i = 0; i < pages.count; i++) {
      doc.switchToPage(pages.start + i);
      doc.page.margins.bottom = 0;
      doc.font("Helvetica").fontSize(7.5).fillColor("#555").text(`Seite ${i + 1} von ${pages.count}`, margin, doc.page.height - margin - 4, { width, align: "right", lineBreak: false });
    }
    doc.end();
  });
}

export async function controlReportFile(orgId: string, id: string, format: "pdf" | "csv"): Promise<ControlReportFile> {
  const report = await getControlReport(orgId, id);
  const name = `kontrollbericht-${report.kind === "MONTHLY" ? report.periodKey : report.createdAt.toISOString().slice(0, 10)}`;
  if (format === "csv") return { name: `${name}.csv`, mime: "text/csv; charset=utf-8", body: Buffer.from(controlReportCsv(report), "utf8") };
  const [org, names] = await Promise.all([dbInternal.organization.findUniqueOrThrow({ where: { id: orgId }, select: { legalName: true } }), actorNames([report.actor, ...report.acks.map((a) => a.actor)])]);
  return { name: `${name}.pdf`, mime: "application/pdf", body: await renderControlReportPdf(report, org.legalName, names) };
}
