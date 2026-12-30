/**
 * Scheduler-Job "extraction": Nachholen der lokalen Auslesung (7 Tage) und automatische KI-Auslesung im Tageslimit.
 * Testjahr 2416 (August), nie Netz.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { dbInternal } from "@/lib/db";
import { receiveIncomingInvoice } from "@/domain/incoming/receive";
import { runExtractionJob } from "@/domain/incoming/extract/job";
import { queueIncomingExtraction, waitForIncomingExtractionQueue } from "@/domain/incoming/extract/queue";
import { runScheduledJobs } from "@/domain/scheduler/runner";
import { ExtractionError } from "@/domain/incoming/errors";
import type { ExtractionTransport, ExtractionTransportRequest } from "@/lib/extraction/types";
import { resetRateLimits } from "@/lib/rate-limit";
import { tinyPng } from "../helpers/belege-pdf";

const T0 = new Date("2416-08-10T10:00:00.000Z");
const day = (d: number) => new Date(T0.getTime() + d * 86_400_000);
const ENDPOINT = "https://api.dienst.example/v1";

let orgId = "";
let seq = 0;
const prevHosts = process.env.EXTRACTION_HOSTS;

const calls: ExtractionTransportRequest[] = [];
const transport: ExtractionTransport = async (req) => {
  calls.push(req);
  return {
    status: 200,
    body: JSON.stringify({
      model: "modell-x",
      choices: [{ message: { content: JSON.stringify({ supplierName: "Muster GmbH", supplierVatId: null, number: "J-1", issueDate: "2416-08-01", dueDate: null, currency: "EUR", grossCents: 1190, netCents: 1000, taxCents: 190, taxes: [{ rateBasisPoints: 1900, netCents: 1000, taxCents: 190 }], iban: null, docType: "INVOICE" }) } }],
    }),
  };
};

async function receiveImage(at: Date, org = orgId): Promise<string> {
  if (seq % 20 === 0) resetRateLimits(); // Annahme-Limit (30/min) ist hier nicht Gegenstand
  seq++;
  const png = Buffer.concat([tinyPng(), Buffer.from(`job${seq}`)]);
  return (await receiveIncomingInvoice(org, png, { fileName: `b${seq}.png`, channel: "UPLOAD", actor: "tester", now: at })).id;
}
const count = (where: object) => dbInternal.incomingExtraction.count({ where: { orgId, ...where } });
async function settings(over: { enabled?: boolean; autoExtract: boolean; dailyLimit?: number }): Promise<void> {
  const data = { enabled: over.enabled ?? true, autoExtract: over.autoExtract, endpointUrl: ENDPOINT, model: "modell-x", dailyLimit: over.dailyLimit ?? 50 };
  await dbInternal.extractionSettings.upsert({ where: { orgId }, create: { orgId, ...data }, update: data });
}

beforeAll(async () => {
  process.env.EXTRACTION_HOSTS = "api.dienst.example";
  orgId = (await dbInternal.organization.create({ data: { legalName: "Auslese Job 2416 GmbH", addressLine1: "Weg 1", postalCode: "21339", city: "Lüneburg" } })).id;
});
afterAll(() => {
  if (prevHosts === undefined) delete process.env.EXTRACTION_HOSTS;
  else process.env.EXTRACTION_HOSTS = prevHosts;
});
beforeEach(async () => {
  calls.length = 0;
  await dbInternal.extractionSettings.deleteMany({ where: { orgId } });
  await dbInternal.incomingExtraction.deleteMany({ where: { orgId } });
  await dbInternal.incomingInvoice.updateMany({ where: { orgId }, data: { status: "APPROVED" } }); // Belege frueherer Tests ausser Reichweite
});

describe("Job extraction", () => {
  it("ohne autoExtract: nur lokales Nachholen, kein KI-Aufruf; zweiter Lauf ohne neue Zeilen", async () => {
    await settings({ autoExtract: false });
    const a = await receiveImage(day(0));
    const b = await receiveImage(day(1));
    const now = day(2);
    const s = await runExtractionJob(now, { transport });
    expect(s).toMatchObject({ local: 2, ai: 0, failed: 0 });
    expect(calls).toHaveLength(0);
    expect(await count({ source: "PDF_TEXT", incomingInvoiceId: { in: [a, b] } })).toBe(2);
    expect(await count({})).toBe(2);
    const again = await runExtractionJob(now, { transport });
    expect(again).toMatchObject({ local: 0, ai: 0 });
    expect(await count({})).toBe(2);
  });

  it("mit autoExtract: genau ein KI-Aufruf je Beleg, kein zweiter Lauf", async () => {
    await settings({ autoExtract: true });
    const ids = [await receiveImage(day(0)), await receiveImage(day(0))];
    const now = day(1);
    const s = await runExtractionJob(now, { transport });
    expect(s).toMatchObject({ local: 2, ai: 2 });
    expect(calls).toHaveLength(2);
    for (const id of ids) expect(await count({ incomingInvoiceId: id, source: "AI" })).toBe(1);
    expect(await dbInternal.incomingExtraction.findFirst({ where: { orgId, source: "AI" }, select: { trigger: true, createdBy: true } })).toEqual({ trigger: "AUTO", createdBy: "scheduler" });
    await runExtractionJob(now, { transport });
    expect(calls).toHaveLength(2);
    expect(await count({})).toBe(4);
  });

  it("Tageslimit: nur so viele Aufrufe wie erlaubt", async () => {
    await settings({ autoExtract: true, dailyLimit: 2 });
    for (let i = 0; i < 3; i++) await receiveImage(day(0));
    const s = await runExtractionJob(day(1), { transport });
    expect(s.ai).toBe(2);
    expect(s.stopped).toBe(1);
    expect(calls).toHaveLength(2);
    expect(await count({ source: "AI" })).toBe(2);
    // Auch ein Folgelauf bleibt im Limit.
    await runExtractionJob(day(1), { transport });
    expect(calls).toHaveLength(2);
  });

  it("Belege aelter als 7 Tage und frische (unter 2 Minuten) bleiben unberuehrt", async () => {
    await settings({ autoExtract: true });
    const old = await receiveImage(day(-8));
    const fresh = await receiveImage(new Date(day(0).getTime() - 60_000));
    await runExtractionJob(day(0), { transport });
    expect(await count({ incomingInvoiceId: { in: [old, fresh] } })).toBe(0);
    expect(calls).toHaveLength(0);
  });

  it("KI aus oder Host nicht freigegeben: keine KI-Aufrufe, lokal wird trotzdem nachgeholt", async () => {
    await settings({ autoExtract: true, enabled: false });
    await receiveImage(day(0));
    expect(await runExtractionJob(day(1), { transport })).toMatchObject({ local: 1, ai: 0 });
    await settings({ autoExtract: true });
    process.env.EXTRACTION_HOSTS = "anderer.example";
    try {
      await receiveImage(day(0));
      expect((await runExtractionJob(day(1), { transport })).ai).toBe(0);
    } finally {
      process.env.EXTRACTION_HOSTS = "api.dienst.example";
    }
    expect(calls).toHaveLength(0);
  });

  it("vollstaendiger lokaler Vorschlag: keine KI (nur bei unvollstaendigen Belegen)", async () => {
    await settings({ autoExtract: true });
    const id = await receiveImage(day(0));
    // Vollstaendige lokale Zeile (Lieferant, Datum, Brutto) vorab anlegen.
    await dbInternal.incomingExtraction.create({
      data: {
        orgId,
        incomingInvoiceId: id,
        source: "PDF_TEXT",
        status: "OK",
        suggestionJson: JSON.stringify({ supplierName: "A GmbH", supplierVatId: null, number: "1", issueDate: "2416-08-01", dueDate: null, currency: "EUR", grossCents: 100, netCents: null, taxCents: null, taxes: [], iban: null, docType: null }),
        trigger: "RECEIVE",
        createdBy: "t",
      },
    });
    await runExtractionJob(day(1), { transport });
    expect(calls).toHaveLength(0);
  });

  it("mehr als 100 lokal vollstaendige Altbelege verdraengen einen neuen Beleg nicht", async () => {
    await settings({ autoExtract: true });
    const full = JSON.stringify({ supplierName: "A GmbH", supplierVatId: null, number: "1", issueDate: "2416-08-01", dueDate: null, currency: "EUR", grossCents: 100, netCents: null, taxCents: null, taxes: [], iban: null, docType: null });
    const olds: string[] = [];
    for (let i = 0; i < 105; i++) olds.push(await receiveImage(day(0)));
    await dbInternal.incomingExtraction.createMany({
      data: olds.map((id) => ({ orgId, incomingInvoiceId: id, source: "PDF_TEXT", status: "OK", suggestionJson: full, trigger: "RECEIVE", createdBy: "t" })),
    });
    const fresh = await receiveImage(day(1));
    const s = await runExtractionJob(day(2), { transport });
    expect(s.ai).toBe(1);
    expect(calls).toHaveLength(1);
    expect(await count({ incomingInvoiceId: fresh, source: "AI" })).toBe(1);
  }, 60_000);

  it("Dienstfehler (Zeitablauf): die Serie der Firma endet nach dem ersten Fehlversuch", async () => {
    await settings({ autoExtract: true });
    for (let i = 0; i < 3; i++) await receiveImage(day(0));
    let n = 0;
    const hanging: ExtractionTransport = async () => {
      n++;
      throw new ExtractionError("TIMEOUT");
    };
    const s = await runExtractionJob(day(1), { transport: hanging });
    expect(n).toBe(1);
    expect(s.stopped).toBe(1);
    expect(await count({ source: "AI", status: "FAILED", reason: "TIMEOUT" })).toBe(1);
  });

  it("Gesamtzeitgrenze je Lauf: nach Ablauf kein weiterer KI-Aufruf, der Job kehrt zurueck", async () => {
    await settings({ autoExtract: true });
    for (let i = 0; i < 4; i++) await receiveImage(day(0));
    let n = 0;
    const slow: ExtractionTransport = async (req) => {
      n++;
      await new Promise((r) => setTimeout(r, 1200));
      return transport(req);
    };
    // Grenze weit ueber der Vorarbeit des Laufs, damit sie auch auf ausgelasteten Rechnern erst im Aufruf ablaeuft.
    const s = await runExtractionJob(day(1), { transport: slow, maxRunMs: 1000 });
    expect(n).toBe(1);
    expect(s.ai).toBe(1);
    expect(s.stopped).toBe(1); // genau einmal, auch wenn weitere Firmen mit Automatik folgen
  });

  it("Je Lauf hoechstens AUTO_EXTRACT_BATCH Belege (hier ueber batch)", async () => {
    await settings({ autoExtract: false });
    for (let i = 0; i < 3; i++) await receiveImage(day(0));
    expect((await runExtractionJob(day(1), { transport, batch: 2 })).local).toBe(2);
    expect((await runExtractionJob(day(1), { transport, batch: 2 })).local).toBe(1);
  });

  it("Warteschlange der Annahme: lokal, bei Automatik danach KI genau einmal", async () => {
    await settings({ autoExtract: true });
    // Die Warteschlange nutzt den echten Transport nicht: ohne Netz scheitert der Aufruf, die Zeile bleibt als FAILED.
    process.env.INCOMING_EXTRACTION_AFTER_RECEIVE = "1";
    try {
      const id = await receiveImage(day(0));
      await waitForIncomingExtractionQueue();
      expect(await count({ incomingInvoiceId: id, source: "PDF_TEXT" })).toBe(1);
      expect(await count({ incomingInvoiceId: id, source: "AI" })).toBe(1);
      expect(await dbInternal.incomingExtraction.findFirstOrThrow({ where: { orgId, incomingInvoiceId: id, source: "AI" }, select: { status: true, reason: true } })).toEqual({ status: "FAILED", reason: "NETWORK_BLOCKED" });
      queueIncomingExtraction(id);
      await waitForIncomingExtractionQueue();
      expect(await count({ incomingInvoiceId: id })).toBe(2);
    } finally {
      process.env.INCOMING_EXTRACTION_AFTER_RECEIVE = "0";
    }
  });

  it("laeuft als Scheduler-Job \"extraction\" mit Zusammenfassung ohne Inhalte", async () => {
    await settings({ autoExtract: false });
    await receiveImage(day(0));
    const [r] = await runScheduledJobs({ jobs: ["extraction"], trigger: "MANUAL", now: day(1) });
    expect(r).toMatchObject({ job: "extraction", ok: true });
    expect(r.summary).toMatchObject({ local: 1, ai: 0, failed: 0, stopped: 0 });
  });
});
