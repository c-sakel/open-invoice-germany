import { describe, expect, it } from "vitest";
import path from "node:path";
import { extractPdfText } from "@/domain/incoming/extract/pdf-text";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { createDeflate, deflateSync } from "node:zlib";
import { MAX_TEXT_PAGES, PDF_TEXT_MAX_DECODED_BYTES } from "@/domain/incoming/limits";
import { makePdf } from "../helpers/belege-pdf";
import { runChild, type ChildJob } from "@/lib/worker/child";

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

  it("Zeitlimit: haengender Kindprozess ergibt TIMEOUT", async () => {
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

  it("'endstream' in den komprimierten Daten versteckt die Bombe nicht (direktes /Length gilt)", async () => {
    const bomb = deflateSync(Buffer.alloc(PDF_TEXT_MAX_DECODED_BYTES + 1024 * 1024, 0), { level: 9 });
    // Stored-Block mit dem Text "endstream" vorn: die Daten danach gehoeren trotzdem zum Strom.
    const stored = Buffer.concat([Buffer.from([0x78, 0x01, 0x00, 0x09, 0x00, 0xf6, 0xff]), Buffer.from("endstream")]);
    const body = Buffer.concat([stored, bomb.subarray(2)]);
    const r = await extractPdfText(rawPdf("/Filter /FlateDecode", body));
    expect(r.status).toBe("UNREADABLE");
  }, 60_000);

  it("kaputter Flate-Strom wird konservativ gezaehlt", async () => {
    const junk = Buffer.alloc(80 * 1024, 0xff);
    expect(await extractPdfText(rawPdf("/Filter /FlateDecode", junk))).toEqual({ status: "UNREADABLE", reason: "TOO_LARGE_DECODED" });
  }, 30_000);


  const customPdf = (obj: string, trailer = "<< /Root 1 0 R >>"): Uint8Array =>
    new Uint8Array(Buffer.from(`%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n${obj}\ntrailer\n${trailer}\n%%EOF\n`, "latin1"));
  const streamObj = (dict: string, body: Buffer): string => `3 0 obj\n<< ${dict} >>\nstream\n${body.toString("latin1")}\nendstream\nendobj`;

  it("a) Namen mit #xx-Escape (Filter, Encrypt) werden abgelehnt", async () => {
    const data = deflateSync(Buffer.from("x"));
    expect(await extractPdfText(customPdf(streamObj(`/Filter /Fl#61teDecode /Length ${data.length}`, data)))).toEqual({ status: "UNREADABLE", reason: "UNSUPPORTED_FILTER" });
    expect(await extractPdfText(customPdf("2 0 obj\n<< /Type /Pages >>\nendobj", "<< /Root 1 0 R /Encr#79pt 9 0 R >>"))).toEqual({ status: "UNREADABLE", reason: "UNSUPPORTED_FILTER" });
  }, 30_000);

  it("b) /Filter indirekt oder kein Name/Array von Namen -> UNSUPPORTED_FILTER; zu langes Dict -> BROKEN", async () => {
    const data = deflateSync(Buffer.from("x"));
    for (const f of ["5 0 R", "(FlateDecode)", "[/FlateDecode 5 0 R]", "<< /A /B >>", "123"]) {
      expect(await extractPdfText(customPdf(streamObj(`/Filter ${f} /Length ${data.length}`, data)))).toEqual({ status: "UNREADABLE", reason: "UNSUPPORTED_FILTER" });
    }
    const pad = "/Pad (" + "a".repeat(9000) + ")";
    expect(await extractPdfText(customPdf(streamObj(`${pad} /Filter /FlateDecode /Length ${data.length}`, data)))).toEqual({ status: "UNREADABLE", reason: "BROKEN" });
    // Filter in einem verschachtelten Dict zaehlt nicht fuer den Strom (DecodeParms), ein Flate-Strom bleibt lesbar/zaehlbar.
    const nested = await extractPdfText(customPdf(streamObj(`/Filter /FlateDecode /DecodeParms << /Filter /LZWDecode >> /Length ${data.length}`, data)));
    expect(nested).not.toEqual({ status: "UNREADABLE", reason: "UNSUPPORTED_FILTER" });
  }, 30_000);

  it("c) direktes /Length ohne passendes endstream -> BROKEN", async () => {
    const data = deflateSync(Buffer.from("x"));
    expect(await extractPdfText(customPdf(streamObj(`/Filter /FlateDecode /Length ${data.length - 2}`, data)))).toEqual({ status: "UNREADABLE", reason: "BROKEN" });
    expect(await extractPdfText(customPdf(streamObj(`/Filter /FlateDecode /Length 99999`, data)))).toEqual({ status: "UNREADABLE", reason: "BROKEN" });
  }, 30_000);

  it("c) indirekte /Length: bis zum letzten endstream vor endobj (versteckte Bombe wird gezaehlt)", async () => {
    const bomb = deflateSync(Buffer.alloc(PDF_TEXT_MAX_DECODED_BYTES + 1024 * 1024, 0), { level: 9 });
    const stored = Buffer.concat([Buffer.from([0x78, 0x01, 0x00, 0x09, 0x00, 0xf6, 0xff]), Buffer.from("endstream"), bomb.subarray(2)]);
    const r = await extractPdfText(customPdf(streamObj("/Filter /FlateDecode /Length 7 0 R", stored)));
    expect(r).toEqual({ status: "UNREADABLE", reason: "TOO_LARGE_DECODED" });
  }, 60_000);

  it("d) abgeschnittener oder fehlerhafter Flate-Strom wird konservativ gezaehlt", async () => {
    const noise = randomBytes(80_000);
    const cut = deflateSync(noise).subarray(0, 79_000);
    expect(await extractPdfText(customPdf(streamObj(`/Filter /FlateDecode /Length ${cut.length}`, cut)))).toEqual({ status: "UNREADABLE", reason: "TOO_LARGE_DECODED" });
  }, 30_000);
});

/** Flate-Daten von `total` Null-Bytes, ohne den Puffer im Testprozess anzulegen. */
async function deflateZeros(total: number): Promise<Buffer> {
  const z = createDeflate({ level: 9 });
  const out: Buffer[] = [];
  z.on("data", (b: Buffer) => out.push(b));
  const done = new Promise<void>((resolve, reject) => {
    z.on("end", resolve);
    z.on("error", reject);
  });
  const chunk = Buffer.alloc(1024 * 1024, 0);
  for (let n = 0; n < total; n += chunk.length) {
    if (!z.write(chunk)) await new Promise((r) => z.once("drain", r));
  }
  z.end();
  await done;
  return Buffer.concat(out);
}

/** Einseitiges PDF mit korrekter xref; `contents` ist das komplette Inhaltsobjekt 4 (Dict + Strom). */
function pagePdf(contents: Buffer): Uint8Array {
  const parts: Buffer[] = [Buffer.from("%PDF-1.7\n", "latin1")];
  const offsets: number[] = [];
  let len = parts[0].length;
  const add = (b: Buffer) => {
    offsets.push(len);
    parts.push(b);
    len += b.length;
  };
  add(Buffer.from("1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n", "latin1"));
  add(Buffer.from("2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n", "latin1"));
  add(Buffer.from("3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Resources << >> /Contents 4 0 R >>\nendobj\n", "latin1"));
  add(Buffer.concat([Buffer.from("4 0 obj\n", "latin1"), contents, Buffer.from("\nendobj\n", "latin1")]));
  const xref = ["xref", "0 5", "0000000000 65535 f ", ...offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n `)].join("\n");
  parts.push(Buffer.from(`${xref}\ntrailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n${len}\n%%EOF\n`, "latin1"));
  return new Uint8Array(Buffer.concat(parts));
}

describe("extractPdfText: Kindprozess mit harter Speichergrenze", () => {
  it("Bombe an der Vorpruefung vorbei (Kommentar vor 'stream', doppeltes Flate) -> Kind wird getoetet (MEMORY)", async () => {
    // 1 GiB Nullen, zweimal komprimiert: wenige KB Eingabe. Der Kommentar zwischen >> und stream verbirgt den Strom vor
    // der Vorpruefung; der PDF-Parser liest ihn als Seiteninhalt und entpackt ihn.
    const once = await deflateZeros(1024 * 1024 * 1024);
    const twice = deflateSync(once, { level: 9 });
    const contents = Buffer.concat([
      Buffer.from(`<< /Length ${twice.length} /Filter [/FlateDecode /FlateDecode] >> %versteckt\nstream\n`, "latin1"),
      twice,
      Buffer.from("\nendstream", "latin1"),
    ]);
    const pdf = pagePdf(contents);
    expect(pdf.length).toBeLessThan(200 * 1024);
    const before = process.memoryUsage().rss;
    const t0 = Date.now();
    const r = await extractPdfText(pdf, { timeoutMs: 60_000 });
    expect(r).toEqual({ status: "UNREADABLE", reason: "MEMORY" });
    expect(Date.now() - t0).toBeLessThan(60_000);
    // Der Testprozess selbst waechst nicht mit (die Bytes lagen im Kind).
    expect(process.memoryUsage().rss - before).toBeLessThan(256 * 1024 * 1024);
  }, 120_000);

  it("Kind, das Speicher belegt, wird nach Ueberschreitung getoetet (MEMORY)", async () => {
    const r = await extractPdfText(new Uint8Array([1]), {
      scriptPath: path.resolve(__dirname, "../helpers/alloc-worker.mjs"),
      timeoutMs: 20_000,
      maxRssMb: 128,
    });
    expect(r).toEqual({ status: "UNREADABLE", reason: "MEMORY" });
  }, 30_000);

  it("Kind sieht keine Umgebungsvariablen des Elternprozesses und keine geerbten Node-Flags", async () => {
    const prevSecret = process.env.OIG_TEST_GEHEIM;
    const prevOptions = process.env.NODE_OPTIONS;
    process.env.OIG_TEST_GEHEIM = "streng-geheim";
    process.env.NODE_OPTIONS = "--max-old-space-size=4096";
    try {
      const r = await extractPdfText(new Uint8Array([1]), { scriptPath: path.resolve(__dirname, "../helpers/env-child.mjs") });
      expect(r.status).toBe("OK");
      if (r.status !== "OK") return;
      const line = r.pages[0][0];
      expect(line).not.toContain("OIG_TEST_GEHEIM");
      expect(line).not.toContain("NODE_OPTIONS");
      expect(line).not.toContain("DATABASE_URL");
      expect(line).not.toContain("AUTH_SECRET");
      expect(line).toContain("--max-old-space-size=256");
      expect(line).toContain("--max-semi-space-size=16");
      expect(line).not.toContain("4096");
    } finally {
      if (prevSecret === undefined) delete process.env.OIG_TEST_GEHEIM;
      else process.env.OIG_TEST_GEHEIM = prevSecret;
      if (prevOptions === undefined) delete process.env.NODE_OPTIONS;
      else process.env.NODE_OPTIONS = prevOptions;
    }
  }, 30_000);

  it("Berechtigungsmodell: keine Dateien ausserhalb, keine Prozesse, kein Schreiben", async () => {
    const r = await extractPdfText(new Uint8Array([1]), { scriptPath: path.resolve(__dirname, "../helpers/perm-child.mjs") });
    expect(r.status).toBe("OK");
    if (r.status !== "OK") return;
    expect(r.pages[0][0]).toContain("lesen=GESPERRT paket=GESPERRT prozess=GESPERRT schreiben=GESPERRT");
  }, 30_000);

  it("Skriptverzeichnis ueber einen Symlink: Berechtigungen gelten fuer den aufgeloesten Pfad", async () => {
    const tmp = mkdtempSync(path.join(tmpdir(), "oig-perm-"));
    try {
      const link = path.join(tmp, "helfer");
      symlinkSync(path.resolve(__dirname, "../helpers"), link, "dir");
      const r = await extractPdfText(new Uint8Array([1]), { scriptPath: path.join(link, "env-child.mjs") });
      expect(r.status).toBe("OK");
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  }, 30_000);

  it("verlinktes node_modules und verlinkte Skripte (Arbeitsverzeichnis ueber Symlinks): echte PDF bleibt lesbar", async () => {
    const pdf = await makePdf((doc) => doc.text("Beispiel Dienste GmbH Rechnungsnummer RE-1 Gesamtbetrag 10,00 EUR"));
    const root = process.cwd();
    const tmp = mkdtempSync(path.join(tmpdir(), "oig-wt-"));
    try {
      mkdirSync(path.join(tmp, "src"));
      symlinkSync(path.join(root, "src", "workers"), path.join(tmp, "src", "workers"), "dir");
      symlinkSync(path.join(root, "node_modules"), path.join(tmp, "node_modules"), "dir");
      process.chdir(tmp);
      const r = await extractPdfText(pdf);
      expect(r.status).toBe("OK");
    } finally {
      process.chdir(root);
      rmSync(tmp, { recursive: true, force: true });
    }
  }, 30_000);

  it("zu grosse Ausgabe des Kindes wird verworfen (BROKEN)", async () => {
    const r = await extractPdfText(new Uint8Array([1]), { scriptPath: path.resolve(__dirname, "../helpers/flood-child.mjs") });
    expect(r).toEqual({ status: "UNREADABLE", reason: "BROKEN" });
  }, 30_000);

  it("normale PDF in einer echten Seite bleibt lesbar", async () => {
    const content = Buffer.from("BT /F1 12 Tf 10 100 Td (x) Tj ET", "latin1");
    const data = deflateSync(content);
    const r = await extractPdfText(pagePdf(Buffer.concat([Buffer.from(`<< /Length ${data.length} /Filter /FlateDecode >>\nstream\n`, "latin1"), data, Buffer.from("\nendstream", "latin1")])));
    expect(r.status === "NO_TEXT" || r.status === "OK").toBe(true);
  }, 30_000);
});

describe("extractPdfText: erste Schicht (Vorpruefung) Ergaenzungen", () => {
  const big = () => deflateSync(Buffer.alloc(PDF_TEXT_MAX_DECODED_BYTES + 1024 * 1024, 0), { level: 9 });
  const obj = (dict: string, body: Buffer): Uint8Array =>
    new Uint8Array(Buffer.from(`%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n3 0 obj\n<< ${dict} >>\nstream\n${body.toString("latin1")}\nendstream\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n`, "latin1"));

  it("/F gilt wie /Filter, /DP wie /DecodeParms", async () => {
    const b = big();
    expect(await extractPdfText(obj(`/F /FlateDecode /Length ${b.length}`, b))).toEqual({ status: "UNREADABLE", reason: "TOO_LARGE_DECODED" });
    const d = deflateSync(Buffer.from("x"));
    expect(await extractPdfText(obj(`/Filter /FlateDecode /DP << /Predictor 12 /Columns 134217728 >> /Length ${d.length}`, d))).toEqual({ status: "UNREADABLE", reason: "UNSUPPORTED_FILTER" });
  }, 60_000);

  it("doppelte Schluessel (auch /F neben /Filter, /DP neben /DecodeParms) -> BROKEN", async () => {
    const d = deflateSync(Buffer.from("x"));
    for (const dict of [
      `/Filter /DCTDecode /Filter /FlateDecode /Length ${d.length}`,
      `/F /FlateDecode /Filter /DCTDecode /Length ${d.length}`,
      `/Filter /FlateDecode /DecodeParms << >> /DP << >> /Length ${d.length}`,
      `/Filter /FlateDecode /Length ${d.length} /Length 9 0 R`,
      `/Filter /FlateDecode /DecodeParms << /Columns 1 /Columns 999999 /Predictor 12 >> /Length ${d.length}`,
    ]) {
      expect(await extractPdfText(obj(dict, d)), dict).toEqual({ status: "UNREADABLE", reason: "BROKEN" });
    }
  }, 30_000);

  it("Strings im Dict verbergen keinen Filter", async () => {
    const b = big();
    expect(await extractPdfText(obj(`/X (/Filter /DCTDecode) /Filter /FlateDecode /Length ${b.length}`, b))).toEqual({ status: "UNREADABLE", reason: "TOO_LARGE_DECODED" });
  }, 60_000);

  it("Kette Flate + Bildfilter zaehlt wie Flate; Bildfilter vor Flate und doppeltes Flate -> UNSUPPORTED_FILTER", async () => {
    const b = big();
    expect(await extractPdfText(obj(`/Filter [/FlateDecode /DCTDecode] /Length ${b.length}`, b))).toEqual({ status: "UNREADABLE", reason: "TOO_LARGE_DECODED" });
    const d = deflateSync(Buffer.from("x"));
    for (const f of ["[/DCTDecode /FlateDecode]", "[/FlateDecode /FlateDecode]"]) {
      expect(await extractPdfText(obj(`/Filter ${f} /Length ${d.length}`, d)), f).toEqual({ status: "UNREADABLE", reason: "UNSUPPORTED_FILTER" });
    }
  }, 60_000);

  it("Predictor > 1 mit /Columns > 10000 -> UNSUPPORTED_FILTER; kleine Zeilen bleiben erlaubt", async () => {
    const d = deflateSync(Buffer.from("x"));
    expect(await extractPdfText(obj(`/Filter /FlateDecode /DecodeParms << /Predictor 12 /Columns 10001 >> /Length ${d.length}`, d))).toEqual({ status: "UNREADABLE", reason: "UNSUPPORTED_FILTER" });
    expect(await extractPdfText(obj(`/Filter /FlateDecode /DecodeParms [<< /Predictor 15 /Columns 5 0 R >>] /Length ${d.length}`, d))).toEqual({ status: "UNREADABLE", reason: "UNSUPPORTED_FILTER" });
    const ok = await extractPdfText(obj(`/Filter /FlateDecode /DecodeParms << /Predictor 12 /Columns 800 >> /Length ${d.length}`, d));
    expect(ok).not.toEqual({ status: "UNREADABLE", reason: "UNSUPPORTED_FILTER" });
    const noPred = await extractPdfText(obj(`/Filter /FlateDecode /DecodeParms << /Predictor 1 /Columns 999999 >> /Length ${d.length}`, d));
    expect(noPred).not.toEqual({ status: "UNREADABLE", reason: "UNSUPPORTED_FILTER" });
  }, 30_000);
});

/** Blockiert die Event-Loop dieses Prozesses synchron (wie eine lange synchrone Arbeit im App-Prozess). */
function blockEventLoop(ms: number): void {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    // absichtlich leer
  }
}

describe("Kindprozess: Selbstwaechter und Elternwaechter", () => {
  const job = (over: Partial<ChildJob>): ChildJob => ({
    script: "pdf-text",
    input: new Uint8Array([1]),
    params: { maxPages: 5, maxChars: 20_000, maxDecodedBytes: PDF_TEXT_MAX_DECODED_BYTES, maxInputBytes: 15 * 1024 * 1024 },
    timeoutMs: 15_000,
    maxHeapMb: 256,
    maxRssMb: 256,
    maxOutputBytes: 1024 * 1024,
    ...over,
  });

  it("Selbstwaechter toetet die Bombe, waehrend die Event-Loop des Elternprozesses blockiert ist (MEMORY/GUARD)", async () => {
    const once = await deflateZeros(1024 * 1024 * 1024);
    const twice = deflateSync(once, { level: 9 });
    const pdf = pagePdf(Buffer.concat([Buffer.from(`<< /Length ${twice.length} /Filter [/FlateDecode /FlateDecode] >> %versteckt\nstream\n`, "latin1"), twice, Buffer.from("\nendstream", "latin1")]));
    // Elternwaechter blind (meldet immer 0): nur der Selbstwaechter im Kind kann die Bombe beenden.
    const pending = runChild<unknown>(job({ input: pdf, rssReader: async () => 0 }));
    await new Promise((r) => setTimeout(r, 300)); // Eingabe samt EOF zustellen, das Kind entpackt
    blockEventLoop(6_000); // Event-Loop des Elternprozesses steht in dieser Zeit
    expect(await pending).toEqual({ ok: false, reason: "MEMORY", code: "GUARD" });
  }, 60_000);

  it("Selbstwaechter beendet das Kind nach eigener Frist, auch ohne Elternprozess (TIMEOUT/GUARD)", async () => {
    const pending = runChild<unknown>(job({ scriptPath: path.resolve(__dirname, "../helpers/guard-hang-child.mjs"), timeoutMs: 200 }));
    blockEventLoop(3_500); // Frist im Kind = 200 ms + 1 s Rand
    expect(await pending).toEqual({ ok: false, reason: "TIMEOUT", code: "GUARD" });
  }, 30_000);

  it("Elternwaechter fail-closed: dreimal unlesbarer RSS -> Abbruch (MEMORY/RSS_UNREADABLE)", async () => {
    const r = await runChild<unknown>(job({ scriptPath: path.resolve(__dirname, "../helpers/hang-worker.mjs"), rssReader: async () => null }));
    expect(r).toEqual({ ok: false, reason: "MEMORY", code: "RSS_UNREADABLE" });
  }, 30_000);

  it("Elternwaechter misst nach dem exit nicht mehr (PID-Wiederverwendung): spaete Riesenwerte zaehlen nicht", async () => {
    // Die Messung kommt erst nach dem Ende des Kindes zurueck und meldet einen fremden, riesigen Prozess.
    const late = () => new Promise<number>((resolve) => setTimeout(() => resolve(64 * 1024 * 1024 * 1024), 400));
    const r = await runChild<{ pages: string[][] }>(job({ scriptPath: path.resolve(__dirname, "../helpers/env-child.mjs"), rssReader: late }));
    expect(r.ok).toBe(true);
  }, 30_000);

  it("parallele Auslesungen laufen strikt nacheinander (hoechstens ein Kind)", async () => {
    const opts = { scriptPath: path.resolve(__dirname, "../helpers/slow-child.mjs") };
    const [a, b] = await Promise.all([extractPdfText(new Uint8Array([1]), opts), extractPdfText(new Uint8Array([2]), opts)]);
    const times = [a, b].map((r) => {
      if (r.status !== "OK") throw new Error(r.status);
      const m = /RUN (\d+) (\d+)/.exec(r.pages[0][0]);
      if (!m) throw new Error("Zeile");
      return { start: Number(m[1]), end: Number(m[2]) };
    });
    times.sort((x, y) => x.start - y.start);
    expect(times[0].end).toBeLessThanOrEqual(times[1].start);
  }, 30_000);
});
