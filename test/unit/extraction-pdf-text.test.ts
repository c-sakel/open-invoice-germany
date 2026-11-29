import { describe, expect, it } from "vitest";
import path from "node:path";
import { extractPdfText } from "@/domain/incoming/extract/pdf-text";
import { MAX_TEXT_PAGES } from "@/domain/incoming/limits";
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
