/**
 * Belege (SQLite): Bestandszeilen erhalten docType INVOICE, Standardwerte der KI-Einstellungen,
 * Eindeutigkeit je Firma, Fremdschluessel. Testjahr 2410.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { dbInternal } from "@/lib/db";

let orgId = "";
let incomingId = "";

beforeAll(async () => {
  const org = await dbInternal.organization.create({
    data: { legalName: "Belege-Schema GmbH", addressLine1: "Weg 1", postalCode: "12345", city: "Teststadt" },
    select: { id: true },
  });
  orgId = org.id;
  const row = await dbInternal.incomingInvoice.create({
    data: {
      orgId,
      receivedAt: new Date("2410-02-03T10:00:00.000Z"),
      channel: "UPLOAD",
      originalFileName: "bestand.pdf",
      originalMime: "application/pdf",
      originalSize: 10,
      originalSha256: "c".repeat(64),
      originalPath: "incoming/x/2410/c.pdf",
      kind: "OTHER",
      createdBy: "tester",
    },
    select: { id: true },
  });
  incomingId = row.id;
});

describe("Schema der Belege", () => {
  it("Zeile ohne docType erhaelt INVOICE", async () => {
    const row = await dbInternal.incomingInvoice.findUniqueOrThrow({ where: { id: incomingId }, select: { docType: true } });
    expect(row.docType).toBe("INVOICE");
  });

  it("ExtractionSettings: Standardwerte, eine Zeile je Firma", async () => {
    const s = await dbInternal.extractionSettings.create({ data: { orgId }, select: { enabled: true, autoExtract: true, dailyLimit: true, maxPages: true, apiKeyEnc: true, lastTestOk: true } });
    expect(s).toEqual({ enabled: false, autoExtract: false, dailyLimit: 50, maxPages: 3, apiKeyEnc: null, lastTestOk: null });
    await expect(dbInternal.extractionSettings.create({ data: { orgId }, select: { id: true } })).rejects.toThrow();
  });

  it("IncomingExtraction: Standardwerte, Fremdschluessel auf fehlende Rechnung scheitert", async () => {
    const e = await dbInternal.incomingExtraction.create({
      data: { orgId, incomingInvoiceId: incomingId, source: "AI", status: "OK", trigger: "MANUAL", createdBy: "tester" },
      select: { hintsJson: true, pages: true, bytesSent: true, durationMs: true, suggestionJson: true },
    });
    expect(e).toEqual({ hintsJson: "[]", pages: 0, bytesSent: 0, durationMs: 0, suggestionJson: null });
    await expect(
      dbInternal.incomingExtraction.create({
        data: { orgId, incomingInvoiceId: "gibt-es-nicht", source: "AI", status: "OK", trigger: "MANUAL", createdBy: "tester" },
        select: { id: true },
      }),
    ).rejects.toThrow();
  });
});
