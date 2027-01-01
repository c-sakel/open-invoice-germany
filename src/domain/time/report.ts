/**
 * Stundennachweis für den Kunden (PDF/A-3b) und CSV-Export. Der Nachweis nennt Tag, Uhrzeit, Tätigkeit und Dauer, keine Beträge
 * und keine Stundensätze. Personen stehen nur darauf, wenn mehrere beteiligt waren. Die Ausgabe hängt nur von den Eingaben ab.
 */
import { dbInternal } from "@/lib/db";
import { berlinDateKey } from "@/lib/berlin-time";
import { createPdfDocument } from "@/lib/pdf/document";
import { concatPdfChunks } from "@/lib/pdf/marks";
import { NotFoundError, ValidationError } from "@/domain/errors";
import { col, csvTable } from "@/domain/export/csv-writer";
import { germanDay } from "@/domain/travel/calc";
import type { TimeFilter } from "@/schemas/time";
import { clockDuration, hoursMilli } from "./calc";
import { listTimes, type NamedTimeRow, type TimeScope, type TimeState } from "./entries";

export interface TimeReportData {
  customer: { name: string; lines: string[] };
  /** Nur wenn alle Zeiten zu einem Projekt gehören. */
  project: string | null;
  issuer: { name: string; line: string };
  rows: readonly Pick<NamedTimeRow, "day" | "startTime" | "endTime" | "minutes" | "activity" | "billable" | "personName">[];
  createdAt: Date;
}

export function renderTimeReportPdf(data: TimeReportData, options: { compress?: boolean } = {}): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const margin = 57;
    const doc = createPdfDocument({
      size: "A4",
      margins: { top: margin, bottom: margin, left: margin, right: margin },
      compress: options.compress ?? true,
      pdfa: true,
      info: { Title: "Stundennachweis", Author: data.issuer.name, Subject: `Stundennachweis ${data.customer.name}`, CreationDate: data.createdAt, ModDate: data.createdAt },
    });
    const chunks: Buffer[] = [];
    doc.on("data", (c: Buffer) => chunks.push(c));
    doc.on("end", () => resolve(concatPdfChunks(chunks)));
    doc.on("error", reject);

    const width = doc.page.width - 2 * margin;
    const bottom = doc.page.height - margin;
    const people = new Set(data.rows.map((r) => r.personName)).size > 1;
    const clocks = data.rows.some((r) => r.startTime !== null);
    const dayWidth = 62;
    const clockWidth = clocks ? 76 : 0;
    const personWidth = people ? 80 : 0;
    const sumWidth = 50;
    const textX = margin + dayWidth + clockWidth + personWidth;
    const textWidth = width - dayWidth - clockWidth - personWidth - sumWidth - 10;
    const days = data.rows.map((r) => r.day);
    const [first, last] = [days[0]!, days.at(-1)!];

    doc.font("Helvetica").fontSize(9).fillColor("#555").text(`${data.issuer.name}, ${data.issuer.line}`, margin, margin, { width });
    doc.moveDown(1);
    doc.font("Helvetica-Bold").fontSize(22).fillColor("#000").text("Stundennachweis", { width });
    doc.moveDown(0.5);
    doc.font("Helvetica").fontSize(10).text([data.customer.name, ...data.customer.lines].join("\n"), { width });
    doc.moveDown(0.6);
    doc.text([...(data.project === null ? [] : [`Projekt: ${data.project}`]), `Zeitraum: ${first === last ? germanDay(first) : `${germanDay(first)} bis ${germanDay(last)}`}`].join("\n"), { width });
    doc.moveDown(1);

    const head = (): void => {
      const y = doc.y;
      doc.font("Helvetica-Bold").fontSize(9);
      doc.text("Tag", margin, y, { width: dayWidth });
      if (clocks) doc.text("Uhrzeit", margin + dayWidth, y, { width: clockWidth });
      if (people) doc.text("Person", margin + dayWidth + clockWidth, y, { width: personWidth - 6 });
      doc.text("Tätigkeit", textX, y, { width: textWidth });
      doc.text("Stunden", margin + width - sumWidth, y, { width: sumWidth, align: "right" });
      doc.y = y + 14;
      doc.moveTo(margin, doc.y).lineTo(margin + width, doc.y).lineWidth(0.8).strokeColor("#000").stroke();
      doc.y += 6;
      doc.font("Helvetica").fontSize(9.5);
    };
    head();
    for (const r of data.rows) {
      const text = r.billable ? r.activity : `${r.activity} (ohne Berechnung)`;
      const height = Math.max(doc.heightOfString(text, { width: textWidth }), people ? doc.heightOfString(r.personName, { width: personWidth - 6 }) : 0);
      if (doc.y + height > bottom) {
        doc.addPage();
        head();
      }
      const y = doc.y;
      doc.text(germanDay(r.day), margin, y, { width: dayWidth });
      if (r.startTime !== null && r.endTime !== null) doc.text(`${r.startTime} – ${r.endTime}`, margin + dayWidth, y, { width: clockWidth });
      if (people) doc.text(r.personName, margin + dayWidth + clockWidth, y, { width: personWidth - 6 });
      doc.text(text, textX, y, { width: textWidth });
      doc.text(clockDuration(r.minutes), margin + width - sumWidth, y, { width: sumWidth, align: "right" });
      doc.y = y + height + 5;
      doc.moveTo(margin, doc.y).lineTo(margin + width, doc.y).lineWidth(0.4).strokeColor("#ccc").stroke();
      doc.y += 5;
    }

    const sum = (billable: boolean): number => data.rows.reduce((s, r) => s + (r.billable === billable ? r.minutes : 0), 0);
    const [charged, free] = [sum(true), sum(false)];
    if (doc.y + 130 > bottom) doc.addPage();
    const total = (label: string, minutes: number): void => {
      const y = doc.y + 4;
      doc.font("Helvetica-Bold").fontSize(11).text(label, margin, y, { width: width - 120 });
      doc.text(`${clockDuration(minutes)} Std.`, margin + width - 110, y, { width: 110, align: "right" });
      doc.y = y + 16;
    };
    if (charged > 0 && free > 0) {
      total("Berechnete Stunden", charged);
      total("Ohne Berechnung", free);
    }
    total("Summe", charged + free);
    doc.moveDown(3.5);
    const lineY = doc.y;
    const half = (width - 30) / 2;
    for (const [x, label] of [[margin, "Ort, Datum"], [margin + half + 30, "Unterschrift Kunde"]] as const) {
      doc.moveTo(x, lineY).lineTo(x + half, lineY).lineWidth(0.5).strokeColor("#000").stroke();
      doc.font("Helvetica").fontSize(9).text(label, x, lineY + 4, { width: half });
    }
    doc.end();
  });
}

export interface ReportFile {
  pdf: Buffer;
  filename: string;
}
/** Kennung, unter der ein Nachweis automatisch an einen Entwurf gehängt wird. */
export const REPORT_ACTOR = "Stundennachweis";

/** Nachweis für genau einen Kunden; `invoiceId` nimmt die Zeiten dieser Rechnung. */
export async function timeReportPdf(orgId: string, scope: TimeScope, now: Date = new Date()): Promise<ReportFile> {
  const { rows } = await listTimes(orgId, scope, { order: "asc" });
  const first = rows[0];
  if (!first) throw new NotFoundError("Für diese Auswahl gibt es keine Zeiten.");
  if (rows.some((r) => r.customerId !== first.customerId)) throw new ValidationError("Ein Nachweis gilt für einen Kunden. Bitte erst einen Kunden oder ein Projekt wählen.");
  const [org, customer, project] = await Promise.all([
    dbInternal.organization.findUniqueOrThrow({ where: { id: orgId }, select: { legalName: true, addressLine1: true, postalCode: true, city: true } }),
    dbInternal.customer.findFirstOrThrow({ where: { id: first.customerId, orgId }, select: { name: true, addressLine1: true, postalCode: true, city: true } }),
    first.projectId !== null && rows.every((r) => r.projectId === first.projectId) ? dbInternal.project.findFirst({ where: { id: first.projectId, orgId }, select: { name: true } }) : null,
  ]);
  const place = (v: { addressLine1: string | null; postalCode: string | null; city: string | null }): string[] => [v.addressLine1 ?? "", `${v.postalCode ?? ""} ${v.city ?? ""}`.trim()].filter((l) => l !== "");
  const pdf = await renderTimeReportPdf({
    customer: { name: customer.name, lines: place(customer) }, project: project?.name ?? null, issuer: { name: org.legalName, line: place(org).join(", ") }, rows, createdAt: now,
  });
  return { pdf, filename: `Stundennachweis-${first.day}-${rows.at(-1)!.day}.pdf` };
}

const STATE_TEXT: Record<TimeState, string> = { OPEN: "offen", NOT_BILLABLE: "wird nicht berechnet", DRAFT: "auf Entwurf", BILLED: "berechnet", CANCELLED: "Rechnung storniert" };

export async function timesCsv(orgId: string, filter: TimeFilter): Promise<string> {
  const { rows } = await listTimes(orgId, filter, { order: "asc" });
  return csvTable<NamedTimeRow>(
    [
      col("Tag", "text", (r) => germanDay(r.day)),
      col("Start", "text", (r) => r.startTime),
      col("Ende", "text", (r) => r.endTime),
      col("Dauer", "text", (r) => clockDuration(r.minutes)),
      col("Stunden", "milli", (r) => hoursMilli(r.minutes)),
      col("Kunde", "text", (r) => r.customerName),
      col("Projekt", "text", (r) => r.projectName),
      col("Tätigkeit", "text", (r) => r.activity),
      col("Person", "text", (r) => r.personName),
      col("Stundensatz", "cents", (r) => r.rateCents),
      col("Betrag netto", "cents", (r) => r.amountCents),
      col("Stand", "text", (r) => STATE_TEXT[r.state]),
      col("Rechnung", "text", (r) => r.invoiceNumber),
    ],
    rows,
  );
}

/** Dateiname mit Zeitraum, für CSV. */
export const timesCsvName = (f: TimeFilter, now: Date = new Date()): string => `zeiten-${f.from ?? "alle"}-${f.to ?? berlinDateKey(now)}.csv`;
