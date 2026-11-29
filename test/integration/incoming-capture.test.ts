/**
 * Kameraaufnahme: mehrere JPEG-Seiten -> ein PDF-Original. Testjahr 2413, ARCHIVE_DIR im Tempverzeichnis.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import fs from "node:fs";
import { promises as fsp } from "node:fs";
import os from "node:os";
import path from "node:path";

const orgStore: { id: string | null } = vi.hoisted(() => ({ id: null }));
const userStore: { id: string | null } = vi.hoisted(() => ({ id: "tester" }));
vi.mock("@/lib/org", () => ({
  getActiveOrg: async () => {
    if (!orgStore.id) throw new Error("Test-Org noch nicht gesetzt.");
    return { id: orgStore.id };
  },
}));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("@/lib/auth/server", () => ({ getCurrentUserId: async () => userStore.id }));

import { dbInternal } from "@/lib/db";
import { resetRateLimits } from "@/lib/rate-limit";
import { archiveRoot } from "@/lib/archive/storage";
import { countPdfPages } from "@/lib/pdf/page-count";
import { receiveIncomingCapture } from "@/domain/incoming/capture";
import { CaptureError, IncomingDuplicateError } from "@/domain/incoming/errors";
import { POST as capturePost } from "@/app/api/incoming-invoices/capture/route";
import { craftJpeg } from "../helpers/jpeg-craft";

const NOW = new Date("2413-03-01T23:30:00.000Z"); // 02.03. Berliner Zeit
const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");
const jpeg = (tag: string, comps = 3) => craftJpeg({ components: comps, tag });
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGD4DwABBAEAHnOcQAAAAABJRU5ErkJggg==", "base64");

let tmp = "";
let prevDir: string | undefined;
let prevValidation: string | undefined;
let orgId = "";

beforeAll(async () => {
  tmp = await fsp.mkdtemp(path.join(os.tmpdir(), "incoming-capture-"));
  prevDir = process.env.ARCHIVE_DIR;
  process.env.ARCHIVE_DIR = tmp;
  prevValidation = process.env.INCOMING_VALIDATION;
  process.env.INCOMING_VALIDATION = "off";
  orgId = (await dbInternal.organization.create({ data: { legalName: "Eingang Foto GmbH", addressLine1: "Weg 1", postalCode: "12345", city: "Teststadt" }, select: { id: true } })).id;
  orgStore.id = orgId;
});
afterAll(async () => {
  orgStore.id = null;
  if (prevDir === undefined) delete process.env.ARCHIVE_DIR;
  else process.env.ARCHIVE_DIR = prevDir;
  if (prevValidation === undefined) delete process.env.INCOMING_VALIDATION;
  else process.env.INCOMING_VALIDATION = prevValidation;
  await fsp.rm(tmp, { recursive: true, force: true });
});
beforeEach(() => {
  resetRateLimits();
  userStore.id = "tester";
});

describe("Annahme", () => {
  it("2 Fotos: ein PDF-Beleg, Typ OTHER/RECEIPT, ChangeLog mit Seitenzahl und Hashes, Datei write-once", async () => {
    const a = jpeg("a");
    const b = jpeg("b", 1);
    const res = await receiveIncomingCapture(orgId, [a, b], { docType: "RECEIPT", actor: "tester", now: NOW });
    expect(res.kind).toBe("OTHER");
    const row = await dbInternal.incomingInvoice.findUniqueOrThrow({ where: { id: res.id } });
    expect(row.originalMime).toBe("application/pdf");
    expect(row.kind).toBe("OTHER");
    expect(row.docType).toBe("RECEIPT");
    expect(row.channel).toBe("UPLOAD");
    expect(row.originalFileName).toBe("foto-2413-03-02.pdf");
    const stored = fs.readFileSync(path.join(archiveRoot(), row.originalPath));
    expect(sha(stored)).toBe(row.originalSha256);
    expect(countPdfPages(stored)).toBe(2);
    expect(stored.indexOf(a)).toBeGreaterThan(0); // Bytes ohne EXIF/Anhang unveraendert
    const log = await dbInternal.changeLog.findFirstOrThrow({ where: { orgId, entity: "INCOMING_INVOICE", entityId: res.id } });
    const diff = JSON.parse(log.diffJson) as { capture: { pages: number; pageSha256: string[] }; docType: string };
    expect(diff.docType).toBe("RECEIPT");
    expect(diff.capture).toEqual({ pages: 2, pageSha256: [sha(a), sha(b)] });
    // Erneutes Lesen liefert dieselben Bytes (Hash = DB-Hash).
    expect(sha(fs.readFileSync(path.join(archiveRoot(), row.originalPath)))).toBe(row.originalSha256);
  });

  it("EXIF/GPS und Anhang im Foto landen nicht im archivierten Original", async () => {
    const dirty = craftJpeg({ tag: "exif-test", exif: true, comment: "kommentar-geheim", trailer: Buffer.from("angehaengte-daten") });
    const res = await receiveIncomingCapture(orgId, [dirty], { actor: "tester", now: NOW });
    const row = await dbInternal.incomingInvoice.findUniqueOrThrow({ where: { id: res.id } });
    const stored = fs.readFileSync(path.join(archiveRoot(), row.originalPath)).toString("latin1");
    for (const needle of ["GPSLatitude", "kommentar-geheim", "angehaengte-daten"]) expect(stored).not.toContain(needle);
  });

  it("gleiche Fotos zweimal -> Dublette", async () => {
    const pages = [jpeg("dup-1"), jpeg("dup-2")];
    await receiveIncomingCapture(orgId, pages, { docType: "OTHER", actor: "tester", now: NOW });
    await expect(receiveIncomingCapture(orgId, pages, { docType: "OTHER", actor: "tester", now: NOW })).rejects.toBeInstanceOf(IncomingDuplicateError);
  });

  it("21 Seiten -> TOO_MANY_PAGES, PNG-Seite -> NOT_JPEG, CMYK -> UNSUPPORTED_COLOR", async () => {
    const many = Array.from({ length: 21 }, (_, i) => jpeg(`m${i}`));
    await expect(receiveIncomingCapture(orgId, many, { actor: "tester", now: NOW })).rejects.toMatchObject({ code: "TOO_MANY_PAGES" });
    await expect(receiveIncomingCapture(orgId, [jpeg("x"), PNG], { actor: "tester", now: NOW })).rejects.toMatchObject({ code: "NOT_JPEG" });
    await expect(receiveIncomingCapture(orgId, [jpeg("c", 4)], { actor: "tester", now: NOW })).rejects.toMatchObject({ code: "UNSUPPORTED_COLOR" });
    await expect(receiveIncomingCapture(orgId, [], { actor: "tester", now: NOW })).rejects.toBeInstanceOf(CaptureError);
  });

  it("Seite zu gross -> PAGE_TOO_LARGE, Kante zu gross -> DIMENSION", async () => {
    const big = craftJpeg({ entropy: Buffer.alloc(4 * 1024 * 1024, 0x20) });
    await expect(receiveIncomingCapture(orgId, [big], { actor: "tester", now: NOW })).rejects.toMatchObject({ code: "PAGE_TOO_LARGE" });
    const wide = craftJpeg({ width: 10_001 });
    await expect(receiveIncomingCapture(orgId, [wide], { actor: "tester", now: NOW })).rejects.toMatchObject({ code: "DIMENSION" });
  });
});

async function multipart(parts: Buffer[], opts: { withLength?: boolean; headers?: Record<string, string>; docType?: string } = {}): Promise<Request> {
  const form = new FormData();
  for (const [i, p] of parts.entries()) form.append("page", new File([new Uint8Array(p)], `seite-${i + 1}.jpg`, { type: "image/jpeg" }));
  if (opts.docType !== undefined) form.set("docType", opts.docType);
  const probe = new Request("http://x/api/incoming-invoices/capture", { method: "POST", body: form });
  const buf = Buffer.from(await probe.arrayBuffer());
  const headers = new Headers({ "content-type": probe.headers.get("content-type") ?? "", ...(opts.headers ?? {}) });
  if (opts.withLength !== false) headers.set("content-length", String(buf.byteLength));
  return new Request("http://x/api/incoming-invoices/capture", { method: "POST", headers, body: buf });
}

describe("Route", () => {
  it("ohne Sitzung 401, fremder Origin 403, ohne Content-Length 411, falscher Typ 415, zu gross 413", async () => {
    userStore.id = null;
    expect((await capturePost(await multipart([jpeg("r1")]))).status).toBe(401);
    userStore.id = "tester";
    expect((await capturePost(await multipart([jpeg("r1")], { headers: { "sec-fetch-site": "cross-site" } }))).status).toBe(403);
    expect((await capturePost(await multipart([jpeg("r1")], { headers: { origin: "http://evil.example" } }))).status).toBe(403);
    expect((await capturePost(await multipart([jpeg("r1")], { withLength: false }))).status).toBe(411);
    expect((await capturePost(new Request("http://x/api/incoming-invoices/capture", { method: "POST", headers: { "content-type": "application/json", "content-length": "2" }, body: "{}" }))).status).toBe(415);
    const big = new Request("http://x/api/incoming-invoices/capture", { method: "POST", headers: { "content-type": "multipart/form-data; boundary=x", "content-length": String(16 * 1024 * 1024) }, body: "x" });
    expect((await capturePost(big)).status).toBe(413);
    expect((await capturePost(await multipart([]))).status).toBe(400);
    expect((await capturePost(await multipart([jpeg("r1")], { docType: "BOGUS" }))).status).toBe(400);
  });

  it("201 mit Beleg wie beim Upload, Dublette 409, PNG 422", async () => {
    const pages = [jpeg("route-1"), jpeg("route-2"), jpeg("route-3")];
    const res = await capturePost(await multipart(pages, { docType: "RECEIPT" }));
    expect(res.status).toBe(201);
    const body = (await res.json()) as { result: { id: string } };
    const row = await dbInternal.incomingInvoice.findUniqueOrThrow({ where: { id: body.result.id } });
    expect(row.docType).toBe("RECEIPT");
    expect(countPdfPages(fs.readFileSync(path.join(archiveRoot(), row.originalPath)))).toBe(3);
    const dup = await capturePost(await multipart(pages, { docType: "RECEIPT" }));
    expect(dup.status).toBe(409);
    expect(((await dup.json()) as { incomingInvoiceId: string }).incomingInvoiceId).toBe(body.result.id);
    const bad = await capturePost(await multipart([PNG]));
    expect(bad.status).toBe(422);
    expect(((await bad.json()) as { code: string }).code).toBe("NOT_JPEG");
  });
});
