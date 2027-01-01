/** Zweites Archiv in einem S3-Speicher: einrichten, kopieren, nachsehen, zurueckholen, protokollieren. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { strictDbGuards } from "../helpers/db-guard-bypass";
import { FakeS3 } from "../helpers/fake-s3";
import { externalArchiveResult } from "@/domain/audit/controls/list/external-archive";
import { createDraftInvoice } from "@/domain/invoice/create";
import { finalizeInvoice } from "@/domain/invoice/finalize";
import { externalArchiveStatus, archiveView } from "@/domain/external-archive/status";
import { restoreMissing } from "@/domain/external-archive/restore";
import { runArchive } from "@/domain/external-archive/run";
import { findArchive, removeArchive, retryCopies, saveArchive, setArchivePaused } from "@/domain/external-archive/store";
import { ensureOrgMasterdata } from "@/domain/masterdata/ensure";
import { archiveRoot, sha256Hex, writeArchiveFile } from "@/lib/archive/storage";
import { dbInternal } from "@/lib/db";
import { S3Error } from "@/lib/s3/types";
import type { CreateInvoiceInput } from "@/schemas";

const DAY = 86_400_000;
const NOW = new Date("2027-03-01T10:00:00.000Z");
const later = (days: number) => new Date(NOW.getTime() + days * DAY);
const INPUT = { provider: "HETZNER", endpoint: "https://fsn1.example.test", region: "fsn1", bucket: "archiv", folder: "firma", lockMode: "COMPLIANCE", accessKey: "AKID", secretKey: "ganz-geheim", confirmed: true };
let s3: FakeS3;
let orgId = "";
let invoiceId = "";
let pdf = "";

const deps = () => ({ http: s3.http });
const abs = (rel: string) => path.join(archiveRoot(), ...rel.split("/"));
const save = (patch: object = {}) => saveArchive(orgId, { ...INPUT, ...patch }, "chef", NOW, deps());
const run = async (now = NOW) => runArchive(await findArchive(orgId), now, { deps: deps(), force: true });
const copies = (source?: string) => dbInternal.externalArchiveCopy.findMany({ where: { orgId, ...(source ? { source } : {}) }, orderBy: { id: "asc" } });

beforeEach(async () => {
  vi.stubEnv("AUTH_SECRET", "test-secret-fuer-das-zweite-archiv");
  s3 = new FakeS3();
  orgId = (await dbInternal.organization.create({ data: { legalName: "Zweitarchiv GmbH", addressLine1: "Weg 1", postalCode: "12345", city: "Teststadt", vatId: "DE111111111", taxNumber: "33/123/45678" }, select: { id: true } })).id;
  await ensureOrgMasterdata(dbInternal, orgId);
  await dbInternal.numberRange.create({ data: { orgId, docType: "INVOICE", prefix: `Z${randomUUID().slice(0, 6)}-`, year: 2027 } });
  const customerId = (await dbInternal.customer.create({ data: { orgId, name: "Kunde AG", addressLine1: "Platz 2", postalCode: "20095", city: "Hamburg", type: "BUSINESS" } })).id;
  const draft = await createDraftInvoice(orgId, {
    customerId, type: "INVOICE", taxScheme: "REGULAR", currency: "EUR", documentDiscountPermille: 0, documentDiscountCents: 0, documentChargePermille: 0, documentChargeCents: 0, issueDate: NOW, deliveryDate: NOW,
    lines: [{ description: "Beratung", quantityMilli: 1000, unit: "HUR", unitNetPriceCents: 10000, taxRate: 19, taxCategory: "S", discountPermille: 0, discountCents: 0 }],
  } as CreateInvoiceInput, { now: NOW });
  invoiceId = (await finalizeInvoice(draft.id, { now: NOW })).id;
  pdf = `test/${orgId}/RE 1 (ä).pdf`;
  await writeArchiveFile(pdf, Buffer.from(`pdf-${orgId}`));
  await dbInternal.archivedDocument.create({ data: { invoiceId, kind: "PDF", path: pdf, sha256: sha256Hex(Buffer.from(`pdf-${orgId}`)), source: "OUTPUT" } });
});

describe("Einrichten", () => {
  it("speichert erst nach bestandenem Test, Geheimnisse nur verschluesselt und nie im Protokoll", async () => {
    await save();
    const a = await findArchive(orgId);
    expect(a).toMatchObject({ status: "ACTIVE", bucket: "archiv", folder: "firma", lockMode: "COMPLIANCE", lastError: null });
    expect(a.secretsEnc).not.toContain("geheim");
    const log = await dbInternal.changeLog.findFirstOrThrow({ where: { orgId, entity: "EXTERNAL_ARCHIVE" } });
    expect(log).toMatchObject({ action: "CREATE", actor: "chef", entityId: a.id });
    expect(log.diffJson).toContain("COMPLIANCE");
    expect(log.diffJson).not.toMatch(/geheim|AKID/);
    expect(JSON.stringify(await archiveView(orgId))).not.toMatch(/geheim|AKID|secretsEnc/);
    // Testdatei einen Tag gesperrt, Loeschversuch abgelehnt.
    const [key] = s3.keys("verbindungstest");
    expect(s3.latest(key!)).toMatchObject({ mode: "COMPLIANCE", until: later(1) });
  });

  it.each([
    ["Bucket ohne Object Lock", { lockable: false }, {}, "LOCK_MISSING"],
    ["Speicher beachtet die Sperre nicht", { ignoresLock: true }, {}, "LOCK_MISSING"],
    ["falscher Zugang", {}, { accessKey: "FALSCH" }, "LOGIN_FAILED"],
    ["Bucket fehlt", {}, { bucket: "woanders" }, "BUCKET_MISSING"],
  ])("%s: nichts gespeichert", async (_n, store, patch, code) => {
    Object.assign(s3, store);
    await expect(save(patch)).rejects.toEqual(new S3Error(code as "LOCK_MISSING"));
    expect(await dbInternal.externalArchive.count({ where: { orgId } })).toBe(0);
  });

  it("neues AUTH_SECRET: der Zugang muss neu eingetragen werden, der Lauf sagt das", async () => {
    await save();
    vi.stubEnv("AUTH_SECRET", "ein-ganz-anderes-geheimnis-als-vorher");
    expect(await run()).toMatchObject({ error: "KEY_UNREADABLE", stored: 0 });
    expect((await archiveView(orgId))!.error).toContain("noch einmal");
  });

  it("streng nur mit Bestaetigung; ohne Loeschschutz geht auch ein einfacher Bucket", async () => {
    await expect(save({ confirmed: false })).rejects.toThrow();
    s3.lockable = false;
    await save({ lockMode: "NONE", confirmed: false });
    await run();
    expect((await copies("INVOICE"))[0]).toMatchObject({ status: "STORED", lockMode: "NONE", lockUntil: null, versionId: null });
    expect(externalArchiveResult((await externalArchiveStatus(orgId))!, NOW)).toMatchObject({ state: "HINT" });
  });

  it("anderer Ordner: alles neu dorthin, die alte Verbindung bleibt ohne Zugang als Nachweis", async () => {
    await save();
    await run();
    const old = await findArchive(orgId);
    expect(await save({ folder: "neu" })).toMatchObject({ replaced: true });
    expect(await dbInternal.externalArchive.findUniqueOrThrow({ where: { id: old.id } })).toMatchObject({ status: "REPLACED", secretsEnc: null });
    await run();
    expect(s3.keys("RE 1")).toEqual([`firma/archiv/${pdf}`, `neu/archiv/${pdf}`]);
    expect(await save({ folder: "neu", lockMode: "GOVERNANCE" })).toMatchObject({ replaced: false });
    await setArchivePaused(orgId, true, "chef");
    expect((await externalArchiveStatus(orgId))!.paused).toBe(true);
    await removeArchive(orgId, "chef");
    expect(await externalArchiveStatus(orgId)).toBeNull();
  });
});

describe("Schutz ändern", () => {
  it("strenger: alles wird noch einmal gesperrt abgelegt; lockerer: nur der Zugang aendert sich", async () => {
    await save({ lockMode: "NONE", confirmed: false });
    await run();
    const key = `firma/archiv/${pdf}`;
    expect(s3.latest(key).until).toBeNull();
    expect(await save()).toMatchObject({ replaced: true });
    await run();
    expect(s3.objects.get(key)).toHaveLength(2);
    expect(s3.latest(key).mode).toBe("COMPLIANCE");
    expect(await save({ lockMode: "GOVERNANCE" })).toMatchObject({ replaced: false });
  });
});

describe("Kopieren", () => {
  it("legt Rechnung, Protokoll und Verzeichnis gesperrt ab; ein zweiter Lauf kopiert nichts doppelt", async () => {
    await save();
    const r = await run();
    expect(r).toMatchObject({ failed: 0, open: 0, error: null });
    expect(s3.text(`firma/archiv/${pdf}`)).toBe(`pdf-${orgId}`);
    expect(s3.latest(`firma/archiv/${pdf}`)).toMatchObject({ mode: "COMPLIANCE", until: new Date("2035-12-31T23:00:00.000Z") });

    const [logKey] = s3.keys("aenderungsprotokoll");
    const [head, ...rows] = s3.text(logKey!).trimEnd().split("\n").map((l) => JSON.parse(l) as Record<string, unknown>);
    expect(head).toMatchObject({ format: "openinvoice-aenderungsprotokoll", version: 1, orgId });
    const logs = await dbInternal.changeLog.findMany({ where: { orgId }, orderBy: { id: "asc" } });
    expect(rows.map((x) => x.hash)).toEqual(logs.map((l) => l.hash));
    expect(s3.latest(logKey!).until).toEqual(new Date("2037-12-31T23:00:00.000Z"));
    expect(s3.text(s3.keys("verzeichnis")[0]!)).toContain(`"objectKey":"firma/archiv/${pdf}"`);

    const puts = s3.requests.filter((q) => q.method === "PUT").length;
    expect(await run()).toMatchObject({ planned: 0, stored: 0, error: null });
    expect(s3.requests.filter((q) => q.method === "PUT")).toHaveLength(puts);
    expect(externalArchiveResult((await externalArchiveStatus(orgId))!, NOW)).toMatchObject({ state: "OK" });
  });

  it("taeglich nur die neuen Protokolleintraege, lueckenlos und ohne Ueberschneidung", async () => {
    await save();
    await run();
    await setArchivePaused(orgId, true, "chef");
    await setArchivePaused(orgId, false, "chef");
    expect(await run()).toMatchObject({ planned: 0 });
    await run(later(1));
    const ranges = (await copies("CHANGE_LOG")).map((c) => [c.rangeFrom!, c.rangeTo!]);
    expect(ranges).toHaveLength(2);
    expect(ranges[1]![0]).toBeGreaterThan(ranges[0]![1]);
    expect(await dbInternal.changeLog.count({ where: { orgId, id: { gt: ranges[0]![1], lt: ranges[1]![0] } } })).toBe(0);
  });

  it("Anhaenge nur von ausgestellten Belegen", async () => {
    const draft = (await dbInternal.invoice.create({ data: { orgId, customerId: (await dbInternal.invoice.findUniqueOrThrow({ where: { id: invoiceId } })).customerId, type: "INVOICE", status: "DRAFT", issueDate: NOW, taxScheme: "REGULAR" } as never })).id;
    const { default: storage } = { default: await import("@/lib/attachments/storage") };
    for (const [docId, name] of [[invoiceId, "fertig"], [draft, "entwurf"]] as const) {
      const sha = sha256Hex(Buffer.from(name + orgId));
      const rel = `${orgId}/${sha}`;
      await storage.restoreFile(rel, Buffer.from(name + orgId));
      await dbInternal.documentAttachment.create({ data: { orgId, docType: "INVOICE", docId, filename: `${name}.pdf`, mime: "application/pdf", sizeBytes: 10, sha256: sha, storagePath: rel, uploadedBy: "t" } });
    }
    await save();
    await run();
    expect(await copies("ATTACHMENT")).toEqual([expect.objectContaining({ status: "STORED", kind: "INVOICE", sha256: sha256Hex(Buffer.from(`fertig${orgId}`)) })]);
  });

  it("veraenderte oder fehlende Datei wird nicht kopiert und gemeldet, die uebrigen schon", async () => {
    await save();
    fs.appendFileSync(abs(pdf), "x");
    expect(await run()).toMatchObject({ failed: 1, error: null });
    expect((await copies("INVOICE"))[0]).toMatchObject({ status: "FAILED", error: "LOCAL_CHANGED" });
    expect((await copies("CHANGE_LOG"))[0]).toMatchObject({ status: "STORED" });
    expect(externalArchiveResult((await externalArchiveStatus(orgId))!, NOW)).toMatchObject({ state: "ACTION", count: 1 });
    fs.writeFileSync(abs(pdf), `pdf-${orgId}`);
    expect(await retryCopies(orgId, "chef", NOW)).toBe(1);
    expect(await run()).toMatchObject({ stored: 1, failed: 0 });
  });

  it("Stoerung: nichts geht verloren, der naechste Lauf macht weiter; eine Datei haelt die anderen nicht auf", async () => {
    await save();
    s3.intercept = (q) => (q.method === "PUT" && q.path.includes("RE%201") ? { status: 503, headers: {}, body: Buffer.from("<Error><Code>SlowDown</Code></Error>") } : null);
    expect(await run()).toMatchObject({ error: "BUSY" });
    expect((await copies("INVOICE"))[0]).toMatchObject({ status: "PENDING", attempts: 1 });
    await run(later(0.01));
    expect((await copies()).filter((c) => c.status !== "STORED").map((c) => c.source)).toEqual(["INVOICE"]);
    expect(externalArchiveResult((await externalArchiveStatus(orgId))!, later(5))).toMatchObject({ state: "ACTION" });
    for (let i = 0; i < 8; i++) await run(later(0.02));
    expect((await copies("INVOICE"))[0]!.status).toBe("PENDING");
    s3.intercept = null;
    expect(await run(later(0.03))).toMatchObject({ error: null, open: 0 });
  });
});

describe("Nachsehen und zurueckholen", () => {
  it("findet geloeschte und veraenderte Kopien, haelt es fest und kopiert auf Wunsch neu", async () => {
    await save();
    await run();
    expect(await run(later(20))).toMatchObject({ checked: 0 });
    const key = `firma/archiv/${pdf}`;
    // Beim ersten Nachsehen wird jede Kopie ganz gelesen, danach nur noch jedes halbe Jahr.
    expect((await run(later(40))).checked).toBeGreaterThan(2);
    s3.latest(key).body = Buffer.from(`PDF-${orgId}`);
    expect(await run(later(80))).toMatchObject({ damaged: 0 });
    expect(await run(later(230))).toMatchObject({ damaged: 1 });
    expect((await copies("INVOICE"))[0]).toMatchObject({ status: "DAMAGED", error: "CHANGED" });
    expect(await dbInternal.changeLog.findFirst({ where: { orgId, entity: "EXTERNAL_ARCHIVE", action: "DAMAGED" } })).not.toBeNull();
    expect((await archiveView(orgId))!.problems).toHaveLength(1);
    await retryCopies(orgId, "chef");
    await run(later(231));
    expect(s3.objects.get(key)).toHaveLength(2);
    s3.objects.delete(key);
    expect(await run(later(270))).toMatchObject({ damaged: 1 });
    expect((await copies("INVOICE"))[0]).toMatchObject({ error: "NOT_FOUND" });
  });

  it("lehnt der Speicher alles ab, ist es der Zugang und nicht die Dateien", async () => {
    await save();
    await run();
    s3.intercept = () => ({ status: 403, headers: {}, body: Buffer.alloc(0) });
    expect(await run(later(40))).toMatchObject({ error: "RIGHTS_MISSING", damaged: 0 });
    expect((await copies()).filter((c) => c.status === "DAMAGED")).toEqual([]);
  });

  it("angehaltenes Jahr: die Sperre waechst mit und wird nie kuerzer", async () => {
    await save();
    await run();
    await dbInternal.retentionHold.create({ data: { orgId, year: 2027, active: true, reason: "Prüfung", actor: "chef", createdAt: NOW } });
    const in2036 = new Date("2036-02-01T10:00:00Z");
    await run(in2036);
    expect(s3.latest(`firma/archiv/${pdf}`).until).toEqual(new Date("2037-12-31T23:00:00.000Z"));
    expect((await copies("CHANGE_LOG"))[0]!.lockUntil).toEqual(new Date("2037-12-31T23:00:00.000Z"));
  });

  it("holt nur Fehlendes zurueck und prueft es", async () => {
    await save();
    await run();
    expect(await restoreMissing(orgId, "chef", NOW, deps())).toMatchObject({ missing: 0 });
    fs.rmSync(abs(pdf));
    expect(await restoreMissing(orgId, "chef", NOW, deps())).toEqual({ missing: 1, restored: 1, lost: 0, more: false });
    expect(fs.readFileSync(abs(pdf), "utf8")).toBe(`pdf-${orgId}`);
    fs.writeFileSync(abs(pdf), "verändert");
    expect(await restoreMissing(orgId, "chef", NOW, deps())).toMatchObject({ missing: 0 });
    fs.rmSync(abs(pdf));
    s3.latest(`firma/archiv/${pdf}`).body = Buffer.from("falsch");
    expect(await restoreMissing(orgId, "chef", NOW, deps())).toMatchObject({ restored: 0, lost: 1 });
    expect(fs.existsSync(abs(pdf))).toBe(false);
  });

  it("das Verzeichnis der Kopien laesst sich in der Datenbank nicht umschreiben", async () => {
    await save();
    await run();
    const c = (await copies("INVOICE"))[0]!;
    strictDbGuards(true);
    const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);
    await expect(dbInternal.externalArchiveCopy.update({ where: { id: c.id }, data: { sha256: "0".repeat(64) } })).rejects.toThrow();
    await expect(dbInternal.externalArchiveCopy.delete({ where: { id: c.id } })).rejects.toThrow();
    await expect(dbInternal.externalArchive.delete({ where: { id: c.archiveId } })).rejects.toThrow();
    await dbInternal.externalArchiveCopy.update({ where: { id: c.id }, data: { checkedAt: later(1) } });
    quiet.mockRestore();
    strictDbGuards(false);
  });
});
