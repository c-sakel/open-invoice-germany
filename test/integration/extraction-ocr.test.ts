/**
 * Texterkennung mit dem echten Programm tesseract (selbst erzeugte Bilder, alle Angaben erfunden). Ohne Programm
 * ueberspringen sich nur die Laeufe, die es brauchen; CI und das Docker-Image bringen es mit.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { dbInternal } from "@/lib/db";
import { jpegsToPdf } from "@/lib/images/jpeg-pdf";
import { supervise } from "@/lib/worker/child";
import { receiveIncomingInvoice } from "@/domain/incoming/receive";
import { ocrAvailable, recognizeText } from "@/domain/incoming/extract/ocr";
import { getIncomingExtractions } from "@/domain/incoming/extract/read";
import { extractIncoming } from "@/domain/incoming/extract/run";
import { isIncompleteSuggestion } from "@/domain/incoming/extract/merge";
import { serializeIncomingExtractions, incomingExtractionsSchema } from "@/api/serializers/extraction";
import { craftJpeg } from "../helpers/jpeg-craft";

const ON = { RECEIPT_OCR: "on" };
const NOW = new Date("2026-12-20T10:00:00.000Z");
const fixture = (n: string) => fs.readFileSync(path.resolve(__dirname, "../fixtures/ocr", n));
const available = await ocrAvailable(ON);
const before = process.env.RECEIPT_OCR;
let orgId = "";
let seq = 0;

beforeAll(async () => {
  orgId = (await dbInternal.organization.create({ data: { legalName: "Foto Beleg GmbH", addressLine1: "Weg 1", postalCode: "21339", city: "Lüneburg" } })).id;
});
beforeEach(() => {
  process.env.RECEIPT_OCR = "on";
});
afterAll(() => {
  process.env.RECEIPT_OCR = before;
});

async function read(bytes: Buffer, ext: string) {
  // Eindeutiger Hash je Datei: angehaengte Bytes liegen hinter dem Bildende.
  const unique = ext === "pdf" ? bytes : Buffer.concat([bytes, Buffer.from(`${++seq}`)]);
  const inv = await receiveIncomingInvoice(orgId, unique, { fileName: `beleg-${++seq}.${ext}`, channel: "UPLOAD", actor: "tester", now: NOW });
  const run = await extractIncoming(orgId, inv.id, { mode: "LOCAL", trigger: "MANUAL", actor: "tester" });
  return { id: inv.id, run };
}

describe.skipIf(!available)("Belegfoto auslesen", () => {
  it("schraeg fotografierter Kassenbon: Haendler, Datum, Summe und Steuertabelle, als Foto gekennzeichnet", async () => {
    const { id, run } = await read(fixture("kassenbon-schraeg.jpg"), "jpg");
    expect(run).toMatchObject({ source: "OCR", status: "OK", reason: null });
    expect(run.suggestion).toMatchObject({ supplierName: "MUSTERMARKT FRISCHE", issueDate: "2026-11-14", currency: "EUR", grossCents: 840, docType: "RECEIPT" });
    expect(run.hints).toContain("OCR_CHECK");
    const { rows, merged } = await getIncomingExtractions(orgId, id);
    expect(rows[0]).toMatchObject({ source: "OCR", pages: 1 });
    expect(merged.fields.grossCents).toMatchObject({ value: 840, origin: "OCR" });
    // Nie als sicher eingestuft: die eingeschaltete KI-Automatik wuerde weiterhin laufen, am Beleg selbst aendert sich nichts.
    expect(isIncompleteSuggestion(merged)).toBe(true);
    expect(await dbInternal.incomingInvoice.findUniqueOrThrow({ where: { id }, select: { status: true, grossCents: true, manualJson: true } })).toEqual({ status: "NEW", grossCents: null, manualJson: null });
    expect(incomingExtractionsSchema.parse(serializeIncomingExtractions({ rows, merged })).merged.fields.grossCents?.origin).toBe("OCR");
  }, 60_000);

  it("blasser Bon und quer liegender Tankbeleg ohne Lageangabe", async () => {
    expect((await read(fixture("kassenbon-blass.jpg"), "jpg")).run.suggestion).toMatchObject({ grossCents: 840, issueDate: "2026-11-14" });
    expect((await read(fixture("tankbeleg-quer.jpg"), "jpg")).run.suggestion).toMatchObject({ grossCents: 6996, issueDate: "2026-12-02", taxes: [{ rateBasisPoints: 1900, netCents: 5879, taxCents: 1117 }] });
  }, 80_000);

  it("PDF aus Fotos (Scan ohne Text) und PNG in US-Dollar; die IBAN gilt als unbestaetigt", async () => {
    const scan = await read(jpegsToPdf([fixture("rechnung.jpg")]), "pdf");
    expect(scan.run).toMatchObject({ source: "OCR", status: "OK" });
    expect(scan.run.suggestion).toMatchObject({ number: "RE-2026-0815", issueDate: "2026-12-03", dueDate: "2026-12-17", grossCents: 6843, iban: "DE02120300000000202051", docType: "INVOICE" });
    expect((await getIncomingExtractions(orgId, scan.id)).merged.ibanUnconfirmed).toBe(true);
    expect((await read(fixture("rechnung-usd.png"), "png")).run.suggestion).toMatchObject({ currency: "USD", grossCents: 2000, issueDate: "2026-11-08", number: "INV-20931" });
  }, 80_000);

  it("abgeschnittenes Bild: kein Text; kaputtes oder zu grosses Bild: fester Fehlercode", async () => {
    const png = fixture("rechnung-usd.png");
    expect(await recognizeText([{ mime: "image/jpeg", data: fixture("rechnung.jpg").subarray(0, 300) }], ON)).toMatchObject({ status: "OK", pages: [[]] });
    expect(await recognizeText([{ mime: "image/jpeg", data: Buffer.from([0xff, 0xd8, 0xff, 0xd9]) }], ON)).toEqual({ status: "UNREADABLE", reason: "BROKEN" });
    // Bildkopf mit 20.000 x 20.000 Punkten: abgelehnt, bevor etwas entpackt wird.
    const huge = Buffer.from(png);
    huge.writeUInt32BE(20_000, 16);
    huge.writeUInt32BE(20_000, 20);
    expect(await recognizeText([{ mime: "image/png", data: huge }], ON)).toEqual({ status: "UNREADABLE", reason: "TOO_LARGE" });
    expect(await recognizeText([{ mime: "image/jpeg", data: craftJpeg({ width: 9_000, height: 9_000, components: 1, entropy: Buffer.alloc(200, 0x20) }) }], ON)).toEqual({ status: "UNREADABLE", reason: "TOO_LARGE" });
    // Eine lesbare Seite reicht: das Uebrige wird als gekuerzt gemeldet.
    const mixed = await recognizeText([{ mime: "image/jpeg", data: Buffer.from([0xff, 0xd8, 0xff, 0xd9]) }, { mime: "image/png", data: png }], ON);
    expect(mixed).toMatchObject({ status: "OK", truncated: true });
  }, 60_000);
});

describe("Texterkennung nicht vorhanden oder abgeschaltet", () => {
  it("alles bleibt wie ohne Texterkennung, mit einem Hinweis fuer die Oberflaeche", async () => {
    process.env.RECEIPT_OCR = "off";
    expect(await ocrAvailable()).toBe(false);
    const photo = await read(fixture("kassenbon-schraeg.jpg"), "jpg");
    expect(photo.run).toMatchObject({ source: "PDF_TEXT", status: "EMPTY", reason: "NO_TEXT", suggestion: null, hints: ["NO_TEXT", "OCR_UNAVAILABLE"] });
    const scan = await read(jpegsToPdf([fixture("kassenbon-blass.jpg")]), "pdf");
    expect(scan.run).toMatchObject({ source: "PDF_TEXT", status: "EMPTY", reason: "NO_TEXT" });
  }, 60_000);
});

describe("Aufsicht ueber fremde Programme", () => {
  const limits = { input: new Uint8Array(), env: { NODE_ENV: "test" as const }, timeoutMs: 400, maxRssMb: 200, maxOutputBytes: 1_000 };

  it("beendet ein haengendes Programm und eine zu grosse Ausgabe", async () => {
    const hang = await supervise(process.execPath, ["-e", "setInterval(() => {}, 1000)"], limits);
    expect(hang?.killReason).toBe("TIMEOUT");
    const flood = await supervise(process.execPath, ["-e", "setInterval(() => process.stdout.write('x'.repeat(10000)), 1)"], { ...limits, timeoutMs: 10_000 });
    expect(flood?.killReason).not.toBeNull();
    expect(flood!.out.length).toBeLessThanOrEqual(1_000);
  }, 20_000);

  it("ein fehlendes Programm ist kein Absturz", async () => {
    const r = await supervise("/usr/bin/gibt-es-nicht", [], limits);
    expect(r === null || r.code !== 0).toBe(true);
  });
});
