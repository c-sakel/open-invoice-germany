/**
 * Dateien im Pruefpaket neben den Rechnungen: Anhaenge zu Belegen, Mahnungen, Auftragsdateien fuer die Bank und die
 * Verfahrensdokumentation. Jede Datei wird gegen ihre gespeicherte Pruefsumme geprueft. Ein fehlender oder veraenderter Anhang
 * bricht das Paket nicht ab, er wird in der Abstimmung benannt; bei Belegen mit Archivpflicht bleibt es beim Abbruch.
 */
import { dbInternal } from "@/lib/db";
import { readFile } from "@/lib/attachments/storage";
import { sha256Hex } from "@/lib/archive/storage";
import { getArchivedDunningPdf } from "@/domain/dunning/archive";
import { formatDateTimeDe } from "./export-csv";
import type { Window } from "./export-format";
import type { PackageWriter } from "./package-writer";
import type { ProcedureDocFile } from "./procedure-docs";
import { paymentOrderFile } from "./tables/commerce";
import { paged, type TableDef } from "./tables/define";

export const ATTACHMENT_TABLE: TableDef = {
  file: "anhaenge.csv",
  name: "Anhaenge",
  description: "Dateien, die an Rechnungen, Angebote, Lieferscheine, Mahnungen und Abos angehaengt sind, im Ordner anhaenge/ (beleg_art INVOICE, QUOTE, DELIVERY_NOTE, DUNNING, RECURRING)",
  key: 1,
  columns: [
    { name: "anhang_id", type: "text" }, { name: "beleg_art", type: "text" }, { name: "belegnummer", type: "text" }, { name: "beleg_id", type: "text" }, { name: "dateiname", type: "text" }, { name: "mime", type: "text" },
    { name: "groesse", type: "int" }, { name: "sha256", type: "text" }, { name: "datei_im_export", type: "text" }, { name: "erfasst_von", type: "text" }, { name: "erfasst_am", type: "datetime" },
  ],
};

const EXTENSIONS: Record<string, string> = { "application/pdf": "pdf", "application/xml": "xml", "text/xml": "xml", "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "text/csv": "csv", "text/plain": "txt" };

interface Attachment {
  id: string;
  docType: string;
  docId: string;
  number: string | null;
  filename: string;
  mime: string;
  sizeBytes: number;
  sha256: string;
  storagePath: string;
  uploadedBy: string;
  createdAt: Date;
}

/** Anhaenge zu Belegen des Zeitraums. Anhaenge an Kontakten gehoeren zu keinem Beleg und bleiben draussen. */
export async function attachmentScope(orgId: string, window: Window): Promise<{ items: Attachment[]; bytes: number }> {
  const select = { id: true, number: true } as const;
  const items: Attachment[] = [];
  const pages = paged((p) =>
    dbInternal.documentAttachment.findMany({
      where: { orgId, docType: { not: "CUSTOMER" } }, orderBy: { id: "asc" }, ...p,
      select: { id: true, docType: true, docId: true, filename: true, mime: true, sizeBytes: true, sha256: true, storagePath: true, uploadedBy: true, createdAt: true },
    }),
  );
  for await (const page of pages) {
    const ids = (type: string) => page.filter((a) => a.docType === type).map((a) => a.docId);
    const scope = { orgId, number: { not: null }, issueDate: window };
    const [invoices, quotes, notes, dunnings, recurring] = await Promise.all([
      dbInternal.invoice.findMany({ where: { ...scope, status: { not: "DRAFT" }, id: { in: ids("INVOICE") } }, select }),
      dbInternal.quote.findMany({ where: { ...scope, id: { in: ids("QUOTE") } }, select }),
      dbInternal.deliveryNote.findMany({ where: { ...scope, id: { in: ids("DELIVERY_NOTE") } }, select }),
      dbInternal.dunning.findMany({ where: { id: { in: ids("DUNNING") }, invoice: { orgId }, sentAt: window }, select }),
      dbInternal.recurringInvoice.findMany({ where: { orgId, id: { in: ids("RECURRING") }, startDate: { lte: window.lte } }, select: { id: true, title: true } }),
    ]);
    const numbers = new Map<string, string | null>([...[...invoices, ...quotes, ...notes, ...dunnings].map((r) => [r.id, r.number] as const), ...recurring.map((r) => [r.id, r.title] as const)]);
    for (const a of page) if (numbers.has(a.docId)) items.push({ ...a, number: numbers.get(a.docId) ?? null });
  }
  return { items, bytes: items.reduce((s, a) => s + a.sizeBytes, 0) };
}

export async function writeAttachments(items: readonly Attachment[], pkg: PackageWriter): Promise<{ file: string; reason: string }[]> {
  const missing: { file: string; reason: string }[] = [];
  const written = new Set<string>();
  for (const a of items) {
    let rel: string | null = `anhaenge/${a.sha256}.${EXTENSIONS[a.mime] ?? "bin"}`;
    if (!written.has(rel)) {
      const bytes = await readFile(a.storagePath).catch(() => null);
      if (bytes === null || sha256Hex(bytes) !== a.sha256) {
        missing.push({ file: `Anhang ${a.filename} zu ${a.number ?? a.docId}`, reason: bytes === null ? "Die Datei ist nicht mehr lesbar" : "Die Datei stimmt nicht mehr mit ihrer Pruefsumme ueberein" });
        rel = null;
      } else {
        await pkg.addFile(rel, bytes);
        written.add(rel);
      }
    }
    await pkg.add(ATTACHMENT_TABLE.file, [a.id, a.docType, a.number, a.docId, a.filename, a.mime, a.sizeBytes, a.sha256, rel, a.uploadedBy, formatDateTimeDe(a.createdAt)]);
  }
  return missing;
}

export interface DunningRow {
  id: string;
  number: string | null;
}

/** Mahnung als PDF aus dem Archiv (archiviert bei Bedarf); liefert den Pfad im Paket. */
export async function writeDunningPdfs(orgId: string, dunnings: readonly DunningRow[], stemOf: (number: string, id: string) => string, pkg: PackageWriter): Promise<Map<string, string>> {
  const paths = new Map<string, string>();
  for (const m of dunnings) {
    const rel = `mahnungen/${stemOf(m.number ?? m.id, m.id)}.pdf`;
    await pkg.addFile(rel, await getArchivedDunningPdf(orgId, m.id));
    paths.set(m.id, rel);
  }
  return paths;
}

export async function writePaymentOrderFiles(orgId: string, window: Window, pkg: PackageWriter): Promise<void> {
  for await (const page of paged((p) => dbInternal.paymentOrder.findMany({ where: { orgId, createdAt: window }, orderBy: { id: "asc" }, ...p, select: { id: true, fileXml: true } }), 50)) {
    for (const o of page) await pkg.addFile(paymentOrderFile(o.id), Buffer.from(o.fileXml, "utf8"));
  }
}

export async function writeProcedureDocs(docs: readonly ProcedureDocFile[], pkg: PackageWriter): Promise<void> {
  const used = new Set<string>();
  for (const doc of docs) {
    const clean = doc.fileName.replace(/[^A-Za-z0-9._-]/g, "_");
    const name = used.has(clean.toLowerCase()) ? `v${doc.version}-${clean}` : clean;
    used.add(name.toLowerCase());
    await pkg.addFile(`verfahrensdokumentation/${name}`, await doc.read());
  }
}

