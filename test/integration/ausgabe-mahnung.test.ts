/** Mahnung: Anschrift, Fremdwaehrung, Uebersicht je Waehrung, Meldung und Wiederholung der automatischen Mahn-Mail. */
import { describe, it, expect, beforeAll } from "vitest";
import { dbInternal } from "@/lib/db";
import { ensureOrgMasterdata } from "@/domain/masterdata/ensure";
import { createDraftInvoice } from "@/domain/invoice/create";
import { finalizeInvoice } from "@/domain/invoice/finalize";
import { createDunning, DunningFxError } from "@/domain/dunning/create";
import { runDunningJob } from "@/domain/dunning/auto";
import { dunningMailRetryDue } from "@/domain/dunning/mail-retry";
import { ensureDunningSnapshots } from "@/domain/dunning/snapshot";
import { loadDunningOverview } from "@/domain/dunning/overview";
import { saveDunningSettings } from "@/domain/dunning/settings";
import { saveMailSettings } from "@/domain/email/settings";
import { updateNumberRange } from "@/domain/numbering/ranges";
import { createMemoryProvider } from "@/lib/mail/memory";
import type { BuyerSnapshot, CreateInvoiceInput } from "@/schemas";

const DAY = 86_400_000;
const NOW = new Date();
const daysAgo = (n: number) => new Date(NOW.getTime() - n * DAY);
let seq = 0;

async function makeOrg() {
  seq += 1;
  const org = await dbInternal.organization.create({
    data: { legalName: "Mahntest GmbH", addressLine1: "Weg 1", postalCode: "10115", city: "Berlin", vatId: "DE111222333", taxNumber: "1" },
  });
  await ensureOrgMasterdata(dbInternal, org.id);
  for (const [t, p] of [["INVOICE", `AMR${seq}-`], ["DUNNING", `AMM${seq}-`]] as const) {
    await updateNumberRange(org.id, t, { pattern: "{PREFIX}{SEQ:5}", prefix: p, seqPadding: 5, yearlyReset: false, nextValue: 1 }, "system");
  }
  return org.id;
}
async function makeCustomer(orgId: string, extra: object = {}) {
  return dbInternal.customer.create({
    data: { orgId, name: "Kunde GmbH", contactName: "Stamm Kontakt", addressLine1: "Altweg 1", postalCode: "20095", city: "Hamburg", type: "BUSINESS", email: "kunde@example.org", ...extra },
  });
}
async function invoice(orgId: string, customerId: string, extra: Partial<CreateInvoiceInput> = {}, override?: object) {
  const d = await createDraftInvoice(orgId, {
    customerId, type: "INVOICE", taxScheme: "REGULAR", currency: "EUR", issueDate: daysAgo(90), deliveryDate: daysAgo(90), dueDate: daysAgo(70),
    lines: [{ description: "Beratung", quantityMilli: 1000, unit: "HUR", unitNetPriceCents: 1_000_000, taxRate: 19, taxCategory: "S", discountPermille: 0, discountCents: 0 }],
    ...extra,
  } as CreateInvoiceInput);
  if (override) await dbInternal.invoice.update({ where: { id: d.id }, data: override });
  return finalizeInvoice(d.id, { now: daysAgo(90) });
}
/** Mahnungen bis zur Stufe mit Pauschale; Verzug durch protokollierten Rechnungsversand (30-Tage-Regel). */
async function dunUntil(orgId: string, invoiceId: string, order: number) {
  await dbInternal.emailLog.create({ data: { orgId, docType: "INVOICE", docId: invoiceId, subject: "x", bodySnapshot: "x", status: "SENT", sentAt: daysAgo(90) } });
  for (;;) {
    const r = await createDunning(invoiceId, { now: NOW, force: true });
    if (r.stage.order >= order) return r;
  }
}

describe("F4: Anschrift der Mahnung", () => {
  let orgId: string;
  beforeAll(async () => { orgId = await makeOrg(); });

  it("eigene Rechnungsadresse: aktueller Stand; Ansprechpartner von der Rechnung", async () => {
    const c = await makeCustomer(orgId);
    const contact = await dbInternal.contactPerson.create({ data: { orgId, customerId: c.id, firstName: "Erika", lastName: "Beispiel" } });
    const adr = await dbInternal.customerAddress.create({ data: { orgId, customerId: c.id, type: "BILLING", addressLine1: "Rechnungsweg 5", postalCode: "50667", city: "Köln", countryCode: "DE" } });
    const inv = await invoice(orgId, c.id, { billingAddressId: adr.id, contactPersonId: contact.id });
    await dbInternal.customerAddress.update({ where: { id: adr.id }, data: { addressLine1: "Neuer Rechnungsweg 9" } });
    const { dunning } = await createDunning(inv.id, { now: NOW, force: true });
    const buyer = JSON.parse(dunning.buyerSnapshotJson!) as BuyerSnapshot;
    expect(buyer).toMatchObject({ addressLine1: "Neuer Rechnungsweg 9", city: "Köln", contactName: "Erika Beispiel" });
    // Der Beleg selbst bleibt unveraendert.
    const kept = await dbInternal.invoice.findUniqueOrThrow({ where: { id: inv.id } });
    expect((JSON.parse(kept.buyerSnapshotJson!) as BuyerSnapshot).addressLine1).toBe("Rechnungsweg 5");
  });

  it("ohne eigene Rechnungsadresse: aktuelle Stammadresse (umgezogener Kunde)", async () => {
    const c = await makeCustomer(orgId);
    const inv = await invoice(orgId, c.id);
    await dbInternal.customer.update({ where: { id: c.id }, data: { addressLine1: "Neuweg 2" } });
    const { dunning } = await createDunning(inv.id, { now: NOW, force: true });
    expect(JSON.parse(dunning.buyerSnapshotJson!)).toMatchObject({ addressLine1: "Neuweg 2", contactName: "Stamm Kontakt" });
  });
});

describe("Alte Mahnung ohne Snapshot", () => {
  it("wird mit Rechnungsadresse und Ansprechpartner der Rechnung nachgetragen, sonst mit der Stammadresse", async () => {
    const orgId = await makeOrg();
    const c = await makeCustomer(orgId);
    const contact = await dbInternal.contactPerson.create({ data: { orgId, customerId: c.id, firstName: "Erika", lastName: "Beispiel" } });
    const adr = await dbInternal.customerAddress.create({ data: { orgId, customerId: c.id, type: "BILLING", addressLine1: "Rechnungsweg 5", postalCode: "50667", city: "Köln", countryCode: "DE" } });
    const own = await invoice(orgId, c.id, { billingAddressId: adr.id, contactPersonId: contact.id });
    const master = await invoice(orgId, c.id);
    const legacy = await Promise.all([own, master].map((i) => dbInternal.dunning.create({ data: { invoiceId: i.id, level: 0 } })));
    expect(await ensureDunningSnapshots(orgId)).toBe(2);
    const buyers = await Promise.all(legacy.map(async (d) => JSON.parse((await dbInternal.dunning.findUniqueOrThrow({ where: { id: d.id } })).buyerSnapshotJson!) as BuyerSnapshot));
    expect(buyers[0]).toMatchObject({ addressLine1: "Rechnungsweg 5", city: "Köln", contactName: "Erika Beispiel" });
    expect(buyers[1]).toMatchObject({ addressLine1: "Altweg 1", city: "Hamburg", contactName: "Stamm Kontakt" });
  });
});

describe("Z4/Z9: Fremdwaehrung", () => {
  let orgId: string;
  let customerId: string;
  beforeAll(async () => {
    orgId = await makeOrg();
    customerId = (await makeCustomer(orgId)).id;
    await dbInternal.dunningStage.updateMany({ where: { orgId }, data: { includeB2BFlatFee: false } });
    await dbInternal.dunningStage.updateMany({ where: { orgId, order: 2 }, data: { feeCents: 500, includeB2BFlatFee: true } });
  });

  it("40 EUR und Mahnkosten zum Kurs der Rechnung", async () => {
    // 1 EUR = 389,123457 HUF.
    const inv = await invoice(orgId, customerId, { currency: "HUF" }, { fxOverrideMicros: 389_123_457 });
    const r = await dunUntil(orgId, inv.id, 2);
    expect(r.dunning.flatFee40Cents).toBe(1_556_494); // 40 * 389,123457 = 15564,93828
    expect(r.dunning.feeCents).toBe(194_562); // 5 * 389,123457 = 1945,617285
    expect(r.totalCents).toBe(r.openAmountCents + r.dunning.interestAmountCents + 1_556_494 + 194_562);
  });

  it("EUR unveraendert", async () => {
    const inv = await invoice(orgId, customerId);
    const r = await dunUntil(orgId, inv.id, 2);
    expect(r.dunning).toMatchObject({ flatFee40Cents: 4000, feeCents: 500 });
  });

  it("ohne gespeicherten Kurs: klare Meldung statt falscher Pauschale", async () => {
    const inv = await invoice(orgId, customerId, { currency: "USD" }, { fxOverrideMicros: 1_100_000 });
    // Altbeleg nachstellen (vor Einfuehrung der Kurse): am Schutz der festgeschriebenen Rechnung vorbei.
    await dbInternal.$executeRaw`UPDATE "Invoice" SET "fxRateMicros" = NULL WHERE "id" = ${inv.id}`;
    await expect(dunUntil(orgId, inv.id, 2)).rejects.toBeInstanceOf(DunningFxError);
    expect(await dbInternal.dunning.count({ where: { invoiceId: inv.id, flatFee40Cents: { gt: 0 } } })).toBe(0);
  });

  it("Uebersicht nennt die Waehrung je Zeile und addiert nie ueber Waehrungen", async () => {
    const o = await loadDunningOverview(orgId, NOW);
    expect(Object.fromEntries(o.rows.map((r) => [r.currency, r.openCents]))).toEqual({ EUR: 1_190_000, HUF: 1_190_000, USD: 1_190_000 });
    expect(o.widgets).toMatchObject({ overdueCount: 3, currency: "EUR", openTotalCents: 1_190_000 });
    expect(o.widgets.otherCurrencies).toEqual([
      { currency: "HUF", count: 1, openTotalCents: 1_190_000 },
      { currency: "USD", count: 1, openTotalCents: 1_190_000 },
    ]);
    expect(o.widgets.aging.d60plus).toEqual({ count: 1, cents: 1_190_000 });
  });
});

describe("V8: automatische Mahn-Mail scheitert", () => {
  const at = (min: number) => new Date(Date.now() + min * 60_000);
  async function setup() {
    const orgId = await makeOrg();
    await dbInternal.dunningStage.updateMany({ where: { orgId }, data: { autoSend: true } });
    await saveDunningSettings(orgId, { autoCreate: true, autoSend: true });
    await saveMailSettings(orgId, { host: "localhost", port: 2525, security: "NONE", fromName: "Mahntest", fromEmail: "m@example.org", defaultCc: "", defaultBcc: "", copyToSelf: false });
    const inv = await invoice(orgId, (await makeCustomer(orgId)).id);
    return { orgId, inv };
  }
  const notes = (orgId: string) => dbInternal.notification.findMany({ where: { orgId, type: "DUNNING_NOT_SENT" }, orderBy: { createdAt: "asc" } });

  it("sicher nicht angenommen: Meldung und neuer Versuch nach der Wartezeit, danach keiner mehr", async () => {
    const { orgId, inv } = await setup();
    const provider = createMemoryProvider();
    provider.failNext("Server lehnt ab", "NOT_SENT");
    const first = await runDunningJob(NOW, { orgId, provider });
    expect(first.created).toHaveLength(1);
    expect(first.errors).toHaveLength(1);
    const [n] = await notes(orgId);
    expect(n).toMatchObject({ entityId: inv.id });
    expect(n.body).not.toContain("Server lehnt ab");
    expect((await runDunningJob(at(5), { orgId, provider })).sent).toHaveLength(0);
    expect((await runDunningJob(at(16), { orgId, provider })).sent).toEqual(first.created);
    expect((await runDunningJob(at(200), { orgId, provider })).sent).toHaveLength(0);
    expect(provider.sent).toHaveLength(1);
    expect(await notes(orgId)).toHaveLength(1);
  });

  it("unklarer Ausgang: nur Meldung, kein zweiter Versand", async () => {
    const { orgId } = await setup();
    const provider = createMemoryProvider();
    provider.failNext("Timeout", "UNKNOWN");
    await runDunningJob(NOW, { orgId, provider });
    expect(await notes(orgId)).toHaveLength(1);
    expect((await runDunningJob(at(16), { orgId, provider })).sent).toHaveLength(0);
    expect(provider.sent).toHaveLength(0);
  });

  it("Rechnung inzwischen bezahlt: kein neuer Versuch", async () => {
    const { orgId, inv } = await setup();
    const provider = createMemoryProvider();
    provider.failNext("Server lehnt ab", "NOT_SENT");
    await runDunningJob(NOW, { orgId, provider });
    await dbInternal.invoice.update({ where: { id: inv.id }, data: { status: "PAID", paidAmountCents: inv.grossTotalCents } });
    expect((await runDunningJob(at(16), { orgId, provider })).sent).toHaveLength(0);
  });

  it("hoechstens drei Wiederholungen", () => {
    const t = new Date(0);
    expect(dunningMailRetryDue(1, t, new Date(15 * 60_000))).toBe(true);
    expect(dunningMailRetryDue(2, t, new Date(15 * 60_000))).toBe(false);
    expect(dunningMailRetryDue(4, t, new Date(DAY))).toBe(false);
  });
});
