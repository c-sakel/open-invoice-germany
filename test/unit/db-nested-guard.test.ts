/** Allgemeine Schicht des Prisma-Guards: nur anfuegbare Modelle und verschachteltes Schreiben (src/lib/db-nested-guard.ts). */
import { beforeAll, describe, expect, it } from "vitest";
import { dbInternal, GobdImmutabilityError, prisma } from "@/lib/db";
import { ProtectedRecordError } from "@/lib/db-nested-guard";

let orgId: string;
let customerId: string;
let invoiceId: string;
let lineId: string;
let draftId: string;

beforeAll(async () => {
  orgId = (await dbInternal.organization.create({ data: { legalName: "Nest GmbH", addressLine1: "Weg 1", postalCode: "21339", city: "Lüneburg" } })).id;
  customerId = (await dbInternal.customer.create({ data: { orgId, name: "K", addressLine1: "W", postalCode: "1", city: "H" } })).id;
  const line = { position: 1, description: "x", quantityMilli: 1000, unitNetPriceCents: 1, taxRate: 19, lineNetCents: 1 };
  const inv = await dbInternal.invoice.create({ data: { orgId, customerId, number: "NEST-1", status: "FINALIZED", lines: { create: [line] } }, include: { lines: true } });
  invoiceId = inv.id;
  lineId = inv.lines[0].id;
  draftId = (await dbInternal.invoice.create({ data: { orgId, customerId, lines: { create: [line] } } })).id;
  await dbInternal.changeLog.create({ data: { orgId, entity: "X", entityId: "1", action: "CREATE", hash: "h" } });
});

const refused = (run: () => PromiseLike<unknown>) => expect(Promise.resolve().then(run)).rejects.toBeInstanceOf(ProtectedRecordError);

describe("Nur anfuegbare Modelle", () => {
  it("Änderungsprotokoll und Kettenpruefung: weder aendern noch loeschen", async () => {
    await refused(() => prisma.changeLog.updateMany({ where: { orgId }, data: { actor: "x" } }));
    await refused(() => prisma.changeLog.deleteMany({ where: { orgId } }));
    await refused(() => prisma.chainVerification.deleteMany({}));
    await refused(() => prisma.chainVerification.create({ data: { orgId, valid: true, entries: 1, lastHash: "x", durationMs: 1, trigger: "UI" } }));
    await refused(() => prisma.activityLog.deleteMany({ where: { orgId } }));
    await refused(() => prisma.emailLog.updateMany({ where: { orgId }, data: { subject: "anders" } }));
    await prisma.emailLog.updateMany({ where: { orgId }, data: { status: "SENT" } });
    await refused(() => prisma.finalInvoiceDeduction.updateManyAndReturn({ data: { grossCents: 1 } }));
    expect(await dbInternal.changeLog.count({ where: { orgId, actor: "system" } })).toBe(1);
  });

  it("festgeschriebene Rechnung auch per updateManyAndReturn", async () => {
    await expect(prisma.invoice.updateManyAndReturn({ where: { id: invoiceId }, data: { notes: "x" } })).rejects.toBeInstanceOf(GobdImmutabilityError);
  });
});

describe("Verschachteltes Schreiben", () => {
  it("ueber Firma und Kunde sind geschuetzte Zeilen in keiner Tiefe erreichbar", async () => {
    await refused(() => prisma.organization.update({ where: { id: orgId }, data: { invoices: { update: { where: { id: invoiceId }, data: { notes: "x" } } } } }));
    await refused(() => prisma.organization.update({ where: { id: orgId }, data: { changeLogs: { deleteMany: {} } } }));
    await refused(() => prisma.customer.update({ where: { id: customerId }, data: { org: { update: { changeLogs: { updateMany: { where: {}, data: { actor: "x" } } } } } } }));
    await refused(() => prisma.customer.update({ where: { id: customerId }, data: { invoices: { deleteMany: {} } } }));
    await refused(() => prisma.customer.update({ where: { id: customerId }, data: { invoices: { update: { where: { id: draftId }, data: { lines: { deleteMany: {} } } } } } }));
    await refused(() => prisma.invoice.create({ data: { orgId, customerId, payments: { create: { amountCents: 1 } } } }));
    await refused(() => prisma.layoutDesign.updateMany({ data: {} }).then(() => prisma.layoutDesign.update({ where: { id: "x" }, data: { versions: { update: { where: { id: "y" }, data: { configJson: "{}" } } } } })));
    // Verknuepfen schreibt den Fremdschluessel des Ziels.
    await refused(() => prisma.customer.update({ where: { id: customerId }, data: { invoices: { connect: { id: invoiceId } } } }));
    expect(await dbInternal.invoiceLine.findUniqueOrThrow({ where: { id: lineId } })).toMatchObject({ invoiceId });
  });

  it("Entwurf mit eigenen Positionen bleibt moeglich, an der festgeschriebenen Rechnung nicht", async () => {
    await prisma.invoice.update({ where: { id: draftId }, data: { lines: { updateMany: { where: {}, data: { description: "neu" } } } } });
    await expect(prisma.invoice.update({ where: { id: invoiceId }, data: { lines: { deleteMany: {} } } })).rejects.toBeInstanceOf(GobdImmutabilityError);
    await prisma.customer.update({ where: { id: customerId }, data: { contacts: { create: { orgId, firstName: "A", lastName: "B" } } } });
  });
});
