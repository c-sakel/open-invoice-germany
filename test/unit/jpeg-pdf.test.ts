import { describe, it, expect } from "vitest";
import { createHash } from "node:crypto";
import { jpegsToPdf } from "@/lib/images/jpeg-pdf";
import { jpegInfo, jpegSanitize } from "@/lib/images/jpeg-info";
import { countPdfPages } from "@/lib/pdf/page-count";
import { CaptureError } from "@/domain/incoming/errors";
import { parsePdf, testJpegBuffer } from "../helpers/pdf-theme";
import { craftJpeg } from "../helpers/jpeg-craft";

/** Mit Fuellbytes: die gebuendelte pdf.js-Version liest sehr kleine Dateien (< 10 KB) nicht zuverlaessig. */
const padded = (comps: number) => craftJpeg({ components: comps, entropy: Buffer.alloc(20_000, 0x20) });
const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");

describe("jpegInfo", () => {
  it("liefert Abmessungen, Komponenten und Progressiv-Kennzeichen", () => {
    expect(jpegInfo(testJpegBuffer(3))).toEqual({ width: 16, height: 16, components: 3, progressive: false });
    const prog = Buffer.from(testJpegBuffer(1));
    prog[3] = 0xc2;
    expect(jpegInfo(prog)).toMatchObject({ components: 1, progressive: true });
  });
  it("null bei Nicht-JPEG, Arithmetik-SOF und abgeschnittenem Rahmen", () => {
    expect(jpegInfo(Buffer.from("kein jpeg"))).toBeNull();
    const arith = Buffer.from(testJpegBuffer(3));
    arith[3] = 0xc9;
    expect(jpegInfo(arith)).toBeNull();
    expect(jpegInfo(testJpegBuffer(3).subarray(0, 8))).toBeNull();
  });
});

describe("jpegsToPdf", () => {
  it("1 und 3 Seiten: Seitenzahl stimmt, pdf-parse liest das PDF", async () => {
    const one = jpegsToPdf([padded(3)]);
    expect(countPdfPages(one)).toBe(1);
    expect((await parsePdf(one)).numpages).toBe(1);
    const three = jpegsToPdf([padded(3), padded(1), padded(3)]);
    expect(countPdfPages(three)).toBe(3);
    expect((await parsePdf(three)).numpages).toBe(3);
  });

  it("bettet die Original-Bytes unveraendert ein, xref zeigt auf die Objekte", () => {
    const a = craftJpeg({ tag: "seite-a" });
    const b = craftJpeg({ components: 1, tag: "seite-b" });
    const pdf = jpegsToPdf([a, b]);
    expect(pdf.indexOf(a)).toBeGreaterThan(0);
    expect(pdf.indexOf(b)).toBeGreaterThan(pdf.indexOf(a));
    const text = pdf.toString("latin1");
    expect(text).toContain("/Filter /DCTDecode");
    expect(text).toContain("/DeviceGray");
    expect(text).toContain("(OpenInvoice Germany)");
    expect(text).not.toMatch(/CreationDate|ModDate/);
    const start = Number(/startxref\n(\d+)\n%%EOF/.exec(text)![1]);
    expect(text.slice(start, start + 4)).toBe("xref");
    const entries = [...text.slice(start).matchAll(/^(\d{10}) 00000 n $/gm)].map((m) => Number(m[1]));
    expect(entries.length).toBe(1 + 1 + 1 + 6); // Katalog, Seitenbaum, Info, 2 x 3
    entries.forEach((off, i) => expect(text.slice(off).startsWith(`${i + 1} 0 obj`)).toBe(true));
  });

  it("A4: Hochformat und Querformat, Bild eingepasst", () => {
    const wide = craftJpeg({ width: 400, height: 100 });
    const text = jpegsToPdf([wide]).toString("latin1");
    expect(text).toContain("/MediaBox [0 0 842 595]");
    expect(text).toContain("q 842 0 0 210.5 0 192.25 cm /Im0 Do Q");
  });

  it("deterministisch: gleiche Eingabe gleicher Hash", () => {
    const pages = [craftJpeg(), craftJpeg({ components: 1 })];
    expect(sha(jpegsToPdf(pages))).toBe(sha(jpegsToPdf(pages)));
  });

  it("CMYK abgelehnt, Nicht-JPEG abgelehnt, leere Liste abgelehnt", () => {
    expect(() => jpegsToPdf([craftJpeg({ components: 4 })])).toThrowError(expect.objectContaining({ code: "UNSUPPORTED_COLOR" }));
    expect(() => jpegsToPdf([craftJpeg(), Buffer.from("PNG!")])).toThrow(CaptureError);
    expect(() => jpegsToPdf([Buffer.from("PNG!")])).toThrowError(expect.objectContaining({ code: "NOT_JPEG" }));
    expect(() => jpegsToPdf([])).toThrowError(expect.objectContaining({ code: "NOT_JPEG" }));
  });

  it("schneidet Daten nach EOI ab und entfernt EXIF/GPS und Kommentare, JFIF bleibt", () => {
    const evil = craftJpeg({
      exif: true,
      comment: "endstream endobj /Type /Pages",
      trailer: Buffer.from("%PDF-1.4 endstream endobj PK\x03\x04 angehaengt", "latin1"),
    });
    const text = jpegsToPdf([evil]).toString("latin1");
    expect(text).not.toContain("GPSLatitude");
    expect(text).not.toContain("Exif");
    expect(text).not.toContain("angehaengt");
    expect(text).not.toContain("endstream endobj /Type");
    expect(text).toContain("JFIF");
    expect(countPdfPages(jpegsToPdf([evil]))).toBe(1);
  });
});

describe("jpegSanitize", () => {
  it("behaelt Stuffing und RST in den Entropiedaten, endet am ersten echten EOI", () => {
    const j = craftJpeg({ trailer: Buffer.from([0xff, 0xd8, 0xff, 0xd9, 0x01]) });
    const res = jpegSanitize(j)!;
    expect(res.bytes.subarray(res.bytes.length - 2)).toEqual(Buffer.from([0xff, 0xd9]));
    expect(res.bytes.indexOf(Buffer.from([0x12, 0xff, 0x00, 0x34, 0xff, 0xd0, 0x56]))).toBeGreaterThan(0);
    expect(res.bytes.length).toBeLessThan(j.length);
    expect(res.info).toMatchObject({ width: 16, height: 16, components: 3 });
  });
  it("lehnt 12-Bit, fehlendes EOI, fehlendes SOS, kaputte Laengen und unbekannte Marker ab", () => {
    expect(jpegSanitize(craftJpeg({ precision: 12 }))).toBeNull();
    const ok = craftJpeg();
    expect(jpegSanitize(ok.subarray(0, ok.length - 2))).toBeNull();
    expect(jpegSanitize(testJpegBuffer(3))).toBeNull(); // kein SOS
    const badLen = Buffer.from(ok);
    badLen.writeUInt16BE(0xfff0, 4); // Laenge des APP0 ueber das Ende
    expect(jpegSanitize(badLen)).toBeNull();
    const unknown = Buffer.from(ok);
    unknown[3] = 0x02; // APP0 -> reservierter Marker
    expect(jpegSanitize(unknown)).toBeNull();
    const arith = Buffer.from(ok);
    arith[arith.indexOf(Buffer.from([0xff, 0xc0])) + 1] = 0xc9;
    expect(jpegSanitize(arith)).toBeNull();
  });
});
