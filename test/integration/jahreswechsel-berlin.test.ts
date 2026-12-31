/**
 * Jahreswechsel nach Berliner Kalender, unabhaengig von der Zeitzone des Prozesses: 01.01. 00:30 Uhr in Berlin ist in UTC noch
 * der 31.12. Nummer, Rechnungsdatum, Faelligkeit, Status, Listenfilter, Kurs, Archivordner und Abo-Stichtage. Testjahr 2488/2489.
 */
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { dbInternal } from "@/lib/db";
import { berlinDateKey } from "@/lib/berlin-time";
import { ensureOrgMasterdata } from "@/domain/masterdata/ensure";
import { createDraftInvoice } from "@/domain/invoice/create";
import { finalizeInvoice } from "@/domain/invoice/finalize";
import { effectiveInvoiceStatus } from "@/domain/invoice/status";
import { listInvoices } from "@/domain/invoice/list";
import { createBusinessDocument } from "@/domain/document/create";
import { dashboardSummary } from "@/domain/dashboard/summary";
import { rateFor } from "@/domain/fx/rate-for";
import { listNumberRanges, updateNumberRange } from "@/domain/numbering/ranges";
import { firstStichtag, isInitialSchedule, normalizeToNoon, previewPeriods } from "@/lib/recurring";
import { relativeDueLabel } from "@/lib/relative-date";
import type { CreateInvoiceInput } from "@/schemas";

/** 31.12.2488 23:30 bzw. 01.01.2489 00:30 Berliner Zeit. */
const BEFORE = new Date("2488-12-31T22:30:00.000Z");
const AFTER = new Date("2488-12-31T23:30:00.000Z");
const DAY = 86_400_000;

const originalTz = process.env.TZ;
afterEach(() => {
  if (originalTz === undefined) delete process.env.TZ;
  else process.env.TZ = originalTz;
});

for (const [tz, offset] of [["UTC", 0], ["Europe/Berlin", -60]] as const) {
  describe(`Prozess in ${tz}`, () => {
    let orgId: string;
    let customerId: string;
    let prefix: string;

    beforeEach(async () => {
      process.env.TZ = tz;
      expect(new Date("2488-12-31T12:00:00.000Z").getTimezoneOffset()).toBe(offset);
      const org = await dbInternal.organization.create({
        data: { legalName: "Jahreswechsel GmbH", addressLine1: "Teststr. 1", postalCode: "10115", city: "Berlin", vatId: "DE123456789", taxNumber: "33/123/45678" },
        select: { id: true },
      });
      orgId = org.id;
      await ensureOrgMasterdata(dbInternal, orgId);
      customerId = (await dbInternal.customer.create({ data: { orgId, name: "Kunde AG", addressLine1: "Weg 2", postalCode: "20095", city: "Hamburg", type: "BUSINESS" }, select: { id: true } })).id;
      prefix = `JW${randomUUID().slice(0, 6).toUpperCase()}-`;
      for (const type of ["INVOICE", "ANGEBOT"] as const) {
        await updateNumberRange(orgId, type, { pattern: "{PREFIX}{YYYY}{MM}{DD}-{SEQ}", prefix: `${prefix}${type[0]}`, seqPadding: 3, yearlyReset: true, nextValue: 1 }, "t", BEFORE);
      }
    });

    const input = (): CreateInvoiceInput =>
      ({
        customerId, type: "INVOICE", taxScheme: "REGULAR", currency: "EUR", deliveryDate: new Date("2488-12-20T00:00:00.000Z"),
        documentDiscountPermille: 0, documentDiscountCents: 0, documentChargePermille: 0, documentChargeCents: 0,
        lines: [{ description: "Beratung", quantityMilli: 1000, unit: "HUR", unitNetPriceCents: 10000, taxRate: 19, taxCategory: "S", discountPermille: 0, discountCents: 0 }],
      }) as CreateInvoiceInput;
    const invoice = async (now: Date) => {
      const draft = await createDraftInvoice(orgId, input(), { now });
      return finalizeInvoice(draft.id, { now });
    };

    it("Rechnungsnummer: 23:30 Uhr altes Jahr, 00:30 Uhr neues Jahr mit neuem Zähler", async () => {
      const old = await invoice(BEFORE);
      const fresh = await invoice(AFTER);
      expect(old.number).toBe(`${prefix}I24881231-001`);
      expect(fresh.number).toBe(`${prefix}I24890101-001`);
      expect(await dbInternal.numberRange.findMany({ where: { orgId, docType: "INVOICE" }, orderBy: { year: "asc" }, select: { year: true, currentValue: true } })).toEqual([
        { year: 2488, currentValue: 1 },
        { year: 2489, currentValue: 1 },
      ]);
    });

    it("Muster, Präfix und Stellen gelten im neuen Jahr weiter, auch über ein Jahr ohne Beleg", async () => {
      expect((await listNumberRanges(orgId, 2490)).find((r) => r.docType === "INVOICE")).toMatchObject({ prefix: `${prefix}I`, seqPadding: 3, yearlyReset: true, currentValue: 0, pattern: "{PREFIX}{YYYY}{MM}{DD}-{SEQ}" });
      expect((await invoice(new Date("2490-01-01T12:00:00.000Z"))).number).toBe(`${prefix}I24900101-001`);
    });

    it("Nummernkreis ändern um 00:30 Uhr trifft das neue Jahr", async () => {
      await updateNumberRange(orgId, "INVOICE", { pattern: "{PREFIX}{YYYY}-{SEQ}", prefix, seqPadding: 3, yearlyReset: true, nextValue: 5 }, "t", AFTER);
      expect((await listNumberRanges(orgId, 2489)).find((r) => r.docType === "INVOICE")).toMatchObject({ currentValue: 4, nextNumberPreview: `${prefix}2489-005` });
    });

    it("Fälligkeit zählt ab dem Berliner Rechnungstag und steht als reiner Tag; auch über die Zeitumstellung", async () => {
      const at = async (now: Date, days: number): Promise<string | undefined> => {
        await dbInternal.customer.update({ where: { id: customerId }, data: { defaultPaymentTermsDays: days } });
        const id = (await createDraftInvoice(orgId, input(), { now })).id;
        return (await dbInternal.invoice.findUniqueOrThrow({ where: { id }, select: { dueDate: true } })).dueDate?.toISOString();
      };
      expect(await at(BEFORE, 14)).toBe("2489-01-14T00:00:00.000Z");
      expect(await at(AFTER, 14)).toBe("2489-01-15T00:00:00.000Z");
      // 15.03.2489 23:30 Uhr (MEZ) + 30 Tage liegt in der Sommerzeit.
      expect(await at(new Date("2489-03-15T22:30:00.000Z"), 30)).toBe("2489-04-14T00:00:00.000Z");
    });

    it("Angebot: gültig ab dem Berliner Tag", async () => {
      const settings = await dbInternal.documentSettings.findUnique({ where: { orgId }, select: { quoteValidityDays: true } });
      const doc = await createBusinessDocument(orgId, { kind: "ANGEBOT", customerId, taxScheme: "REGULAR", lines: input().lines } as never, { now: AFTER });
      const q = await dbInternal.quote.findUniqueOrThrow({ where: { id: doc.id }, select: { number: true, validUntil: true } });
      expect(q.number).toBe(`${prefix}A24890101-001`);
      expect(q.validUntil?.toISOString()).toBe(new Date(Date.UTC(2489, 0, 1) + (settings?.quoteValidityDays ?? 30) * DAY).toISOString());
    });

    it("Fällig am 31.12.: um 23:30 Uhr heute fällig, um 00:30 Uhr überfällig, in Status, Liste, Übersicht und Text gleich", async () => {
      const dueDate = new Date("2488-12-31T00:00:00.000Z");
      const draft = await createDraftInvoice(orgId, { ...input(), issueDate: new Date("2488-12-20T00:00:00.000Z"), dueDate }, { now: BEFORE });
      const inv = await finalizeInvoice(draft.id, { now: BEFORE });
      for (const [now, status, filter, label] of [[BEFORE, "DUE", "due", "heute"], [AFTER, "OVERDUE", "overdue", "1 Tag"]] as const) {
        expect(effectiveInvoiceStatus({ status: "FINALIZED", type: "INVOICE", dueDate, issueDate: inv.issueDate }, now)).toBe(status);
        const page = await listInvoices(orgId, { status: filter }, now);
        expect(page.rows.map((r) => r.id)).toEqual([inv.id]);
        expect((await dashboardSummary(orgId, now)).overdueInvoices.count).toBe(status === "OVERDUE" ? 1 : 0);
        expect(relativeDueLabel(dueDate, now).text).toContain(label);
      }
    });

    it("Kurs: der Beleg vom 01.01. 00:30 Uhr nimmt den Monatskurs des Januars", async () => {
      await dbInternal.documentSettings.upsert({ where: { orgId }, create: { orgId, fxRateSource: "BMF_MONTHLY" }, update: { fxRateSource: "BMF_MONTHLY" } });
      for (const [day, rateMicros] of [["2488-12-01", 1_100_000], ["2489-01-01", 1_200_000]] as const) {
        const key = { source: "MONTHLY", currency: "USD", rateDate: new Date(`${day}T00:00:00.000Z`) };
        await dbInternal.exchangeRate.deleteMany({ where: key });
        await dbInternal.exchangeRate.create({ data: { ...key, rateMicros, origin: "MANUAL" } });
      }
      expect((await rateFor(orgId, "USD", AFTER, dbInternal, AFTER))?.rateMicros).toBe(1_200_000);
      expect((await rateFor(orgId, "USD", BEFORE, dbInternal, BEFORE))?.rateMicros).toBe(1_100_000);
    });
  });
}

describe("Abo-Stichtage: Bestand aus einem Prozess mit anderer Zeitzone", () => {
  const inTz = <T>(tz: string, fn: () => T): T => {
    process.env.TZ = tz;
    return fn();
  };
  const start = new Date("2488-07-15T00:00:00.000Z");

  it("Stichtag und Ankertag bleiben derselbe Kalendertag, der letzte Lauf am Vertragsende fällt nicht weg", () => {
    for (const [stored, reads] of [["UTC", "Europe/Berlin"], ["Europe/Berlin", "UTC"]] as const) {
      const first = inTz(stored, () => firstStichtag("ADVANCE", normalizeToNoon(start), "MONTHLY", 1));
      const endDate = inTz(stored, () => normalizeToNoon(new Date("2488-09-15T00:00:00.000Z")));
      inTz(reads, () => {
        const rec = { timing: "ADVANCE" as const, nextRunDate: first.stichtag, interval: "MONTHLY" as const, intervalCount: 1, anchorDay: first.anchorDay };
        expect(first.anchorDay).toBe(15);
        expect(isInitialSchedule(rec, normalizeToNoon(start))).toBe(true);
        const runs = previewPeriods({ ...rec, billingTiming: "ADVANCE", endDate, status: "ACTIVE", maxRuns: null, issuedCount: 0 });
        expect(runs.map((r) => berlinDateKey(r.runDate))).toEqual(["2488-07-15", "2488-08-15", "2488-09-15"]);
      });
    }
  });
});
