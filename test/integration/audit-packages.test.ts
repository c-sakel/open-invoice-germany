/** Pruefpakete im Hintergrund: Ablauf, ein Lauf je Firma, Frist, abgebrochene Laeufe, Ausgabe nur an die eigene Firma. Testjahr 2473. */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { dbInternal } from "@/lib/db";

vi.mock("@/domain/audit/export", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/domain/audit/export")>();
  return { ...real, writeAuditExportFile: vi.fn(real.writeAuditExportFile) };
});

import { AuditExportTooLargeError, writeAuditExportFile } from "@/domain/audit/export";
import { PACKAGE_KEEP_DAYS, PACKAGE_STALE_MS, cleanupAuditPackages, listAuditPackages, openAuditPackage, removeAuditPackageFile, startAuditPackage } from "@/domain/audit/packages";
import { bookSale19, invoiceBooked, mkReportOrg, type ReportTestOrg } from "../helpers/accounting-report";

const Y = 2473;
const range = { from: `${Y}-01-01`, to: `${Y}-12-31` };
const DAY = 86_400_000;
let org: ReportTestOrg;
let dir: string;
const env = { archive: process.env.ARCHIVE_DIR, files: process.env.ATTACHMENTS_DIR };
const files = () => (existsSync(path.join(dir, "anhaenge", "pruefpakete")) ? readdirSync(path.join(dir, "anhaenge", "pruefpakete")) : []);

beforeAll(async () => {
  dir = mkdtempSync(path.join(os.tmpdir(), "oig-pakete-"));
  process.env.ARCHIVE_DIR = path.join(dir, "archiv");
  process.env.ATTACHMENTS_DIR = path.join(dir, "anhaenge");
  org = await mkReportOrg({ year: Y, now: new Date(Date.UTC(Y, 5, 1, 8)), name: "Paketlauf GmbH" });
  await invoiceBooked(org, `${Y}-03-10`, 10_000, 19);
  await bookSale19(org, `${Y}-04-02`, 5_000);
});
afterAll(() => {
  process.env.ARCHIVE_DIR = env.archive;
  process.env.ATTACHMENTS_DIR = env.files;
  rmSync(dir, { recursive: true, force: true });
});
beforeEach(() => {
  vi.mocked(writeAuditExportFile).mockClear();
});

describe("Prüfpaket im Hintergrund", () => {
  it("läuft durch, meldet Fortschritt, liegt mit Prüfsumme bereit und steht im Änderungsprotokoll", async () => {
    const steps: string[] = [];
    const real = vi.mocked(writeAuditExportFile).getMockImplementation()!;
    vi.mocked(writeAuditExportFile).mockImplementationOnce((o, r, f, origin, opts) => real(o, r, f, origin, { ...opts, onProgress: async (p) => { steps.push(p.step); await opts?.onProgress?.(p); } }));
    const { id, finished } = await startAuditPackage(org.orgId, range, "chef");
    expect((await listAuditPackages(org.orgId))[0]).toMatchObject({ id, status: "RUNNING", availableUntil: null });
    // Solange einer laeuft, startet kein zweiter.
    await expect(startAuditPackage(org.orgId, range, "chef")).rejects.toThrow("gerade schon");
    await finished;
    const [pack] = await listAuditPackages(org.orgId);
    expect(pack).toMatchObject({ id, status: "READY", from: range.from, to: range.to, invoices: 1, error: null, step: null });
    expect(steps).toContain("Buchungen");
    expect(files()).toEqual([`${id}.zip`]);

    const { stream, size, fileName } = await openAuditPackage(org.orgId, id);
    const hash = createHash("sha256");
    let bytes = 0;
    for await (const c of stream) { hash.update(c as Buffer); bytes += (c as Buffer).length; }
    expect([bytes, hash.digest("hex"), fileName]).toEqual([size, pack!.sha256, `pruefpaket-${Y}-01-01-${Y}-12-31.zip`]);
    const log = await dbInternal.changeLog.findFirstOrThrow({ where: { orgId: org.orgId, entity: "AUDIT_EXPORT", entityId: id } });
    expect([log.action, log.actor, JSON.parse(log.diffJson)]).toEqual(["EXPORT", "chef", expect.objectContaining({ from: range.from, to: range.to, sha256: pack!.sha256, channel: "UI" })]);
  });

  it("eine andere Firma kommt nicht an die Datei", async () => {
    const [pack] = await listAuditPackages(org.orgId);
    await expect(openAuditPackage("andere-firma", pack!.id)).rejects.toThrow("gibt es nicht");
    await expect(removeAuditPackageFile("andere-firma", pack!.id)).rejects.toThrow();
    await expect(openAuditPackage(org.orgId, "../../geheim")).rejects.toThrow("gibt es nicht");
    expect(await listAuditPackages("andere-firma")).toEqual([]);
  });

  it("nach der Frist geht die Datei, der Nachweis bleibt", async () => {
    const [pack] = await listAuditPackages(org.orgId);
    const end = Date.parse(pack!.availableUntil!);
    expect(Math.round((end - Date.parse(pack!.finishedAt!)) / DAY)).toBe(PACKAGE_KEEP_DAYS);
    expect(await cleanupAuditPackages(new Date(end - 1))).toBe(0);
    expect(await cleanupAuditPackages(new Date(end))).toBe(1);
    expect(files()).toEqual([]);
    expect((await listAuditPackages(org.orgId))[0]).toMatchObject({ id: pack!.id, sha256: pack!.sha256, availableUntil: null });
    await expect(openAuditPackage(org.orgId, pack!.id)).rejects.toThrow("gibt es nicht mehr");
  });

  it("Datei vorzeitig entfernen", async () => {
    const { id, finished } = await startAuditPackage(org.orgId, range, "chef");
    await finished;
    await removeAuditPackageFile(org.orgId, id);
    expect(files()).toEqual([]);
    await expect(removeAuditPackageFile(org.orgId, id)).rejects.toThrow("schon entfernt");
  });

  it("Fehler: bekannter Grund steht da, unbekannter bleibt im Protokoll des Servers, Reste werden entfernt", async () => {
    const fail = async (e: Error) => {
      vi.mocked(writeAuditExportFile).mockRejectedValueOnce(e);
      await (await startAuditPackage(org.orgId, range, "chef")).finished;
      return (await listAuditPackages(org.orgId))[0]!;
    };
    expect(await fail(new AuditExportTooLargeError(30_000, 20_000))).toMatchObject({ status: "FAILED", error: expect.stringContaining("Zeitraum verkleinern") });
    const silent = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const unknown = await fail(new Error("SQLITE /geheimer/pfad"));
    expect(unknown.error).not.toContain("geheimer");
    expect(silent).toHaveBeenCalled();
    silent.mockRestore();
    expect(files()).toEqual([]);
  });

  it("ein Lauf ohne Lebenszeichen gilt als abgebrochen und blockiert keinen neuen", async () => {
    const old = new Date(Date.now() - PACKAGE_STALE_MS - 1_000);
    const row = await dbInternal.auditExportPackage.create({ data: { orgId: org.orgId, fromDay: range.from, toDay: range.to, status: "RUNNING", createdBy: "chef", heartbeatAt: old } });
    const { finished } = await startAuditPackage(org.orgId, range, "chef");
    await finished;
    expect((await listAuditPackages(org.orgId)).find((p) => p.id === row.id)).toMatchObject({ status: "FAILED", error: expect.stringContaining("unterbrochen") });
  });

  it("mehr als drei Jahre oder verdrehte Tage werden abgewiesen", async () => {
    await expect(startAuditPackage(org.orgId, { from: `${Y - 4}-01-01`, to: `${Y}-12-31` }, "chef")).rejects.toThrow();
    await expect(startAuditPackage(org.orgId, { from: `${Y}-12-31`, to: `${Y}-01-01` }, "chef")).rejects.toThrow();
  });
});
