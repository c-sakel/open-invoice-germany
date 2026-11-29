import { describe, expect, it } from "vitest";
import { extractPdfJpegs } from "@/domain/incoming/extract/pdf-images";
import { MAX_PDF_IMAGES } from "@/domain/incoming/limits";
import { makePdf, tinyJpeg, tinyPng } from "../helpers/belege-pdf";

describe("extractPdfJpegs", () => {
  it("liefert die JPEG-Bytes unveraendert, in Seitenreihenfolge", async () => {
    const a = tinyJpeg(1);
    const b = tinyJpeg(2);
    const pdf = await makePdf((doc) => {
      doc.image(a, 50, 50, { width: 100 });
      doc.addPage();
      doc.image(b, 50, 50, { width: 100 });
    });
    const r = await extractPdfJpegs(pdf);
    expect(r.status).toBe("OK");
    if (r.status !== "OK") return;
    expect(r.images).toHaveLength(2);
    expect(Buffer.from(r.images[0]).equals(a)).toBe(true);
    expect(Buffer.from(r.images[1]).equals(b)).toBe(true);
  }, 30_000);

  it("PDF ohne Bild ergibt eine leere Liste", async () => {
    const pdf = await makePdf((doc) => doc.text("Nur Text"));
    expect(await extractPdfJpegs(pdf)).toEqual({ status: "OK", images: [] });
  }, 30_000);

  it("ein PNG-Bild (Flate) wird ignoriert, das JPEG daneben bleibt", async () => {
    const j = tinyJpeg(3);
    const pdf = await makePdf((doc) => {
      doc.image(tinyPng(), 50, 50, { width: 50 });
      doc.image(j, 50, 200, { width: 50 });
    });
    const r = await extractPdfJpegs(pdf);
    expect(r.status).toBe("OK");
    if (r.status !== "OK") return;
    expect(r.images).toHaveLength(1);
    expect(Buffer.from(r.images[0]).equals(j)).toBe(true);
  }, 30_000);

  it(`liefert hoechstens ${MAX_PDF_IMAGES} Bilder`, async () => {
    const pdf = await makePdf((doc) => {
      for (let i = 0; i < MAX_PDF_IMAGES + 3; i++) doc.image(tinyJpeg(i), 20, 20 + i * 40, { width: 30 });
    });
    const r = await extractPdfJpegs(pdf);
    expect(r.status).toBe("OK");
    if (r.status === "OK") expect(r.images).toHaveLength(MAX_PDF_IMAGES);
  }, 30_000);

  it("kaputte und verschluesselte Eingaben ergeben Codes", async () => {
    expect(await extractPdfJpegs(new Uint8Array([1, 2, 3]))).toEqual({ status: "UNREADABLE", reason: "BROKEN" });
    const enc = await makePdf((doc) => doc.image(tinyJpeg(1), 20, 20), { userPassword: "x", ownerPassword: "y" });
    expect(await extractPdfJpegs(enc)).toEqual({ status: "UNREADABLE", reason: "ENCRYPTED" });
  }, 30_000);
});
