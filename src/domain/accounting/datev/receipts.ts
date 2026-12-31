/**
 * Belegpaket zu einem Stapel aus dem Journal: Eingangsbelege im Original und Ausgangsrechnungen als PDF, dazu `document.xml`
 * (DATEV XML-Schnittstelle online, Namensraum `bedi/tps/document/v06.0`), die jeder Datei eine GUID gibt. Dieselbe GUID steht
 * im Feld Beleglink des Stapels (`BEDI "<GUID>"`). Die Kanzlei liest das Paket vor dem Stapel ein.
 *
 * Die GUID folgt fest aus Art und Id des Belegs, nichts davon wird gespeichert; das Paket entsteht bei jedem Abruf aus dem
 * Archiv. Fehlt eine Datei oder ist sie verändert, nennt `fehlende-belege.csv` sie.
 */
import { createHash } from "node:crypto";
import { dbInternal } from "@/lib/db";
import { berlinDateKey } from "@/lib/berlin-time";
import { chunkIds } from "@/lib/id-filter";
import { cleanExportText } from "@/lib/formula-guard";
import { readArchiveFile, sha256Hex } from "@/lib/archive/storage";
import { col, csvTable, CSV_BOM } from "@/domain/export/csv-writer";
import { DatevExportError } from "@/domain/export/datev/errors";
import { collectZip } from "@/domain/export/datev/plan";
import { parseManual } from "@/domain/incoming/update";
import { getArchivedInvoiceFile } from "@/domain/invoice/archive-read";
import { ArchiveTamperedError } from "@/domain/errors";
import { xmlEscape } from "@/domain/audit/gdpdu/index-xml";
import { berlinDayOfIso } from "../incoming/read";

/** Obergrenze des Pakets im Speicher. */
export const RECEIPTS_MAX_BYTES = 400 * 1024 * 1024;

export function receiptGuid(kind: "INVOICE" | "INCOME" | "INCOMING", id: string): string {
  const h = createHash("sha256").update(`oig-beleg:${kind}:${id}`).digest("hex");
  // RFC 9562, Version 8 (eigene Bildung), Variante 10.
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-8${h.slice(13, 16)}-${((parseInt(h[16], 16) & 3) | 8).toString(16)}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

/** Belegnummer aus der Datei, sonst aus den Angaben von Hand. */
export const receiptNumber = (r: { number: string | null; manualJson: string | null } | null | undefined): string | null => (r ? (r.number ?? parseManual(r.manualJson)?.number ?? null) : null);

interface Receipt {
  guid: string;
  kind: "Rechnungsausgang" | "Rechnungseingang";
  number: string | null;
  partner: string;
  day: Date;
  extension: string;
  read(): Promise<Buffer | null>;
}

const safe = (s: string): string => s.normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/[^A-Za-z0-9_-]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 60);

async function receiptsOf(orgId: string, exportId: string): Promise<Receipt[]> {
  const items = await dbInternal.journalExportItem.findMany({
    where: { orgId, datevExportId: exportId, kind: "JOURNAL", journalEntry: { reversesEntryId: null } },
    select: { journalEntry: { select: { origin: true, originId: true, incomingBooked: { select: { id: true, number: true, manualJson: true, supplierName: true, issueDate: true, receivedAt: true, originalPath: true, originalSha256: true, originalFileName: true } } } } },
  });
  const out: Receipt[] = [];
  for (const { journalEntry: e } of items) {
    const i = e.incomingBooked;
    if (!i) continue;
    const m = parseManual(i.manualJson);
    out.push({
      guid: receiptGuid("INCOMING", i.id), kind: "Rechnungseingang", number: receiptNumber(i), partner: i.supplierName ?? m?.supplierName ?? "", day: i.issueDate ?? (m ? berlinDayOfIso(m.issueDate) : null) ?? i.receivedAt,
      extension: /\.([A-Za-z0-9]{2,5})$/.exec(i.originalPath)?.[1]?.toLowerCase() ?? /\.([A-Za-z0-9]{2,5})$/.exec(i.originalFileName)?.[1]?.toLowerCase() ?? "pdf",
      read: async () => {
        const b = await readArchiveFile(i.originalPath);
        return b !== null && sha256Hex(b) === i.originalSha256 ? b : null;
      },
    });
  }
  const invoiceIds = items.flatMap(({ journalEntry: e }) => (e.origin === "INVOICE" && e.originId !== null ? [e.originId] : []));
  for (const ids of chunkIds(invoiceIds)) {
    for (const v of await dbInternal.invoice.findMany({ where: { orgId, id: { in: ids } }, select: { id: true, number: true, issueDate: true, customer: { select: { name: true } } } })) {
      out.push({
        guid: receiptGuid("INVOICE", v.id), kind: "Rechnungsausgang", number: v.number, partner: v.customer.name, day: v.issueDate, extension: "pdf",
        read: async () => {
          try {
            return await getArchivedInvoiceFile(orgId, v.id, "PDF");
          } catch (err) {
            if (err instanceof ArchiveTamperedError) return null;
            throw err;
          }
        },
      });
    }
  }
  const incomeIds = items.flatMap(({ journalEntry: e }) => (e.origin === "INCOME" && e.originId !== null ? [e.originId] : []));
  for (const ids of chunkIds(incomeIds)) {
    for (const v of await dbInternal.externalIncome.findMany({ where: { orgId, id: { in: ids }, originalPath: { not: null } }, select: { id: true, number: true, issueDate: true, createdAt: true, buyerName: true, description: true, originalPath: true, originalSha256: true } })) {
      const path = v.originalPath!;
      out.push({
        guid: receiptGuid("INCOME", v.id), kind: "Rechnungsausgang", number: v.number, partner: v.buyerName ?? v.description ?? "", day: v.issueDate ?? v.createdAt, extension: /\.([A-Za-z0-9]{2,5})$/.exec(path)?.[1]?.toLowerCase() ?? "pdf",
        read: async () => {
          const b = await readArchiveFile(path);
          return b !== null && sha256Hex(b) === v.originalSha256 ? b : null;
        },
      });
    }
  }
  return out.sort((a, b) => a.day.getTime() - b.day.getTime() || (a.guid < b.guid ? -1 : 1));
}

function documentXml(files: readonly { r: Receipt; name: string }[], createdAt: Date): string {
  const doc = ({ r, name }: { r: Receipt; name: string }): string =>
    [
      `    <document guid="${r.guid}" processID="2">`,
      `      <keywords>${xmlEscape(cleanExportText([r.number, r.partner].filter(Boolean).join(" ")).slice(0, 255))}</keywords>`,
      `      <extension xsi:type="File" name="${xmlEscape(name)}"/>`,
      "      <repository>",
      `        <level id="1" name="Open Invoice Germany"/>`,
      `        <level id="2" name="${r.kind}"/>`,
      `        <level id="3" name="${berlinDateKey(r.day).slice(0, 7)}"/>`,
      "      </repository>",
      "    </document>",
    ].join("\n");
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<archive xmlns="http://xml.datev.de/bedi/tps/document/v06.0" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:schemaLocation="http://xml.datev.de/bedi/tps/document/v06.0 Document_v060.xsd" version="6.0" generatingSystem="Open Invoice Germany">',
    "  <header>",
    `    <date>${createdAt.toISOString().slice(0, 19)}</date>`,
    "  </header>",
    "  <content>",
    ...files.map(doc),
    "  </content>",
    "</archive>",
    "",
  ].join("\n");
}

/** ZIP mit den Belegen eines Stapels. Fremder oder unbekannter Export: NOT_FOUND. */
export async function buildReceiptPackage(orgId: string, exportId: string): Promise<{ bytes: Buffer; filename: string; count: number; missing: number }> {
  const run = await dbInternal.datevExport.findFirst({ where: { id: exportId, orgId, source: "JOURNAL" }, select: { id: true, toMonth: true, createdAt: true } });
  if (!run) throw new DatevExportError("NOT_FOUND", "Export nicht gefunden.");
  const files: { r: Receipt; name: string; data: Buffer }[] = [];
  const missing: Receipt[] = [];
  let size = 0;
  for (const r of await receiptsOf(orgId, exportId)) {
    const data = await r.read();
    if (data === null) {
      missing.push(r);
      continue;
    }
    size += data.length;
    if (size > RECEIPTS_MAX_BYTES) throw new DatevExportError("RECEIPTS_TOO_LARGE", "Das Belegpaket ist größer als 400 MB. Bitte die Belege einzeln oder über die Buchhaltungsübergabe der Eingangsbelege weitergeben.");
    // Belegnummer im Dateinamen: so findet die Kanzlei den Beleg auch ohne Beleglink. Der GUID-Teil hält Namen eindeutig.
    const name = [berlinDateKey(r.day), safe(r.number ?? "ohne-Nummer") || "ohne-Nummer", safe(r.partner), r.guid.slice(0, 8)].filter(Boolean).join("_");
    files.push({ r, name: `${name}.${r.extension}`, data });
  }
  if (files.length === 0 && missing.length === 0) throw new DatevExportError("NOTHING_TO_EXPORT", "Zu diesem Stapel gibt es keine Belege.");
  const entries = files.map(({ name, data }) => ({ name, data }));
  if (files.length > 0) entries.unshift({ name: "document.xml", data: Buffer.from(documentXml(files, run.createdAt), "utf8") });
  if (missing.length > 0) {
    const table = csvTable<Receipt>([col("Art", "text", (r) => r.kind), col("Belegnummer", "text", (r) => r.number), col("Partner", "text", (r) => r.partner), col("Belegdatum", "berlinDate", (r) => r.day), col("GUID", "text", (r) => r.guid)], missing);
    entries.push({ name: "fehlende-belege.csv", data: Buffer.from(CSV_BOM + table, "utf8") });
  }
  return { bytes: await collectZip(entries, run.createdAt), filename: `DATEV-Belege_${run.toMonth}_${run.id.slice(0, 8)}.zip`, count: files.length, missing: missing.length };
}
