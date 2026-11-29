/**
 * Belege — Ausleseprotokoll (`IncomingExtraction`) ist append-only; `docType` der Eingangsrechnung
 * ist aenderbar, die Hashes bleiben gesperrt (Guard in src/lib/db.ts). Testjahr 2410.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { dbInternal, prisma } from "@/lib/db";

let orgId = "";
let incomingId = "";

beforeAll(async () => {
  const org = await dbInternal.organization.create({
    data: { legalName: "Auslese-Guard GmbH", addressLine1: "Weg 1", postalCode: "12345", city: "Teststadt" },
    select: { id: true },
  });
  orgId = org.id;
  const row = await dbInternal.incomingInvoice.create({
    data: {
      orgId,
      receivedAt: new Date("2410-01-02T10:00:00.000Z"),
      channel: "UPLOAD",
      originalFileName: "beleg.png",
      originalMime: "image/png",
      originalSize: 10,
      originalSha256: "a".repeat(64),
      originalPath: "incoming/x/2410/a.png",
      kind: "OTHER",
      createdBy: "tester",
    },
    select: { id: true },
  });
  incomingId = row.id;
});

describe("IncomingExtraction-Guard", () => {
  it("create erlaubt; update/updateMany/updateManyAndReturn/upsert/delete/deleteMany verboten", async () => {
    const data = { orgId, incomingInvoiceId: incomingId, source: "PDF_TEXT", status: "OK", trigger: "MANUAL", createdBy: "tester" };
    const row = await prisma.incomingExtraction.create({ data, select: { id: true } });
    const re = /unveraenderlich/;
    await expect(prisma.incomingExtraction.update({ where: { id: row.id }, data: { status: "FAILED" } })).rejects.toThrow(re);
    await expect(prisma.incomingExtraction.updateMany({ where: { id: row.id }, data: { status: "FAILED" } })).rejects.toThrow(re);
    await expect(prisma.incomingExtraction.updateManyAndReturn({ where: { id: row.id }, data: { status: "FAILED" } })).rejects.toThrow(re);
    await expect(prisma.incomingExtraction.upsert({ where: { id: row.id }, create: { ...data }, update: { status: "FAILED" } })).rejects.toThrow(re);
    await expect(prisma.incomingExtraction.delete({ where: { id: row.id } })).rejects.toThrow(re);
    await expect(prisma.incomingExtraction.deleteMany({ where: { orgId } })).rejects.toThrow(re);
    const still = await dbInternal.incomingExtraction.findUniqueOrThrow({ where: { id: row.id }, select: { status: true } });
    expect(still.status).toBe("OK");
  });

  it("IncomingInvoice: docType aenderbar, originalSha256 weiter gesperrt", async () => {
    await prisma.incomingInvoice.update({ where: { id: incomingId }, data: { docType: "RECEIPT" }, select: { id: true } });
    const row = await dbInternal.incomingInvoice.findUniqueOrThrow({ where: { id: incomingId }, select: { docType: true } });
    expect(row.docType).toBe("RECEIPT");
    await expect(prisma.incomingInvoice.update({ where: { id: incomingId }, data: { originalSha256: "b".repeat(64) } })).rejects.toThrow();
  });
});
