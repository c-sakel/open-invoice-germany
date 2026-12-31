/**
 * Vorschau der Originaldatei eines Belegs (GET /api/incoming-invoices/{id}/preview): nur PDF, PNG, JPEG inline, Typ aus den
 * Magic Bytes, Hash-Prüfung, Organisation aus der Sitzung. Der Download-Weg bleibt immer ein Anhang.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import fs, { promises as fsp } from "node:fs";
import os from "node:os";
import path from "node:path";

const orgStore: { id: string | null } = vi.hoisted(() => ({ id: null }));
vi.mock("@/lib/org", () => ({
  getActiveOrg: async () => {
    if (!orgStore.id) throw new Error("Test-Org noch nicht gesetzt.");
    return { id: orgStore.id };
  },
}));

import { dbInternal } from "@/lib/db";
import { archiveRoot, sha256Hex } from "@/lib/archive/storage";
import { receiveIncomingInvoice } from "@/domain/incoming/receive";
import { GET as previewGet } from "@/app/api/incoming-invoices/[id]/preview/route";
import { GET as fileGet } from "@/app/api/incoming-invoices/[id]/file/route";
import { makePdf, tinyJpeg, tinyPng } from "../helpers/belege-pdf";

let tmp = "";
let prevDir: string | undefined;
let orgA = "";
let orgB = "";

async function mkOrg(name: string): Promise<string> {
  return (await dbInternal.organization.create({ data: { legalName: name, addressLine1: "Weg 1", postalCode: "12345", city: "Teststadt" }, select: { id: true } })).id;
}
const receive = async (bytes: Uint8Array, fileName: string) =>
  (await receiveIncomingInvoice(orgA, bytes, { fileName, channel: "UPLOAD", actor: "tester", now: new Date("2419-03-20T10:00:00.000Z") })).id;
const preview = (id: string) => previewGet(new Request(`http://x/api/incoming-invoices/${id}/preview`), { params: Promise.resolve({ id }) });

/** Ersetzt die archivierte Datei samt Prüfsumme (nur im Test): Inhalt passt dann nicht zum gespeicherten Typ. */
async function swapFile(id: string, bytes: Buffer, over: { mime?: string; keepHash?: boolean } = {}): Promise<void> {
  const row = await dbInternal.incomingInvoice.findUniqueOrThrow({ where: { id }, select: { originalPath: true } });
  const file = path.join(archiveRoot(), ...row.originalPath.split("/"));
  await fsp.chmod(file, 0o600);
  await fsp.writeFile(file, bytes);
  await dbInternal.incomingInvoice.update({
    where: { id },
    data: { ...(over.keepHash ? {} : { originalSha256: sha256Hex(bytes) }), ...(over.mime ? { originalMime: over.mime } : {}) },
  });
}

beforeAll(async () => {
  tmp = await fsp.mkdtemp(path.join(os.tmpdir(), "beleg-vorschau-"));
  prevDir = process.env.ARCHIVE_DIR;
  process.env.ARCHIVE_DIR = tmp;
  orgA = await mkOrg("Vorschau A GmbH");
  orgB = await mkOrg("Vorschau B GmbH");
});
afterAll(async () => {
  if (prevDir === undefined) delete process.env.ARCHIVE_DIR;
  else process.env.ARCHIVE_DIR = prevDir;
  await fsp.rm(tmp, { recursive: true, force: true });
});
beforeEach(() => {
  orgStore.id = orgA;
});

describe("Vorschau der Originaldatei", () => {
  it("PDF, PNG und JPEG kommen inline mit festem Typ und engen Kopfzeilen", async () => {
    const pdf = Buffer.from(await makePdf((d) => d.text("Vorschau PDF")));
    for (const [bytes, name, mime] of [
      [pdf, "rechnung ü.pdf", "application/pdf"],
      [tinyPng(), "bon.png", "image/png"],
      [tinyJpeg(3), "bon.jpg", "image/jpeg"],
    ] as const) {
      const res = await preview(await receive(bytes, name));
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toBe(mime);
      expect(res.headers.get("content-disposition")).toMatch(/^inline; filename="/);
      expect(res.headers.get("x-content-type-options")).toBe("nosniff");
      expect(res.headers.get("cache-control")).toBe("private, no-store");
      const csp = res.headers.get("content-security-policy") ?? "";
      expect(csp).toContain("default-src 'none'");
      expect(csp).toContain("frame-ancestors 'self'");
      expect(csp.includes("sandbox")).toBe(mime !== "application/pdf");
      expect(Buffer.from(await res.arrayBuffer()).equals(bytes)).toBe(true);
    }
  });

  it("fremde und unbekannte Id: gleiche Antwort 404 ohne Inhalt", async () => {
    const id = await receive(Buffer.from(await makePdf((d) => d.text("Nur Firma A"))), "a.pdf");
    orgStore.id = orgB;
    const foreign = await preview(id);
    const unknown = await preview("gibt-es-nicht");
    expect(foreign.status).toBe(404);
    expect(unknown.status).toBe(404);
    expect(await foreign.text()).toBe(await unknown.text());
    expect(foreign.headers.get("content-disposition")).toBeNull();
  });

  it("XML-Rechnung wird nicht angezeigt (415), der Download bleibt ein Anhang", async () => {
    const xml = fs.readFileSync(path.resolve(__dirname, "../fixtures/incoming/gen-base-ubl.xml"));
    const id = await receive(xml, "e.xml");
    const res = await preview(id);
    expect(res.status).toBe(415);
    expect(res.headers.get("content-type")).toBe("text/plain; charset=utf-8");
    expect(await res.text()).not.toContain("<");
    const file = await fileGet(new Request(`http://x/api/incoming-invoices/${id}/file`), { params: Promise.resolve({ id }) });
    expect(file.status).toBe(200);
    expect(file.headers.get("content-disposition")).toMatch(/^attachment;/);
    expect(file.headers.get("content-security-policy")).toContain("sandbox");
  });

  it("HTML und SVG werden nie inline ausgegeben, auch nicht unter falschem Typ", async () => {
    const html = Buffer.from("<!doctype html><script>alert(1)</script>");
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
    for (const [i, [bytes, mime]] of ([[html, "application/pdf"], [html, "text/html"], [svg, "image/png"], [svg, "image/svg+xml"]] as const).entries()) {
      const id = await receive(Buffer.from(await makePdf((d) => d.text(`Tausch ${i}`))), "t.pdf");
      await swapFile(id, Buffer.concat([bytes, Buffer.from(`<!-- ${i} -->`)]), { mime });
      const res = await preview(id);
      expect(res.status).toBe(415);
      expect(res.headers.get("content-type")).toBe("text/plain; charset=utf-8");
      expect(await res.text()).not.toContain("alert");
    }
  });

  it("Inhalt und gespeicherter Typ müssen übereinstimmen", async () => {
    const id = await receive(Buffer.from(await makePdf((d) => d.text("Typ falsch"))), "t.pdf");
    await swapFile(id, Buffer.concat([tinyPng(), Buffer.from([1])]));
    expect((await preview(id)).status).toBe(415);
  });

  it("Abweichung von der Prüfsumme: 500 mit festem Text, kein Inhalt", async () => {
    const id = await receive(Buffer.from(await makePdf((d) => d.text("Hash"))), "h.pdf");
    await swapFile(id, Buffer.from(await makePdf((d) => d.text("GEHEIM"))), { keepHash: true });
    const res = await preview(id);
    expect(res.status).toBe(500);
    expect(res.headers.get("content-type")).toBe("text/plain; charset=utf-8");
    expect(await res.text()).toContain("Prüfsumme");
  });
});
