/** Aenderungen am laufenden Abo: Intervallwechsel ohne Doppel-/Lueckenabrechnung, Reaktivierung, Versand. Eigenes Jahr 2263. */
import { describe, it, expect, beforeAll } from "vitest";
import { dbInternal } from "@/lib/db";
import { ensureOrgMasterdata } from "@/domain/masterdata/ensure";
import { createRecurring } from "@/domain/recurring/create";
import { updateRecurringInvoice } from "@/domain/recurring/update";
import { RecurringMissedPeriodsError } from "@/domain/recurring/errors";
import { emitRecurringNow, runDueRecurring } from "@/domain/recurring/run";
import { createRecurringSchema } from "@/schemas";

const D = (iso: string): Date => new Date(`${iso}T10:00:00.000Z`);
const key = (d: Date | null): string => (d ? d.toISOString().slice(0, 10) : "-");
const line = { lineType: "ITEM", description: "Wartung", quantityMilli: 1000, unitNetPriceCents: 5000, taxRate: 19, taxCategory: "S", discountPermille: 0, discountCents: 0 };

let orgId: string;
let customerId: string;

const make = (extra: Record<string, unknown> = {}) =>
  createRecurring(orgId, createRecurringSchema.parse({ customerId, title: "Abo", startDate: D("2263-01-01"), interval: "MONTHLY", billingTiming: "ARREARS", autoFinalize: true, lines: [line], ...extra }));

async function periods(id: string): Promise<string[]> {
  const rows = await dbInternal.invoice.findMany({ where: { orgId, recurringInvoiceId: id }, orderBy: { deliveryStart: "asc" }, select: { deliveryStart: true, deliveryEnd: true } });
  return rows.map((r) => `${key(r.deliveryStart)}..${key(r.deliveryEnd)}`);
}

beforeAll(async () => {
  orgId = (await dbInternal.organization.create({ data: { legalName: "Wechsel GmbH", addressLine1: "Hauptstr. 1", postalCode: "21339", city: "Lüneburg", vatId: "DE123456789", taxNumber: "33/123/45678" } })).id;
  await ensureOrgMasterdata(dbInternal, orgId);
  customerId = (await dbInternal.customer.create({ data: { orgId, name: "Wechselkunde AG", addressLine1: "Marktplatz 2", postalCode: "20095", city: "Hamburg", type: "BUSINESS", email: "kunde@example.org" } })).id;
});

describe("Intervallwechsel nach abgerechneten Zeiträumen (nachträglich)", () => {
  it("monatlich -> vierteljährlich nach März: nächste Rechnung April bis Juni", async () => {
    const rec = await make();
    await runDueRecurring({ now: D("2263-04-01"), orgId });
    const up = await updateRecurringInvoice(orgId, rec.id, { interval: "QUARTERLY" });
    expect(key(up.nextRunDate)).toBe("2263-06-30");
    await runDueRecurring({ now: D("2263-07-01"), orgId });
    expect(await periods(rec.id)).toEqual(["2263-01-01..2263-01-31", "2263-02-01..2263-02-28", "2263-03-01..2263-03-31", "2263-04-01..2263-06-30"]);
    await updateRecurringInvoice(orgId, rec.id, { status: "ENDED" });
  });

  it("vierteljährlich -> monatlich: April und Mai fehlen nicht", async () => {
    const rec = await make({ interval: "QUARTERLY" });
    await runDueRecurring({ now: D("2263-04-01"), orgId });
    await updateRecurringInvoice(orgId, rec.id, { interval: "MONTHLY" });
    await runDueRecurring({ now: D("2263-07-01"), orgId });
    expect(await periods(rec.id)).toEqual(["2263-01-01..2263-03-31", "2263-04-01..2263-04-30", "2263-05-01..2263-05-31", "2263-06-01..2263-06-30"]);
    await updateRecurringInvoice(orgId, rec.id, { status: "ENDED" });
  });

  it("Bestandsabo ohne Ankertag, letzte Rechnung bis 31.01.: vierteljährlich ab 01.02.", async () => {
    const row = await dbInternal.recurringInvoice.create({
      data: { orgId, customerId, title: "Bestand", startDate: D("2263-01-31"), nextRunDate: D("2263-01-31"), interval: "MONTHLY", autoFinalize: true, lines: { create: [{ position: 1, description: "Wartung", quantityMilli: 1000, unitNetPriceCents: 5000, taxRate: 19, taxCategory: "S" }] } },
      select: { id: true },
    });
    await emitRecurringNow(row.id, { now: D("2263-01-31") });
    await updateRecurringInvoice(orgId, row.id, { interval: "QUARTERLY" });
    await emitRecurringNow(row.id, { now: D("2263-04-30") });
    expect(await periods(row.id)).toEqual(["2263-01-01..2263-01-31", "2263-02-01..2263-04-30"]);
    await updateRecurringInvoice(orgId, row.id, { status: "ENDED" });
  });

  it("im Voraus: Stichtag bleibt, nächste Rechnung schließt an", async () => {
    const rec = await make({ billingTiming: "ADVANCE" });
    await emitRecurringNow(rec.id, { now: D("2263-01-01") });
    const up = await updateRecurringInvoice(orgId, rec.id, { interval: "QUARTERLY" });
    expect(key(up.nextRunDate)).toBe("2263-02-01");
    await emitRecurringNow(rec.id, { now: D("2263-02-01") });
    expect(await periods(rec.id)).toEqual(["2263-01-01..2263-01-31", "2263-02-01..2263-04-30"]);
    await updateRecurringInvoice(orgId, rec.id, { status: "ENDED" });
  });

  it("neuer Stichtag nach dem Enddatum: abgelehnt statt still nicht abgerechnet", async () => {
    const rec = await make({ endDate: D("2263-05-31") });
    await runDueRecurring({ now: D("2263-04-01"), orgId });
    await expect(updateRecurringInvoice(orgId, rec.id, { interval: "QUARTERLY" })).rejects.toThrow(/nach dem Enddatum/);
    await updateRecurringInvoice(orgId, rec.id, { status: "ENDED" });
  });

  it("übersprungene Zeiträume ohne Rechnung werden durch den Wechsel nicht wieder geöffnet", async () => {
    const rec = await make();
    await updateRecurringInvoice(orgId, rec.id, { status: "PAUSED" });
    await updateRecurringInvoice(orgId, rec.id, { status: "ACTIVE", missedPeriods: "SKIP" }, "t", { now: D("2263-06-10") });
    const up = await updateRecurringInvoice(orgId, rec.id, { interval: "QUARTERLY" });
    expect(key(up.nextRunDate)).toBe("2263-08-31");
    await updateRecurringInvoice(orgId, rec.id, { status: "ENDED" });
  });
});

describe("Reaktivieren eines beendeten Abos (ENDED -> ACTIVE)", () => {
  it("mit Rückstand: Rückfrage wie beim Fortsetzen, SKIP überspringt", async () => {
    const rec = await make();
    await updateRecurringInvoice(orgId, rec.id, { status: "ENDED" });
    const opts = { now: D("2263-04-10") };
    await expect(updateRecurringInvoice(orgId, rec.id, { status: "ACTIVE" }, "t", opts)).rejects.toBeInstanceOf(RecurringMissedPeriodsError);
    const up = await updateRecurringInvoice(orgId, rec.id, { status: "ACTIVE", missedPeriods: "SKIP" }, "t", opts);
    expect([up.status, key(up.nextRunDate)]).toEqual(["ACTIVE", "2263-04-30"]);
    await updateRecurringInvoice(orgId, rec.id, { status: "ENDED" });
  });

  it("Enddatum vor dem nächsten Stichtag: abgelehnt; mit neuem Enddatum im selben Schritt möglich", async () => {
    const rec = await make({ endDate: D("2263-01-31") });
    await emitRecurringNow(rec.id, { now: D("2263-01-31") });
    const opts = { now: D("2263-04-10") };
    await expect(updateRecurringInvoice(orgId, rec.id, { status: "ACTIVE", missedPeriods: "SKIP" }, "t", opts)).rejects.toThrow(/Enddatum/);
    const up = await updateRecurringInvoice(orgId, rec.id, { status: "ACTIVE", missedPeriods: "SKIP", endDate: D("2263-12-31") }, "t", opts);
    expect([up.status, key(up.nextRunDate), key(up.endDate)]).toEqual(["ACTIVE", "2263-04-30", "2263-12-31"]);
    await updateRecurringInvoice(orgId, rec.id, { status: "ENDED" });
  });
});

describe("autoSend erzwingt autoFinalize auch beim Ändern", () => {
  it("autoSend einschalten schaltet die Festschreibung ein; Abschalten der Festschreibung allein wird abgelehnt", async () => {
    const rec = await make({ autoFinalize: false, autoSend: false });
    const up = await updateRecurringInvoice(orgId, rec.id, { autoSend: true });
    expect([up.autoSend, up.autoFinalize]).toEqual([true, true]);
    await expect(updateRecurringInvoice(orgId, rec.id, { autoFinalize: false })).rejects.toThrow(/autoSend ausschalten/);
    const off = await updateRecurringInvoice(orgId, rec.id, { autoSend: false, autoFinalize: false });
    expect([off.autoSend, off.autoFinalize]).toEqual([false, false]);
  });
});
