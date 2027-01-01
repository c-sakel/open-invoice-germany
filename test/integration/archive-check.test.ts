/** Regelmaessige Pruefung aller archivierten Dateien gegen ihre Pruefsumme, in Haeppchen. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { strictDbGuards } from "../helpers/db-guard-bypass";
import { ARCHIVE_CHECK_INTERVAL_MS, archiveCheckStatus, runArchiveCheck } from "@/domain/audit/archive-check";
import { createDraftInvoice } from "@/domain/invoice/create";
import { finalizeInvoice } from "@/domain/invoice/finalize";
import { ensureOrgMasterdata } from "@/domain/masterdata/ensure";
import { archiveRoot, sha256Hex, writeArchiveFile } from "@/lib/archive/storage";
import { dbInternal } from "@/lib/db";
import type { CreateInvoiceInput } from "@/schemas";

const NOW = new Date("2472-03-01T10:00:00.000Z");
const later = (ms: number) => new Date(NOW.getTime() + ms);
let orgId = "";
let invoiceId = "";

const abs = (rel: string) => path.join(archiveRoot(), ...rel.split("/"));

async function put(rel: string, text: string): Promise<{ path: string; sha256: string }> {
  await writeArchiveFile(rel, Buffer.from(text));
  return { path: rel, sha256: sha256Hex(Buffer.from(text)) };
}

/** Je Quelle eine Datei (Rechnung zwei), ohne den Umweg ueber PDF-Erzeugung und Bankimport. */
async function seed(): Promise<Record<"pdf" | "xml" | "dunning" | "bank" | "datev" | "income", string>> {
  const dir = `test/${orgId}`;
  const [pdf, xml, dunning, bank, datev, income] = await Promise.all(["pdf", "xml", "dunning", "bank", "datev", "income"].map((n) => put(`${dir}/${n}`, `${n}-${orgId}`)));
  await dbInternal.archivedDocument.create({ data: { invoiceId, kind: "PDF", path: pdf!.path, sha256: pdf!.sha256, source: "OUTPUT" } });
  await dbInternal.archivedDocument.create({ data: { invoiceId, kind: "CII", path: xml!.path, sha256: xml!.sha256, source: "OUTPUT" } });
  await dbInternal.dunning.create({ data: { invoiceId, level: 1, pdfPath: dunning!.path, pdfSha256: dunning!.sha256 } });
  await dbInternal.bankStatementImport.create({ data: { orgId, fileSha256: bank!.sha256, fileName: "a.xml", format: "CAMT053", schemaVersion: "camt.053.001.08", entryCount: 0, importedCount: 0, duplicateCount: 0, skippedCount: 0, createdBy: "t", archiveJson: JSON.stringify([{ ...bank, size: 1 }]) } });
  await dbInternal.datevExport.create({ data: { orgId, mode: "PERIOD", fromMonth: "2472-01", toMonth: "2472-01", lineCount: 1, itemCount: 1, manualCount: 0, debtorCount: 0, sha256: datev!.sha256, archivePath: datev!.path, filesJson: "{}", settingsJson: "{}", createdBy: "t" } });
  return { pdf: pdf!.path, xml: xml!.path, dunning: dunning!.path, bank: bank!.path, datev: datev!.path, income: income!.path };
}

beforeEach(async () => {
  orgId = (await dbInternal.organization.create({ data: { legalName: "Archivpruefung GmbH", addressLine1: "Weg 1", postalCode: "12345", city: "Teststadt", vatId: "DE111111111", taxNumber: "33/123/45678" }, select: { id: true } })).id;
  await ensureOrgMasterdata(dbInternal, orgId);
  // Rechnungsnummern sind uebergreifend eindeutig: je Firma ein eigener Zusatz.
  await dbInternal.numberRange.create({ data: { orgId, docType: "INVOICE", prefix: `A${randomUUID().slice(0, 6)}-`, year: NOW.getUTCFullYear() } });
  const customerId = (await dbInternal.customer.create({ data: { orgId, name: "Kunde AG", addressLine1: "Platz 2", postalCode: "20095", city: "Hamburg", type: "BUSINESS" } })).id;
  const draft = await createDraftInvoice(orgId, {
    customerId, type: "INVOICE", taxScheme: "REGULAR", currency: "EUR", documentDiscountPermille: 0, documentDiscountCents: 0, documentChargePermille: 0, documentChargeCents: 0,
    issueDate: NOW, deliveryDate: NOW,
    lines: [{ description: "Beratung", quantityMilli: 1000, unit: "HUR", unitNetPriceCents: 10000, taxRate: 19, taxCategory: "S", discountPermille: 0, discountCents: 0 }],
  } as CreateInvoiceInput, { now: NOW });
  invoiceId = (await finalizeInvoice(draft.id, { now: NOW })).id;
});

describe("Archivpruefung", () => {
  it("prueft alle Quellen, laeuft woechentlich und haelt das Ergebnis unveraenderlich fest", async () => {
    await seed();
    expect(await archiveCheckStatus(orgId)).toEqual({ checkedAt: null, files: 0, problems: 0, complete: false });
    expect(await runArchiveCheck(orgId, { now: NOW })).toEqual({ ran: true, slice: 5, files: 5, problems: 0, complete: true });
    expect(await archiveCheckStatus(orgId)).toEqual({ checkedAt: NOW, files: 5, problems: 0, complete: true });
    expect(await runArchiveCheck(orgId, { now: later(ARCHIVE_CHECK_INTERVAL_MS - 1) })).toMatchObject({ ran: false, slice: 0 });
    expect(await runArchiveCheck(orgId, { now: later(ARCHIVE_CHECK_INTERVAL_MS) })).toMatchObject({ ran: true, complete: true });
    const runs = await dbInternal.archiveCheckRun.findMany({ where: { orgId } });
    expect(runs).toHaveLength(2);
    strictDbGuards(true);
    await expect(dbInternal.archiveCheckRun.update({ where: { id: runs[0]!.id }, data: { problems: 9 } })).rejects.toThrow();
    strictDbGuards(false);
    expect(await dbInternal.notification.count({ where: { orgId, type: "ARCHIVE_TAMPERED" } })).toBe(0);
  });

  it("fehlend, veraendert und nicht lesbar stehen einzeln im Ergebnis und loesen den Alarm aus", async () => {
    const f = await seed();
    fs.rmSync(abs(f.pdf));
    fs.appendFileSync(abs(f.bank), " ");
    fs.rmSync(abs(f.datev));
    fs.mkdirSync(abs(f.datev));
    const err = vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect(await runArchiveCheck(orgId, { now: NOW })).toMatchObject({ files: 5, problems: 3, complete: true });
    err.mockRestore();
    const run = await dbInternal.archiveCheckRun.findFirstOrThrow({ where: { orgId } });
    expect(JSON.parse(run.problemsJson)).toEqual([
      { source: "INVOICE", id: invoiceId, kind: "PDF", problem: "MISSING" },
      expect.objectContaining({ source: "BANK", kind: "KONTOAUSZUG", problem: "CHANGED" }),
      expect.objectContaining({ source: "DATEV", problem: "UNREADABLE" }),
    ]);
    const notes = await dbInternal.notification.findMany({ where: { orgId, type: "ARCHIVE_TAMPERED" }, orderBy: { createdAt: "asc" } });
    expect(notes.map((n) => n.title).sort()).toEqual(["Archivierter Beleg fehlt oder wurde verändert", "Prüfung des Belegarchivs: Abweichungen gefunden"]);
    expect(await archiveCheckStatus(orgId)).toMatchObject({ problems: 3, complete: true });
  });

  it("grosse Archive in Haeppchen: der naechste Lauf setzt fort, jede Datei zaehlt genau einmal", async () => {
    for (let i = 0; i < 120; i++) {
      const file = await put(`test/${orgId}/viele/${i}`, `${orgId}-${i}`);
      await dbInternal.bankStatementImport.create({ data: { orgId, fileSha256: file.sha256, fileName: "a.xml", format: "CAMT053", schemaVersion: "camt.053.001.08", entryCount: 0, importedCount: 0, duplicateCount: 0, skippedCount: 0, createdBy: "t", archiveJson: JSON.stringify([{ ...file, size: 1 }]) } });
    }
    fs.rmSync(abs(`test/${orgId}/viele/7`));
    const seen: number[] = [];
    let r = await runArchiveCheck(orgId, { now: NOW, maxFiles: 50 });
    seen.push(r.slice);
    for (let n = 1; !r.complete && n < 10; n++) {
      if (r.problems > 0) expect(await archiveCheckStatus(orgId)).toMatchObject({ checkedAt: null, problems: 1, complete: false });
      r = await runArchiveCheck(orgId, { now: later(n * 900_000), maxFiles: 50 });
      seen.push(r.slice);
    }
    expect(r).toMatchObject({ files: 120, problems: 1, complete: true });
    expect(seen).toEqual([50, 50, 20]);
    expect(await dbInternal.archiveCheckRun.count({ where: { orgId } })).toBe(1);
  });

  it("Archiv als Ganzes nicht erreichbar: eine Meldung statt vieler, danach laeuft derselbe Durchgang weiter", async () => {
    await seed();
    const real = process.env.ARCHIVE_DIR;
    process.env.ARCHIVE_DIR = path.join(os.tmpdir(), `gibt-es-nicht-${orgId}`);
    try {
      expect(await runArchiveCheck(orgId, { now: NOW })).toMatchObject({ files: 0, problems: 1, complete: false });
      expect(await runArchiveCheck(orgId, { now: later(900_000) })).toMatchObject({ files: 0, problems: 1, complete: false });
    } finally {
      process.env.ARCHIVE_DIR = real;
    }
    const notes = await dbInternal.notification.findMany({ where: { orgId, type: "ARCHIVE_TAMPERED" } });
    expect(notes.map((n) => n.title)).toEqual(["Belegarchiv nicht erreichbar"]);
    expect(await archiveCheckStatus(orgId)).toMatchObject({ problems: 1, complete: false });
    expect(await runArchiveCheck(orgId, { now: later(1_800_000) })).toMatchObject({ files: 5, problems: 0, complete: true });
    expect(await dbInternal.archiveCheckRun.count({ where: { orgId } })).toBe(1);
  });

  it("nur eigene Dateien: eine fremde Firma erscheint nicht im Ergebnis", async () => {
    const f = await seed();
    fs.rmSync(abs(f.pdf));
    const other = (await dbInternal.organization.create({ data: { legalName: "Andere GmbH", addressLine1: "Weg 1", postalCode: "12345", city: "Teststadt" }, select: { id: true } })).id;
    expect(await runArchiveCheck(other, { now: NOW })).toMatchObject({ files: 0, problems: 0, complete: true });
  });
});
