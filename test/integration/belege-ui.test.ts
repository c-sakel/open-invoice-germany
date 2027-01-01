/**
 * Oberfläche „Belege“: Upload mit Belegtyp, Detailseite mit markierten Vorschlägen, Übernahme nur durch Speichern,
 * Vorschlags-IBAN sperrt den GiroCode, KI-Knopf, Actions ohne Sitzung. Testjahr 2418, ARCHIVE_DIR im Tempverzeichnis.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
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
vi.mock("@/lib/auth/server", () => ({ getCurrentUserId: async () => userStore.id }));
vi.mock("@/lib/auth/viewer-access", async (orig) => {
  const real = await orig<typeof import("@/lib/auth/viewer-access")>();
  return { ...real, pageRights: async () => real.rightsFor("INHABER") };
});
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ "sec-fetch-site": "same-origin", host: "localhost" }) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {} }), notFound: () => { throw new Error("notFound"); }, redirect: () => { throw new Error("redirect"); } }));

import { dbInternal } from "@/lib/db";
import { resetRateLimits } from "@/lib/rate-limit";
import { receiveIncomingInvoice } from "@/domain/incoming/receive";
import { getIncomingInvoiceDetail } from "@/domain/incoming/list";
import { POST as uploadPost } from "@/app/api/incoming-invoices/route";
import { extractIncomingAction, setIncomingDocTypeAction, updateIncomingAction } from "@/app/eingang/actions";
import EingangDetailPage from "@/app/eingang/[id]/page";
import { makePdf } from "../helpers/belege-pdf";

const NOW = new Date("2418-03-20T10:00:00.000Z");
const GOOD_IBAN = "DE89370400440532013000";

let tmp = "";
let prevDir: string | undefined;
let prevValidation: string | undefined;
let prevHosts: string | undefined;
let orgId = "";
let seq = 0;

async function receivePdf(): Promise<string> {
  seq++;
  const pdf = await makePdf((doc) => {
    doc.text("Quittung");
    doc.text(`Nummer ${seq}`);
  });
  return (await receiveIncomingInvoice(orgId, pdf, { fileName: `beleg-${seq}.pdf`, channel: "UPLOAD", actor: "tester", now: NOW })).id;
}

async function addRow(id: string, source: "PDF_TEXT" | "AI", suggestion: Record<string, unknown>, hints: string[] = []): Promise<string> {
  const row = await dbInternal.incomingExtraction.create({
    data: {
      orgId,
      incomingInvoiceId: id,
      source,
      status: "OK",
      suggestionJson: JSON.stringify({
        supplierName: null,
        supplierVatId: null,
        number: null,
        issueDate: null,
        dueDate: null,
        currency: null,
        grossCents: null,
        netCents: null,
        taxCents: null,
        taxes: [],
        iban: null,
        docType: null,
        ...suggestion,
      }),
      hintsJson: JSON.stringify(hints),
      trigger: "RECEIVE",
      createdBy: "tester",
    },
    select: { id: true },
  });
  return row.id;
}

async function pageHtml(id: string): Promise<string> {
  const el = await EingangDetailPage({ params: Promise.resolve({ id }) });
  return renderToStaticMarkup(el);
}

async function upload(file: File, docType?: string): Promise<Response> {
  const form = new FormData();
  form.set("file", file);
  if (docType !== undefined) form.set("docType", docType);
  const probe = new Request("http://x/api/incoming-invoices", { method: "POST", body: form });
  const buf = Buffer.from(await probe.arrayBuffer());
  const headers = new Headers({ "content-type": probe.headers.get("content-type") ?? "", "content-length": String(buf.byteLength) });
  return uploadPost(new Request("http://x/api/incoming-invoices", { method: "POST", headers, body: buf }));
}

beforeAll(async () => {
  process.env.AUTH_SECRET = process.env.AUTH_SECRET ?? "test-auth-secret-mindestens-16-zeichen";
  tmp = await fsp.mkdtemp(path.join(os.tmpdir(), "belege-ui-"));
  prevDir = process.env.ARCHIVE_DIR;
  process.env.ARCHIVE_DIR = tmp;
  prevValidation = process.env.INCOMING_VALIDATION;
  process.env.INCOMING_VALIDATION = "off";
  prevHosts = process.env.EXTRACTION_HOSTS;
  process.env.EXTRACTION_HOSTS = "api.dienst.example";
  orgId = (await dbInternal.organization.create({ data: { legalName: "Belege UI 2418 GmbH", addressLine1: "Weg 1", postalCode: "12345", city: "Teststadt", vatId: "DE111111111" }, select: { id: true } })).id;
  orgStore.id = orgId;
});
afterAll(async () => {
  orgStore.id = null;
  if (prevDir === undefined) delete process.env.ARCHIVE_DIR;
  else process.env.ARCHIVE_DIR = prevDir;
  if (prevValidation === undefined) delete process.env.INCOMING_VALIDATION;
  else process.env.INCOMING_VALIDATION = prevValidation;
  if (prevHosts === undefined) delete process.env.EXTRACTION_HOSTS;
  else process.env.EXTRACTION_HOSTS = prevHosts;
  await fsp.rm(tmp, { recursive: true, force: true });
});
beforeEach(() => {
  resetRateLimits();
  userStore.id = "tester";
  orgStore.id = orgId;
});

describe("Upload mit Belegtyp", () => {
  it("docType=RECEIPT ergibt einen Beleg vom Typ RECEIPT, ohne Angabe INVOICE, ungültig 400", async () => {
    seq++;
    const pdf = await makePdf((doc) => doc.text(`Kassenbon ${seq} Upload`));
    const res = await upload(new File([new Uint8Array(pdf)], "bon.pdf", { type: "application/pdf" }), "RECEIPT");
    expect(res.status).toBe(201);
    const id = ((await res.json()) as { result: { id: string } }).result.id;
    expect((await dbInternal.incomingInvoice.findUniqueOrThrow({ where: { id }, select: { docType: true } })).docType).toBe("RECEIPT");

    seq++;
    const pdf2 = await makePdf((doc) => doc.text(`Ohne Typ ${seq}`));
    const res2 = await upload(new File([new Uint8Array(pdf2)], "ohne.pdf", { type: "application/pdf" }));
    const id2 = ((await res2.json()) as { result: { id: string } }).result.id;
    expect((await dbInternal.incomingInvoice.findUniqueOrThrow({ where: { id: id2 }, select: { docType: true } })).docType).toBe("INVOICE");

    seq++;
    const pdf3 = await makePdf((doc) => doc.text(`Falsch ${seq}`));
    const bad = await upload(new File([new Uint8Array(pdf3)], "falsch.pdf", { type: "application/pdf" }), "BOGUS");
    expect(bad.status).toBe(400);
  }, 60_000);
});

describe("Detailseite mit Vorschlägen", () => {
  it("PDF-Beleg mit PDF_TEXT-Zeile: Felder vorbelegt mit Marke und aria-describedby, Hinweise als Liste, Titel „Belege“", async () => {
    const id = await receivePdf();
    await addRow(id, "PDF_TEXT", { supplierName: "Musterbeleg GmbH", number: "Q-17", issueDate: "2418-03-12", currency: "EUR", grossCents: 11900, netCents: 10000, taxCents: 1800 }, ["SUM_MISMATCH"]);
    const html = await pageHtml(id);
    expect(html).toContain("Musterbeleg GmbH");
    expect(html).toContain("Vorschlag aus PDF-Text");
    expect(html).toMatch(/aria-describedby="[^"]*-supplierName-mark"/);
    expect(html).toContain("Netto und Steuer ergeben nicht den Bruttobetrag");
    expect(html).toContain("119,00");
    expect(html).toContain("Belege");
    expect(html).not.toContain("Zum früheren Eingang");
    // Nichts übernommen, solange nicht gespeichert wird.
    expect((await dbInternal.incomingInvoice.findUniqueOrThrow({ where: { id }, select: { manualJson: true } })).manualJson).toBeNull();
  }, 60_000);

  it("KI-Vorschlag wird als KI-Vorschlag markiert; die Vorschlags-IBAN ist unbestätigt und nicht vorausgewählt", async () => {
    const id = await receivePdf();
    await addRow(id, "AI", { supplierName: "KI Lieferant GmbH", issueDate: "2418-03-01", grossCents: 5000, iban: GOOD_IBAN });
    const html = await pageHtml(id);
    expect(html).toContain("KI-Vorschlag");
    expect(html).toContain("KI-Vorschlag (unbestätigt)");
    expect(html).toContain("Unbestätigt: Zahlungsangaben und GiroCode bleiben gesperrt");
    const box = /<input type="checkbox"[^>]*>/.exec(html);
    expect(box).not.toBeNull();
    expect(box?.[0]).not.toContain("checked");
  }, 60_000);

  it("Speichern übernimmt und protokolliert suggestion.acceptedFields; Vorschlags-IBAN ohne Bestätigung sperrt den GiroCode", async () => {
    const id = await receivePdf();
    const ex = await addRow(id, "AI", { supplierName: "KI Lieferant GmbH", number: "KI-9", issueDate: "2418-03-01", currency: "EUR", grossCents: 5000, iban: GOOD_IBAN });
    const saved = await updateIncomingAction(id, {
      manual: { supplierName: "KI Lieferant GmbH", number: "KI-9", issueDate: "2418-03-01", currency: "EUR", grossCents: 5000, iban: GOOD_IBAN, ibanConfirmed: false },
      extractionId: ex,
    });
    expect(saved).toEqual({ ok: true });
    const log = await dbInternal.changeLog.findMany({ where: { orgId, entity: "INCOMING_INVOICE", entityId: id }, orderBy: { at: "desc" } });
    const diff = log.map((l) => JSON.parse(l.diffJson) as { suggestion?: { extractionId: string; acceptedFields: string[] } }).find((d) => d.suggestion !== undefined);
    expect(diff?.suggestion?.extractionId).toBe(ex);
    expect(diff?.suggestion?.acceptedFields).toEqual(expect.arrayContaining(["supplierName", "issueDate", "grossCents", "iban"]));

    const detail = await getIncomingInvoiceDetail(orgId, id, { ibanMode: "full" }, NOW);
    expect(detail.payment?.blockedBy).toBe("IBAN_UNCONFIRMED");
    expect(detail.payment?.girocodes).toEqual([]);
    const html = await pageHtml(id);
    expect(html).toContain("Die IBAN ist noch nicht mit dem Beleg abgeglichen");

    // Mit Bestätigung gibt es den GiroCode.
    await updateIncomingAction(id, { manual: { supplierName: "KI Lieferant GmbH", number: "KI-9", issueDate: "2418-03-01", currency: "EUR", grossCents: 5000, iban: GOOD_IBAN, ibanConfirmed: true } });
    const confirmed = await getIncomingInvoiceDetail(orgId, id, { ibanMode: "full" }, NOW);
    expect(confirmed.payment?.blockedBy).toBeNull();
    expect(confirmed.payment?.girocodes.length).toBeGreaterThan(0);
  }, 60_000);
});

describe("KI-Knopf", () => {
  async function enable(on: boolean): Promise<void> {
    await dbInternal.extractionSettings.upsert({
      where: { orgId },
      create: { orgId, enabled: on, endpointUrl: "https://api.dienst.example/v1", model: "modell-x", dailyLimit: 7 },
      update: { enabled: on, endpointUrl: "https://api.dienst.example/v1", model: "modell-x", dailyLimit: 7 },
    });
  }

  it("fehlt bei ausgeschalteter KI, erscheint bei eingeschalteter KI mit Host und „heute x von y“", async () => {
    const id = await receivePdf();
    await enable(false);
    const off = await pageHtml(id);
    expect(off).toContain("Text neu auslesen");
    expect(off).not.toContain("Mit KI auslesen");
    await enable(true);
    const on = await pageHtml(id);
    expect(on).toContain("Mit KI auslesen");
    expect(on).toContain("api.dienst.example");
    expect(on).toMatch(/Heute \d+ von 7/);
    await enable(false);
  }, 60_000);

  it("fehlt bei einer E-Rechnung auch bei eingeschalteter KI; Belegtyp folgt der Datei", async () => {
    const xml = fs.readFileSync(path.resolve(__dirname, "../fixtures/incoming/gen-base-ubl.xml"));
    const id = (await receiveIncomingInvoice(orgId, xml, { fileName: "e.xml", channel: "UPLOAD", actor: "tester", now: NOW })).id;
    await enable(true);
    const html = await pageHtml(id);
    expect(html).not.toContain("Mit KI auslesen");
    expect(html).toContain("Bei einer E-Rechnung folgt der Belegtyp aus der Datei.");
    await enable(false);
  }, 60_000);
});

describe("Actions", () => {
  it("setIncomingDocTypeAction setzt den Typ; ungültiger Typ wird abgewiesen", async () => {
    const id = await receivePdf();
    expect(await setIncomingDocTypeAction(id, "OWN_RECEIPT")).toEqual({ ok: true });
    expect((await dbInternal.incomingInvoice.findUniqueOrThrow({ where: { id }, select: { docType: true } })).docType).toBe("OWN_RECEIPT");
    expect((await setIncomingDocTypeAction(id, "BOGUS")).ok).toBe(false);
  }, 60_000);

  it("ohne Sitzung werden Belegtyp, Auslesen und Speichern abgewiesen, nichts wird geändert", async () => {
    const id = await receivePdf();
    userStore.id = null;
    expect((await setIncomingDocTypeAction(id, "RECEIPT")).ok).toBe(false);
    expect((await extractIncomingAction(id, { mode: "LOCAL" })).ok).toBe(false);
    expect((await updateIncomingAction(id, { internalNote: "x" })).ok).toBe(false);
    userStore.id = "tester";
    const row = await dbInternal.incomingInvoice.findUniqueOrThrow({ where: { id }, select: { docType: true, internalNote: true } });
    expect(row.docType).toBe("INVOICE");
    expect(row.internalNote).toBeNull();
    expect(await dbInternal.incomingExtraction.count({ where: { incomingInvoiceId: id } })).toBe(0);
  }, 60_000);

  it("extractIncomingAction LOCAL legt eine Zeile an; KI ohne Einrichtung wird mit festem Text abgewiesen", async () => {
    const id = await receivePdf();
    const local = await extractIncomingAction(id, { mode: "LOCAL" });
    expect(local.ok).toBe(true);
    expect(await dbInternal.incomingExtraction.count({ where: { incomingInvoiceId: id, source: "PDF_TEXT" } })).toBe(1);
    const ai = await extractIncomingAction(id, { mode: "AI" });
    expect(ai).toEqual({ ok: false, error: expect.stringContaining("Verbindung") });
    expect((await extractIncomingAction(id, { mode: "BOGUS" })).ok).toBe(false);
  }, 60_000);
});
