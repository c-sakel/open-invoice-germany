/**
 * Manipulationsschutz in der Datenbank, dieselben Faelle fuer SQLite (test/integration/db-guards.test.ts) und PostgreSQL
 * (test/postgres/db-guards.pgtest.ts): erlaubte Ablaeufe gehen durch, alles am Programm vorbei scheitert.
 */
import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { dbInternal } from "@/lib/db";
import { inspectDbGuards, installDbGuards } from "@/lib/db-guards/install";
import { migrationHeader, type GuardProvider } from "@/lib/db-guards/sql";
import { dbGuardStatus } from "@/lib/db-guards/status";
import { ensureOrgMasterdata } from "@/domain/masterdata/ensure";
import { createDraftInvoice } from "@/domain/invoice/create";
import { finalizeInvoice } from "@/domain/invoice/finalize";
import { recordPayment } from "@/domain/invoice/payment";
import { reversePayment } from "@/domain/invoice/payment-reversal";
import { cancelInvoice } from "@/domain/invoice/cancel";
import { createInvoiceSchema } from "@/schemas";


/** Typisierte Aufrufe meldet Prisma unter SQLite als P2003, Rohbefehle und PostgreSQL tragen den Text. */
const blocked = async (run: () => PromiseLike<unknown>): Promise<void> => {
  const e = await Promise.resolve(run()).then(
    () => null,
    (x: unknown) => x as Error & { code?: string },
  );
  expect(e, "Schreibzugriff ging durch").not.toBeNull();
  expect(e!.code === "P2003" || e!.message.includes("OIG-SCHUTZ"), e!.message).toBe(true);
};

export function dbGuardScenarios(provider: GuardProvider): void {
  // Rechnungsnummern sind uebergreifend eindeutig; die PostgreSQL-Tests teilen sich eine Datenbank, daher ein eigenes Jahr.
  const NOW = new Date(provider === "postgres" ? "2493-03-01T10:00:00.000Z" : "2104-03-01T10:00:00.000Z");
  let orgId: string;
  let customerId: string;

  const draft = async (contactPersonId?: string) =>
    createDraftInvoice(
      orgId,
      createInvoiceSchema.parse({
        customerId, contactPersonId, issueDate: NOW, deliveryDate: NOW,
        lines: [{ description: "Beratung", quantityMilli: 1000, unit: "HUR", unitNetPriceCents: 10000, taxRate: 19, taxCategory: "S" }],
      }),
      { now: NOW },
    );
  const issued = async (contactPersonId?: string) => finalizeInvoice((await draft(contactPersonId)).id, { now: NOW });

  beforeAll(async () => {
    await installDbGuards(dbInternal, provider);
    orgId = (await dbInternal.organization.create({ data: { legalName: `Schutz ${randomUUID().slice(0, 8)} GmbH`, addressLine1: "Weg 1", postalCode: "21339", city: "Lüneburg", vatId: "DE123456789", taxNumber: "33/123/45678" } })).id;
    await ensureOrgMasterdata(dbInternal, orgId);
    customerId = (await dbInternal.customer.create({ data: { orgId, name: "Kunde AG", addressLine1: "Markt 2", postalCode: "20095", city: "Hamburg", type: "BUSINESS" } })).id;
  });

  describe("Einrichten", () => {
    it("alle Sperren aktiv, zweiter Lauf und gleichzeitige Starts aendern nichts", async () => {
      const s = await dbGuardStatus();
      expect(s).toMatchObject({ ok: true, missing: [] });
      expect(s.expected).toBeGreaterThan(120);
      expect(s.active).toBe(s.expected);
      const runs = await Promise.all([1, 2, 3].map(() => installDbGuards(dbInternal, provider)));
      expect(runs.every((r) => r.installed.length === 0 && r.failed.length === 0)).toBe(true);
      expect((await inspectDbGuards(dbInternal, provider)).absentTables).toEqual([]);
    });

    it("fehlende und veraenderte Sperren fallen auf und werden auch bei gleichzeitigem Start ersetzt", async () => {
      const on = provider === "postgres" ? (t: string) => ` ON "${t}"` : () => "";
      // Eine Verbindung: SQLite liest das Schema je Verbindung erst beim naechsten Zugriff neu.
      await dbInternal.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(`DROP TRIGGER "oig_guard_ChangeLog_delete"${on("ChangeLog")}`);
        await tx.$executeRawUnsafe(`DROP TRIGGER "oig_guard_Payment_update"${on("Payment")}`);
        // gleicher Name, wirkungslose Bedingung
        await tx.$executeRawUnsafe(
          provider === "postgres"
            ? `CREATE TRIGGER "oig_guard_Payment_update" BEFORE UPDATE ON "Payment" FOR EACH ROW WHEN (false) EXECUTE FUNCTION oig_guard_block('x')`
            : `CREATE TRIGGER "oig_guard_Payment_update" BEFORE UPDATE ON "Payment" FOR EACH ROW WHEN 0 BEGIN SELECT 1; END`,
        );
      });
      const expectedMissing = ["oig_guard_ChangeLog_delete", "oig_guard_Payment_update"];
      if (provider === "postgres") {
        await dbInternal.$executeRawUnsafe(`ALTER TABLE "JournalEntry" DISABLE TRIGGER "oig_guard_JournalEntry_update"`);
        expectedMissing.push("oig_guard_JournalEntry_update");
      }
      const s = await dbGuardStatus();
      expect(s.ok).toBe(false);
      expect([...s.missing].sort()).toEqual(expectedMissing.sort());
      const runs = await Promise.all([1, 2, 3].map(() => installDbGuards(dbInternal, provider)));
      expect(runs.flatMap((r) => r.failed)).toEqual([]);
      expect((await dbGuardStatus()).ok).toBe(true);
    });
  });

  describe("Erlaubte Ablaeufe", () => {
    it("Kopf einer Migration hebt die Sperre auf; scheitert die Migration, bleibt sie bestehen", async () => {
      const inv = await issued();
      const header = migrationHeader(provider, ["Invoice"]).split("\n").filter((l) => l.startsWith("DROP"));
      const migrate = (fail: boolean) =>
        dbInternal.$transaction(async (tx) => {
          for (const l of header) await tx.$executeRawUnsafe(l);
          await tx.$executeRawUnsafe(`UPDATE "Invoice" SET "notes" = 'umgestellt' WHERE "id" = '${inv.id}'`);
          if (fail) throw new Error("Migration gescheitert");
        });
      await expect(migrate(true)).rejects.toThrow("Migration gescheitert");
      expect((await inspectDbGuards(dbInternal, provider)).missing).toEqual([]);
      await migrate(false);
      expect((await dbInternal.invoice.findUniqueOrThrow({ where: { id: inv.id } })).notes).toBe("umgestellt");
      expect((await inspectDbGuards(dbInternal, provider)).missing.length).toBe(header.length);
      await installDbGuards(dbInternal, provider);
      await blocked(() => dbInternal.invoice.update({ where: { id: inv.id }, data: { notes: "x" } }));
    });

    it("Entwurf aendern und loeschen, festschreiben, zahlen, gegenbuchen, stornieren", async () => {
      const d = await draft();
      await dbInternal.invoice.update({ where: { id: d.id }, data: { subject: "neu" } });
      await dbInternal.invoiceLine.deleteMany({ where: { invoiceId: d.id } });
      await dbInternal.invoice.delete({ where: { id: d.id } });
      const withLines = await draft();
      await dbInternal.invoice.delete({ where: { id: withLines.id } }); // Positionen per Kaskade

      const inv = await issued();
      await recordPayment(inv.id, { amountCents: 11900, method: "TRANSFER", isSkonto: false, applySkonto: false }, { orgId, actor: "test", now: NOW });
      const p = await dbInternal.payment.findFirstOrThrow({ where: { invoiceId: inv.id } });
      await reversePayment(p.id, { reason: "Falsch gebucht" }, { orgId, actor: "test", now: NOW });
      await cancelInvoice(inv.id, { orgId, actor: "test", now: NOW });
      expect((await dbInternal.invoice.findUniqueOrThrow({ where: { id: inv.id } })).status).toBe("CANCELLED");
      await blocked(() => dbInternal.invoice.update({ where: { id: inv.id }, data: { status: "FINALIZED" } }));
    });

    it("Ansprechpartner loeschen leert nur den Verweis der festgeschriebenen Rechnung", async () => {
      const c = await dbInternal.contactPerson.create({ data: { orgId, customerId, firstName: "Eva", lastName: "Muster" } });
      const inv = await issued(c.id);
      expect((await dbInternal.invoice.findUniqueOrThrow({ where: { id: inv.id } })).contactPersonId).toBe(c.id);
      await dbInternal.contactPerson.delete({ where: { id: c.id } });
      expect((await dbInternal.invoice.findUniqueOrThrow({ where: { id: inv.id } })).contactPersonId).toBeNull();
    });
  });

  describe("Am Programm vorbei", () => {
    it("Änderungsprotokoll: weder aendern noch loeschen, auch nicht per SQL", async () => {
      await issued();
      const row = await dbInternal.changeLog.findFirstOrThrow({ where: { orgId } });
      await blocked(() => dbInternal.changeLog.update({ where: { id: row.id }, data: { actor: "x" } }));
      await blocked(() => dbInternal.changeLog.deleteMany({ where: { orgId } }));
      await blocked(() => dbInternal.$executeRawUnsafe(`UPDATE "ChangeLog" SET "diffJson" = '{}' WHERE "id" = ${row.id}`));
      await blocked(() => dbInternal.$executeRawUnsafe(`DELETE FROM "ChangeLog" WHERE "id" = ${row.id}`));
      if (provider === "sqlite") {
        await blocked(() => dbInternal.$executeRawUnsafe(`INSERT OR REPLACE INTO "ChangeLog" ("id","orgId","entity","entityId","action","hash") VALUES (${row.id}, '${orgId}', 'X', '1', 'CREATE', 'y')`));
      } else {
        await blocked(() => dbInternal.$executeRawUnsafe(`TRUNCATE "ChangeLog"`));
        await blocked(() => dbInternal.$executeRawUnsafe(`TRUNCATE "Invoice" CASCADE`));
      }
      expect(await dbInternal.changeLog.findUniqueOrThrow({ where: { id: row.id } })).toEqual(row);
    });

    it("festgeschriebene Rechnung: Inhalt, Nummer, Rueckkehr zum Entwurf und Loeschen gesperrt; Status und Zuordnung frei", async () => {
      const inv = await issued();
      const where = { id: inv.id };
      for (const data of [{ grossTotalCents: 1 }, { notes: "anders" }, { buyerSnapshotJson: null }, { number: "RE-X" }, { number: null }, { issueDate: new Date() }, { status: "DRAFT" }, { contactPersonId: "fremd" }]) {
        await blocked(() => dbInternal.invoice.update({ where, data }));
      }
      await blocked(() => dbInternal.invoice.delete({ where }));
      await dbInternal.invoice.update({ where, data: { status: "SENT", dunningState: "STOPPED", xmlHash: "a" } });
      await blocked(() => dbInternal.invoice.update({ where, data: { xmlHash: "b" } }));
    });

    it("Positionen: weder aendern, loeschen, anlegen noch umhaengen", async () => {
      const inv = await issued();
      const open = await draft();
      const line = await dbInternal.invoiceLine.findFirstOrThrow({ where: { invoiceId: inv.id } });
      const openLine = await dbInternal.invoiceLine.findFirstOrThrow({ where: { invoiceId: open.id } });
      await blocked(() => dbInternal.invoiceLine.update({ where: { id: line.id }, data: { unitNetPriceCents: 1 } }));
      await blocked(() => dbInternal.invoiceLine.update({ where: { id: line.id }, data: { invoiceId: open.id } }));
      await blocked(() => dbInternal.invoiceLine.update({ where: { id: openLine.id }, data: { invoiceId: inv.id } }));
      await blocked(() => dbInternal.invoiceLine.delete({ where: { id: line.id } }));
      await blocked(() => dbInternal.invoiceLine.create({ data: { invoiceId: inv.id, position: 9, description: "dazu", quantityMilli: 1000, unitNetPriceCents: 1, taxRate: 19, lineNetCents: 1 } }));
      await blocked(() => dbInternal.customer.update({ where: { id: customerId }, data: { invoices: { update: { where: { id: inv.id }, data: { lines: { deleteMany: {} } } } } } }));
      if (provider === "sqlite") {
        await blocked(() => dbInternal.$executeRawUnsafe(`INSERT OR REPLACE INTO "InvoiceLine" ("id","invoiceId","position","description","quantityMilli","unitNetPriceCents","taxRate","lineNetCents") VALUES ('${line.id}', '${open.id}', 1, 'x', 1, 1, 19, 1)`));
      }
      await dbInternal.invoiceLine.update({ where: { id: openLine.id }, data: { unitNetPriceCents: 5 } });
      expect(await dbInternal.invoiceLine.findUniqueOrThrow({ where: { id: line.id } })).toEqual(line);
    });

    it("Zahlung, Kettenpruefung und Archivnachweis sind nur anfuegbar", async () => {
      const inv = await issued();
      await recordPayment(inv.id, { amountCents: 100, method: "TRANSFER", isSkonto: false, applySkonto: false }, { orgId, actor: "test", now: NOW });
      await blocked(() => dbInternal.payment.updateMany({ where: { invoiceId: inv.id }, data: { amountCents: 1 } }));
      await blocked(() => dbInternal.payment.deleteMany({ where: { invoiceId: inv.id } }));
      const v = await dbInternal.chainVerification.create({ data: { orgId, valid: true, entries: 1, lastHash: "x", durationMs: 1, trigger: "UI" } });
      await blocked(() => dbInternal.chainVerification.delete({ where: { id: v.id } }));
      const a = await dbInternal.archivedDocument.create({ data: { invoiceId: inv.id, kind: "PDF", path: "x/y.pdf", sha256: "00", source: "OUTPUT" } });
      await blocked(() => dbInternal.archivedDocument.update({ where: { id: a.id }, data: { sha256: "11" } }));
    });

    it("Eingangsrechnung: Datei und Kopfdaten fest, Bearbeitungsstand frei", async () => {
      const r = await dbInternal.incomingInvoice.create({
        data: { orgId, receivedAt: NOW, channel: "UPLOAD", originalFileName: "a.pdf", originalMime: "application/pdf", originalSize: 1, originalSha256: randomUUID(), originalPath: "incoming/a.pdf", kind: "OTHER", createdBy: "test" },
      });
      for (const data of [{ originalSha256: "1" }, { originalPath: "z" }, { receivedAt: new Date() }, { grossCents: 1 }]) {
        await blocked(() => dbInternal.incomingInvoice.update({ where: { id: r.id }, data }));
      }
      await blocked(() => dbInternal.incomingInvoice.delete({ where: { id: r.id } }));
      await dbInternal.incomingInvoice.update({ where: { id: r.id }, data: { status: "CHECKED", internalNote: "ok" } });
    });
  });
}
