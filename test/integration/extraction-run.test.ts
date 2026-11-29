/**
 * Auslese-Dienst: lokal (E-Rechnung, PDF-Text, Bild), KI mit Attrappe, Limit, Status, Unveraenderlichkeit.
 * Testjahr 2416. Nie Netz (Transport ist injiziert).
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { dbInternal, prisma } from "@/lib/db";
import { receiveIncomingInvoice } from "@/domain/incoming/receive";
import { extractIncoming } from "@/domain/incoming/extract/run";
import { getIncomingFile } from "@/domain/incoming/files";
import { getIncomingExtractions } from "@/domain/incoming/extract/read";
import { waitForIncomingExtractionQueue } from "@/domain/incoming/extract/queue";
import { RateLimitError } from "@/lib/rate-limit";
import { INCOMING_EXTRACT_PER_MINUTE } from "@/domain/incoming/limits";
import { ExtractionError, IncomingExtractionImmutableError } from "@/domain/incoming/errors";
import type { ExtractionTransport, ExtractionTransportRequest } from "@/lib/extraction/types";
import { makePdf, tinyJpeg, tinyPng } from "../helpers/belege-pdf";

const NOW = new Date("2416-03-20T10:00:00.000Z");
const GOOD_IBAN = "DE89370400440532013000";
const OWN_IBAN = "DE02120300000000202051";
const ENDPOINT = "https://api.dienst.example/v1";
const fx = (n: string) => fs.readFileSync(path.resolve(__dirname, "../fixtures/incoming", n));

let orgId = "";
const prevHosts = process.env.EXTRACTION_HOSTS;
const prevAfter = process.env.INCOMING_EXTRACTION_AFTER_RECEIVE;
let seq = 0;

function aiBody(over: Record<string, unknown> = {}): string {
  return JSON.stringify({
    model: "modell-x",
    choices: [
      {
        message: {
          content: JSON.stringify({
            supplierName: "Muster Lieferant GmbH",
            supplierVatId: null,
            number: "KI-0001",
            issueDate: "2416-03-12",
            dueDate: null,
            currency: "EUR",
            grossCents: 11900,
            netCents: 10000,
            taxCents: 1900,
            taxes: [{ rateBasisPoints: 1900, netCents: 10000, taxCents: 1900 }],
            iban: GOOD_IBAN,
            docType: "INVOICE",
            ...over,
          }),
        },
      },
    ],
  });
}
const transportOf = (calls: ExtractionTransportRequest[], body = aiBody(), status = 200): ExtractionTransport => async (req) => {
  calls.push(req);
  return { status, body };
};

async function enableAi(over: { dailyLimit?: number; autoExtract?: boolean } = {}): Promise<void> {
  await dbInternal.extractionSettings.upsert({
    where: { orgId },
    create: { orgId, enabled: true, endpointUrl: ENDPOINT, model: "modell-x", dailyLimit: over.dailyLimit ?? 50, autoExtract: over.autoExtract ?? false },
    update: { enabled: true, endpointUrl: ENDPOINT, model: "modell-x", dailyLimit: over.dailyLimit ?? 50, autoExtract: over.autoExtract ?? false },
  });
}

async function receiveImage(): Promise<string> {
  seq++;
  const png = Buffer.concat([tinyPng(), Buffer.from(`${seq}`)]); // eindeutiger Hash je Datei
  const r = await receiveIncomingInvoice(orgId, png, { fileName: `bild-${seq}.png`, channel: "UPLOAD", actor: "tester", now: NOW });
  return r.id;
}

async function receivePdf(lines: string[]): Promise<string> {
  seq++;
  const pdf = await makePdf((doc) => {
    for (const l of lines) doc.text(l);
    doc.text(`Seite ${seq}`);
  });
  return (await receiveIncomingInvoice(orgId, pdf, { fileName: `beleg-${seq}.pdf`, channel: "UPLOAD", actor: "tester", now: NOW })).id;
}

const codeOf = async (fn: () => Promise<unknown>): Promise<string | null> => {
  try {
    await fn();
    return null;
  } catch (e) {
    return e instanceof ExtractionError ? e.code : `OTHER:${e instanceof Error ? e.name : typeof e}`;
  }
};

beforeAll(async () => {
  process.env.EXTRACTION_HOSTS = "api.dienst.example";
  orgId = (await dbInternal.organization.create({ data: { legalName: "Auslese Lauf 2416 GmbH", addressLine1: "Weg 1", postalCode: "21339", city: "Lüneburg", vatId: "DE999999999" } })).id;
});
afterAll(() => {
  if (prevHosts === undefined) delete process.env.EXTRACTION_HOSTS;
  else process.env.EXTRACTION_HOSTS = prevHosts;
  if (prevAfter === undefined) delete process.env.INCOMING_EXTRACTION_AFTER_RECEIVE;
  else process.env.INCOMING_EXTRACTION_AFTER_RECEIVE = prevAfter;
});
beforeEach(async () => {
  await dbInternal.extractionSettings.deleteMany({ where: { orgId } });
  await dbInternal.incomingExtraction.deleteMany({ where: { orgId } }); // Tageszaehler je Test neu
  await dbInternal.organization.update({ where: { id: orgId }, data: { iban: null } });
});
afterEach(() => {
  process.env.INCOMING_EXTRACTION_AFTER_RECEIVE = "0";
  vi.restoreAllMocks();
});

describe("Auslesen lokal", () => {
  it("PDF mit Text: PDF_TEXT, Nummer, Datum und Betraege", async () => {
    const id = await receivePdf([
      "Beispiel Dienste GmbH",
      "Probeweg 5",
      "21339 Lüneburg",
      "Rechnung",
      "Rechnungsnummer: RE-2416-0042",
      "Rechnungsdatum: 12.03.2416",
      "Zahlbar bis 26.03.2416",
      "Beratung 10 Std. 1.000,00",
      "Nettobetrag 1.000,00 EUR",
      "19 % MwSt 190,00 EUR",
      "Gesamtbetrag 1.190,00 EUR",
      "USt-IdNr. DE123456789",
    ]);
    const r = await extractIncoming(orgId, id, { mode: "LOCAL", trigger: "MANUAL", actor: "tester" });
    expect(r.source).toBe("PDF_TEXT");
    expect(r.status).toBe("OK");
    expect(r.suggestion).toMatchObject({ number: "RE-2416-0042", issueDate: "2416-03-12", dueDate: "2416-03-26", grossCents: 119000, netCents: 100000, taxCents: 19000 });
    const { rows, merged } = await getIncomingExtractions(orgId, id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ source: "PDF_TEXT", status: "OK", trigger: "MANUAL", createdBy: "tester", pages: 1 });
    expect(merged.fields.number?.origin).toBe("PDF_TEXT");
  }, 60_000);

  it("Bild: EMPTY NO_TEXT", async () => {
    const id = await receiveImage();
    const r = await extractIncoming(orgId, id, { mode: "LOCAL", trigger: "AUTO", actor: "tester" });
    expect(r).toMatchObject({ source: "PDF_TEXT", status: "EMPTY", reason: "NO_TEXT", suggestion: null });
    expect(r.hints).toContain("NO_TEXT");
  });

  it("E-Rechnung: nach der Annahme legt die Warteschlange eine EINVOICE-Zeile an", async () => {
    process.env.INCOMING_EXTRACTION_AFTER_RECEIVE = "1";
    const bytes = Buffer.from(fx("gen-base-ubl.xml").toString("utf8").replace("?>", `?><!-- lauf-${Date.now()} -->`), "utf8");
    const rec = await receiveIncomingInvoice(orgId, bytes, { fileName: "e.xml", channel: "UPLOAD", actor: "tester", now: NOW });
    await waitForIncomingExtractionQueue();
    const { rows } = await getIncomingExtractions(orgId, rec.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ source: "EINVOICE", trigger: "RECEIVE", createdBy: "tester" });
    expect(["OK", "IMPLAUSIBLE"]).toContain(rows[0].status);
    expect(rows[0].suggestion?.number).toBe(rec.number);
    // Nichts an der Rechnung veraendert, kein zweiter Lauf der Warteschlange.
    await waitForIncomingExtractionQueue();
    expect(await dbInternal.incomingExtraction.count({ where: { incomingInvoiceId: rec.id } })).toBe(1);
  });

  it("die Annahme schlaegt nicht fehl, wenn das Auslesen fehlschlaegt", async () => {
    process.env.INCOMING_EXTRACTION_AFTER_RECEIVE = "1";
    const err = vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.spyOn(dbInternal.incomingExtraction, "create").mockRejectedValue(new Error("Platte voll"));
    const png = Buffer.concat([tinyPng(), Buffer.from("fehler")]);
    const rec = await receiveIncomingInvoice(orgId, png, { fileName: "f.png", channel: "UPLOAD", actor: "tester", now: NOW });
    await waitForIncomingExtractionQueue();
    expect(rec.id).toBeTruthy();
    expect(await dbInternal.incomingInvoice.count({ where: { id: rec.id } })).toBe(1);
    expect(err).toHaveBeenCalled();
    expect(JSON.stringify(err.mock.calls)).not.toContain("Platte voll\n");
  });

  it("Status APPROVED: STATUS_LOCKED", async () => {
    const id = await receiveImage();
    await dbInternal.incomingInvoice.update({ where: { id }, data: { status: "APPROVED" } });
    expect(await codeOf(() => extractIncoming(orgId, id, { mode: "LOCAL", trigger: "AUTO", actor: "t" }))).toBe("STATUS_LOCKED");
    await enableAi();
    expect(await codeOf(() => extractIncoming(orgId, id, { mode: "AI", trigger: "AUTO", actor: "t", transport: transportOf([]) }))).toBe("STATUS_LOCKED");
    expect(await dbInternal.incomingExtraction.count({ where: { incomingInvoiceId: id } })).toBe(0);
  });

  it("Zeilen sind unveraenderlich (Guard)", async () => {
    const id = await receiveImage();
    const r = await extractIncoming(orgId, id, { mode: "LOCAL", trigger: "AUTO", actor: "t" });
    await expect(prisma.incomingExtraction.update({ where: { id: r.id }, data: { status: "OK" } })).rejects.toThrow(IncomingExtractionImmutableError);
    await expect(prisma.incomingExtraction.deleteMany({ where: { id: r.id } })).rejects.toThrow(IncomingExtractionImmutableError);
  });
});

describe("Auslesen mit KI", () => {
  it("E-Rechnung: E_INVOICE_AUTHORITATIVE, ohne Aufruf und ohne Zeile", async () => {
    await enableAi();
    const bytes = Buffer.from(fx("gen-base-ubl.xml").toString("utf8").replace("?>", `?><!-- ki-${Date.now()} -->`), "utf8");
    const rec = await receiveIncomingInvoice(orgId, bytes, { fileName: "e2.xml", channel: "UPLOAD", actor: "tester", now: NOW });
    const calls: ExtractionTransportRequest[] = [];
    expect(await codeOf(() => extractIncoming(orgId, rec.id, { mode: "AI", trigger: "AUTO", actor: "t", transport: transportOf(calls) }))).toBe("E_INVOICE_AUTHORITATIVE");
    expect(calls).toHaveLength(0);
    expect(await dbInternal.incomingExtraction.count({ where: { incomingInvoiceId: rec.id } })).toBe(0);
  });

  it("nicht eingeschaltet: NOT_ENABLED; Host nicht (mehr) freigegeben: HOST_NOT_ALLOWED", async () => {
    const id = await receiveImage();
    const calls: ExtractionTransportRequest[] = [];
    expect(await codeOf(() => extractIncoming(orgId, id, { mode: "AI", trigger: "AUTO", actor: "t", transport: transportOf(calls) }))).toBe("NOT_ENABLED");
    await enableAi();
    process.env.EXTRACTION_HOSTS = "anderer.example";
    try {
      expect(await codeOf(() => extractIncoming(orgId, id, { mode: "AI", trigger: "AUTO", actor: "t", transport: transportOf(calls) }))).toBe("HOST_NOT_ALLOWED");
    } finally {
      process.env.EXTRACTION_HOSTS = "api.dienst.example";
    }
    expect(calls).toHaveLength(0);
  });

  it("Bild: AI-Zeile mit IBAN im Vorschlag, die Rechnung bleibt unveraendert", async () => {
    await enableAi();
    const id = await receiveImage();
    const before = await dbInternal.incomingInvoice.findUniqueOrThrow({ where: { id } });
    const calls: ExtractionTransportRequest[] = [];
    const r = await extractIncoming(orgId, id, { mode: "AI", trigger: "API", actor: "tester", transport: transportOf(calls) });
    expect(r).toMatchObject({ source: "AI", status: "OK", reason: null });
    expect(r.suggestion?.iban).toBe(GOOD_IBAN);
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(`${ENDPOINT}/chat/completions`);
    expect(calls[0].body).toContain("data:image/png;base64,");
    const row = await dbInternal.incomingExtraction.findUniqueOrThrow({ where: { id: r.id } });
    expect(row).toMatchObject({ model: "modell-x", endpointHost: "api.dienst.example", pages: 1, trigger: "API", createdBy: "tester" });
    expect(row.bytesSent).toBeGreaterThan(0);
    const after = await dbInternal.incomingInvoice.findUniqueOrThrow({ where: { id } });
    expect(after).toEqual(before);
    expect(after.manualJson).toBeNull();
  });

  it("Bild-Originale gehen ohne EXIF/XMP/Textchunks an den Dienst; das Original im Archiv bleibt unveraendert", async () => {
    await enableAi();
    const calls: ExtractionTransportRequest[] = [];
    const t = transportOf(calls);
    const secret = "GPS-52.4N-10.7E-Kamera-X";
    // JPEG mit APP1 (EXIF) und COM direkt hinter dem SOI.
    seq++;
    const jpg = tinyJpeg(seq);
    const app1 = Buffer.from(`Exif\0\0${secret}`, "latin1");
    const head = Buffer.alloc(4);
    head.writeUInt16BE(0xffe1, 0);
    head.writeUInt16BE(app1.length + 2, 2);
    const com = Buffer.concat([Buffer.from([0xff, 0xfe, 0x00, 0x0c]), Buffer.from(secret.slice(0, 10), "latin1")]);
    const withExif = Buffer.concat([jpg.subarray(0, 2), head, app1, com, jpg.subarray(2)]);
    const jpgId = (await receiveIncomingInvoice(orgId, withExif, { fileName: "foto.jpg", channel: "UPLOAD", actor: "t", now: NOW })).id;
    await extractIncoming(orgId, jpgId, { mode: "AI", trigger: "AUTO", actor: "t", transport: t });
    // PNG mit tEXt-Chunk vor IDAT.
    seq++;
    const png = tinyPng();
    const textBody = Buffer.from(`Comment\0${secret}${seq}`, "latin1");
    const th = Buffer.alloc(8);
    th.writeUInt32BE(textBody.length, 0);
    th.write("tEXt", 4, "latin1");
    const textChunk = Buffer.concat([th, textBody, Buffer.alloc(4)]);
    const withText = Buffer.concat([png.subarray(0, 33), textChunk, png.subarray(33)]);
    const pngId = (await receiveIncomingInvoice(orgId, withText, { fileName: "foto.png", channel: "UPLOAD", actor: "t", now: NOW })).id;
    await extractIncoming(orgId, pngId, { mode: "AI", trigger: "AUTO", actor: "t", transport: t });
    expect(calls).toHaveLength(2);
    for (const c of calls) {
      const b64 = /base64,([A-Za-z0-9+/=]+)/.exec(c.body)?.[1] ?? "";
      const sent = Buffer.from(b64, "base64");
      expect(sent.length).toBeGreaterThan(8);
      expect(sent.toString("latin1")).not.toContain("GPS-52");
      expect(sent.toString("latin1")).not.toContain("Exif");
    }
    // Archiv: Original unveraendert (EXIF noch enthalten).
    const kept = await getIncomingFile(orgId, jpgId, "original");
    expect(kept.bytes.equals(withExif)).toBe(true);
  });

  it("PDF mit Text: Textblock; PDF ohne Text mit JPEG: Bilder; PDF ohne beides: NO_CONTENT", async () => {
    await enableAi();
    const calls: ExtractionTransportRequest[] = [];
    const t = transportOf(calls);
    const textId = await receivePdf(["Beispiel Dienste GmbH", "Rechnung Nummer RE-1", "Gesamtbetrag 119,00 EUR vom 12.03.2416", "Probeweg 5 Lüneburg"]);
    await extractIncoming(orgId, textId, { mode: "AI", trigger: "AUTO", actor: "t", transport: t });
    expect(calls[0].body).toContain("<beleg>");
    expect(calls[0].body).not.toContain("image_url\\\":{");

    seq++;
    const scan = await makePdf((doc) => doc.image(tinyJpeg(seq), 50, 50, { width: 100 }));
    const scanId = (await receiveIncomingInvoice(orgId, scan, { fileName: "scan.pdf", channel: "UPLOAD", actor: "t", now: NOW })).id;
    const r2 = await extractIncoming(orgId, scanId, { mode: "AI", trigger: "AUTO", actor: "t", transport: t });
    expect(r2.status).toBe("OK");
    expect(calls[1].body).toContain("data:image/jpeg;base64,");

    seq++;
    const blank = await makePdf((doc) => doc.rect(10, 10, 20, 20).stroke(), {});
    const blankId = (await receiveIncomingInvoice(orgId, Buffer.concat([Buffer.from(blank), Buffer.from(`\n% ${seq}\n`)]), { fileName: "leer.pdf", channel: "UPLOAD", actor: "t", now: NOW })).id;
    const r3 = await extractIncoming(orgId, blankId, { mode: "AI", trigger: "AUTO", actor: "t", transport: t });
    expect(r3).toMatchObject({ status: "FAILED", reason: "NO_CONTENT" });
    expect(calls).toHaveLength(2);
  }, 90_000);

  it("Tageslimit 2: der dritte Aufruf ist LIMIT_REACHED, FAILED zaehlt mit", async () => {
    await enableAi({ dailyLimit: 2 });
    const id = await receiveImage();
    const calls: ExtractionTransportRequest[] = [];
    const ok = await extractIncoming(orgId, id, { mode: "AI", trigger: "AUTO", actor: "t", transport: transportOf(calls) });
    expect(ok.status).toBe("OK");
    const bad = await extractIncoming(orgId, id, { mode: "AI", trigger: "AUTO", actor: "t", transport: transportOf(calls, "{}", 500) });
    expect(bad).toMatchObject({ status: "FAILED", reason: "SERVER" });
    expect(await codeOf(() => extractIncoming(orgId, id, { mode: "AI", trigger: "AUTO", actor: "t", transport: transportOf(calls) }))).toBe("LIMIT_REACHED");
    expect(calls).toHaveLength(2);
  });

  it("gleichzeitige Aufrufe halten das Limit ein (je Firma seriell)", async () => {
    await enableAi({ dailyLimit: 2 });
    const id = await receiveImage();
    const calls: ExtractionTransportRequest[] = [];
    const results = await Promise.allSettled([1, 2, 3, 4].map(() => extractIncoming(orgId, id, { mode: "AI", trigger: "AUTO", actor: "t", transport: transportOf(calls) })));
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(2);
    expect(calls).toHaveLength(2);
  });

  it("eigene IBAN in der Antwort: entfernt, Hinweis IBAN_OWN", async () => {
    await enableAi();
    await dbInternal.organization.update({ where: { id: orgId }, data: { iban: OWN_IBAN } });
    const id = await receiveImage();
    const r = await extractIncoming(orgId, id, { mode: "AI", trigger: "AUTO", actor: "t", transport: transportOf([], aiBody({ iban: OWN_IBAN })) });
    expect(r.suggestion?.iban).toBeNull();
    expect(r.hints).toContain("IBAN_OWN");
    const row = await dbInternal.incomingExtraction.findUniqueOrThrow({ where: { id: r.id } });
    expect(row.suggestionJson).not.toContain(OWN_IBAN);
  });

  it("Summen passen nicht: IMPLAUSIBLE mit SUM_MISMATCH, Werte bleiben sichtbar", async () => {
    await enableAi();
    const id = await receiveImage();
    const r = await extractIncoming(orgId, id, { mode: "AI", trigger: "AUTO", actor: "t", transport: transportOf([], aiBody({ grossCents: 99900 })) });
    expect(r.status).toBe("IMPLAUSIBLE");
    expect(r.hints).toContain("SUM_MISMATCH");
    expect(r.suggestion?.grossCents).toBe(99900);
  });

  it("Zusammenfuehrung: KI-Feld schlaegt Text, fehlender KI-Wert laesst den Text stehen", async () => {
    await enableAi();
    const id = await receivePdf(["Beispiel Dienste GmbH", "Rechnungsnummer: RE-2416-7", "Rechnungsdatum: 12.03.2416", "Gesamtbetrag 119,00 EUR", "Nettobetrag 100,00 EUR", "19 % MwSt 19,00 EUR"]);
    await extractIncoming(orgId, id, { mode: "LOCAL", trigger: "AUTO", actor: "t" });
    await extractIncoming(orgId, id, { mode: "AI", trigger: "AUTO", actor: "t", transport: transportOf([], aiBody({ number: null, supplierName: "Aus der KI" })) });
    const { merged } = await getIncomingExtractions(orgId, id);
    expect(merged.fields.supplierName).toMatchObject({ value: "Aus der KI", origin: "AI" });
    expect(merged.fields.number).toMatchObject({ value: "RE-2416-7", origin: "PDF_TEXT" });
  }, 60_000);

  it("manuelle Aufrufe sind je Firma auf INCOMING_EXTRACT_PER_MINUTE je Minute begrenzt", async () => {
    const own = (await dbInternal.organization.create({ data: { legalName: "Auslese Rate 2416 GmbH", addressLine1: "Weg 3", postalCode: "21339", city: "Lüneburg" } })).id;
    seq++;
    const png = Buffer.concat([tinyPng(), Buffer.from(`rate${seq}`)]);
    const id = (await receiveIncomingInvoice(own, png, { fileName: "r.png", channel: "UPLOAD", actor: "t", now: NOW })).id;
    for (let i = 0; i < INCOMING_EXTRACT_PER_MINUTE; i++) await extractIncoming(own, id, { mode: "LOCAL", trigger: i % 2 === 0 ? "API" : "MCP", actor: "t" });
    await expect(extractIncoming(own, id, { mode: "LOCAL", trigger: "MANUAL", actor: "t" })).rejects.toThrow(RateLimitError);
    // Automatische Laeufe zaehlen nicht.
    await expect(extractIncoming(own, id, { mode: "LOCAL", trigger: "AUTO", actor: "t" })).resolves.toMatchObject({ status: "EMPTY" });
  });

  it("fremde Firma: nicht gefunden", async () => {
    const id = await receiveImage();
    const other = (await dbInternal.organization.create({ data: { legalName: "Fremd 2416 GmbH", addressLine1: "Weg 2", postalCode: "21339", city: "Lüneburg" } })).id;
    await expect(extractIncoming(other, id, { mode: "LOCAL", trigger: "AUTO", actor: "t" })).rejects.toThrow(/nicht gefunden/);
    await expect(getIncomingExtractions(other, id)).rejects.toThrow(/nicht gefunden/);
  });
});
