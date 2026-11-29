/**
 * Belege (SQLite): Bestandszeilen erhalten docType INVOICE, Standardwerte der KI-Einstellungen,
 * Eindeutigkeit je Firma, Fremdschluessel. Testjahr 2410.
 */
import { beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { dbInternal } from "@/lib/db";
import { CREDIT_TYPE_CODES } from "@/domain/incoming/payment-instruction";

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

  it("Bestandsumstellung der Migration: E-Rechnungs-Gutschriften werden CREDIT_NOTE, der Rest bleibt INVOICE (SQLite = Postgres)", async () => {
    const dir = path.resolve(__dirname, "../..");
    const sqlite = fs.readFileSync(path.join(dir, "prisma/migrations/20261214090000_belege/migration.sql"), "utf8");
    const pg = fs.readFileSync(path.join(dir, "prisma/migrations-postgres/20261214090100_belege/migration.sql"), "utf8");
    const stmt = (sql: string): string => /UPDATE "IncomingInvoice"[^;]*;/.exec(sql)?.[0].replace(/\s+/g, " ") ?? "";
    expect(stmt(sqlite)).not.toBe("");
    expect(stmt(sqlite)).toBe(stmt(pg));
    // Codes der Migration = Codes der Anwendung.
    const codes = [...stmt(sqlite).matchAll(/'(\d{3})'/g)].map((m) => m[1]);
    expect(new Set(codes)).toEqual(CREDIT_TYPE_CODES);
    const mk = (id: string, kind: string, typeCode: string | null, n: number) =>
      dbInternal.incomingInvoice.create({
        data: {
          id, orgId, receivedAt: new Date("2410-02-04T10:00:00.000Z"), channel: "UPLOAD", originalFileName: `${id}.xml`, originalMime: "application/xml", originalSize: 10,
          originalSha256: String(n).repeat(64).slice(0, 64), originalPath: `incoming/x/2410/${id}`, kind, typeCode, createdBy: "tester",
        },
        select: { id: true },
      });
    await mk("mig-gu", "EINVOICE", "381", 1);
    await mk("mig-re", "EINVOICE", "380", 2);
    await mk("mig-hy", "HYBRID", "396", 3);
    await mk("mig-so", "OTHER", "381", 4);
    await dbInternal.$executeRawUnsafe(stmt(sqlite));
    const rows = await dbInternal.incomingInvoice.findMany({ where: { id: { in: ["mig-gu", "mig-re", "mig-hy", "mig-so"] } }, select: { id: true, docType: true }, orderBy: { id: "asc" } });
    expect(rows).toEqual([
      { id: "mig-gu", docType: "CREDIT_NOTE" },
      { id: "mig-hy", docType: "CREDIT_NOTE" },
      { id: "mig-re", docType: "INVOICE" },
      { id: "mig-so", docType: "INVOICE" },
    ]);
  });
});
