import { describe, expect, it } from "vitest";
import path from "node:path";
import { extractPdfText } from "@/domain/incoming/extract/pdf-text";
import { deflateSync } from "node:zlib";
import { MAX_TEXT_PAGES, PDF_TEXT_MAX_DECODED_BYTES } from "@/domain/incoming/limits";
import { makePdf } from "../helpers/belege-pdf";

const LINES = ["Beispiel Dienste GmbH", "Rechnungsnummer: RE-2026-0042", "Rechnungsdatum: 12.03.2026", "Gesamtbetrag 1.190,00 EUR"];

describe("extractPdfText", () => {
  it("liefert die Zeilen eines pdfkit-PDFs in Lesereihenfolge", async () => {
    const pdf = await makePdf((doc) => {
      for (const l of LINES) doc.text(l);
      doc.text("Netto", 50, 300, { continued: true }).text("   100,00", { align: "left" });
    });
    const r = await extractPdfText(pdf);
    expect(r.status).toBe("OK");
    if (r.status !== "OK") return;
    expect(r.pages).toHaveLength(1);
    expect(r.pages[0].slice(0, 4)).toEqual(LINES);
    expect(r.pages[0].some((l) => l.startsWith("Netto") && l.includes("100,00"))).toBe(true);
    expect(r.truncated).toBe(false);
    expect(r.chars).toBeGreaterThan(40);
  }, 30_000);

  it("liest hoechstens fuenf Seiten", async () => {
    const pdf = await makePdf((doc) => {
      for (let i = 1; i <= 6; i++) {
        if (i > 1) doc.addPage();
        doc.text(`Seite ${i} dieses Beleges mit genug Text fuer die Mindestlaenge`);
      }
    });
    const r = await extractPdfText(pdf);
    expect(r.status).toBe("OK");
    if (r.status !== "OK") return;
    expect(r.pages).toHaveLength(MAX_TEXT_PAGES);
    expect(r.truncated).toBe(true);
    expect(r.pages[4][0]).toContain("Seite 5");
  }, 30_000);

  it("zu wenig Text ergibt NO_TEXT", async () => {
    const pdf = await makePdf((doc) => doc.text("Hallo"));
    expect(await extractPdfText(pdf)).toEqual({ status: "NO_TEXT" });
  }, 30_000);

  it("verschluesseltes PDF ergibt ENCRYPTED", async () => {
    const pdf = await makePdf((doc) => doc.text("Geheimer Inhalt der lang genug ist fuer die Mindestlaenge"), {
      userPassword: "geheim",
      ownerPassword: "owner",
    });
    expect(await extractPdfText(pdf)).toEqual({ status: "UNREADABLE", reason: "ENCRYPTED" });
  }, 30_000);

  it("kaputte Eingabe ergibt BROKEN", async () => {
    expect(await extractPdfText(new TextEncoder().encode("%PDF-1.4\nkein PDF\n%%EOF"))).toEqual({ status: "UNREADABLE", reason: "BROKEN" });
    expect(await extractPdfText(new Uint8Array([1, 2, 3]))).toEqual({ status: "UNREADABLE", reason: "BROKEN" });
  }, 30_000);

  it("Zeitlimit: haengender Worker ergibt TIMEOUT", async () => {
    const r = await extractPdfText(new Uint8Array([1]), { scriptPath: path.resolve(__dirname, "../helpers/hang-worker.mjs"), timeoutMs: 300 });
    expect(r).toEqual({ status: "UNREADABLE", reason: "TIMEOUT" });
  }, 30_000);

  it("zu grosse Eingabe wird abgelehnt", async () => {
    const r = await extractPdfText(new Uint8Array(16 * 1024 * 1024));
    expect(r).toEqual({ status: "UNREADABLE", reason: "TOO_LARGE" });
  });
});

describe("extractPdfText: Vorpruefung gegen PDF-Bomben", () => {
  const rawPdf = (streamDict: string, body: Buffer): Uint8Array =>
    new Uint8Array(
      Buffer.concat([
        Buffer.from("%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Kids [] /Count 0 >>\nendobj\n3 0 obj\n<< " + streamDict + ` /Length ${body.length} >>\nstream\n`, "latin1"),
        body,
        Buffer.from("\nendstream\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n", "latin1"),
      ]),
    );

  it("kleine Flate-Bombe (wenige KB -> ueber der Grenze) ergibt TOO_LARGE_DECODED", async () => {
    const bomb = deflateSync(Buffer.alloc(PDF_TEXT_MAX_DECODED_BYTES + 1024 * 1024, 0), { level: 9 });
    expect(bomb.length).toBeLessThan(200 * 1024);
    const r = await extractPdfText(rawPdf("/Filter /FlateDecode", bomb));
    expect(r).toEqual({ status: "UNREADABLE", reason: "TOO_LARGE_DECODED" });
  }, 60_000);

  it("mehrere Streams unter der Einzelgrenze, zusammen darueber, ergeben TOO_LARGE_DECODED", async () => {
    const part = deflateSync(Buffer.alloc(PDF_TEXT_MAX_DECODED_BYTES / 2 + 1, 0), { level: 9 });
    const one = rawPdf("/Filter /FlateDecode", part);
    const two = Buffer.concat([Buffer.from(one.subarray(0, one.length - "trailer\n<< /Root 1 0 R >>\n%%EOF\n".length)), Buffer.from("4 0 obj\n<< /Filter [/FlateDecode] /Length " + part.length + " >>\nstream\n"), part, Buffer.from("\nendstream\nendobj\n%%EOF\n")]);
    expect(await extractPdfText(new Uint8Array(two))).toEqual({ status: "UNREADABLE", reason: "TOO_LARGE_DECODED" });
  }, 60_000);

  it("LZWDecode und RunLengthDecode ergeben UNSUPPORTED_FILTER", async () => {
    for (const f of ["/LZWDecode", "/RunLengthDecode", "[/FlateDecode /LZWDecode]"]) {
      expect(await extractPdfText(rawPdf(`/Filter ${f}`, Buffer.from("abc")))).toEqual({ status: "UNREADABLE", reason: "UNSUPPORTED_FILTER" });
    }
  }, 30_000);

  it("Bildfilter werden nicht gezaehlt, normale PDFs bleiben lesbar", async () => {
    expect(await extractPdfText(rawPdf("/Subtype /Image /Filter /DCTDecode", Buffer.alloc(64, 1)))).toEqual({ status: "NO_TEXT" });
    const pdf = await makePdf((doc) => doc.text("Beispiel Dienste GmbH Rechnungsnummer RE-1 Gesamtbetrag 10,00 EUR"));
    expect((await extractPdfText(pdf)).status).toBe("OK");
  }, 30_000);
});
