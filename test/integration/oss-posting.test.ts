/** One-Stop-Shop im Buchungslauf: Steuer des Kundenlands auf eigene Konten, nie in die deutsche Zahllast. Testjahr 2031. */
import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { dbInternal } from "@/lib/db";
import { OSS_SYSTEM_KEYS } from "@/domain/accounting/chart/system-keys";
import { runPostingTasks } from "@/domain/accounting/posting/runner";
import { createManualEntry } from "@/domain/accounting/manual-entry";
import { getEuerReport } from "@/domain/accounting/report/euer/report";
import { getVatReturn } from "@/domain/accounting/report/vat/report";
import { createBusinessDocument } from "@/domain/document/create";
import { cancelInvoice } from "@/domain/invoice/cancel";
import { createDownpaymentInvoice } from "@/domain/invoice/downpayment";
import { createFinalInvoice } from "@/domain/invoice/final";
import { finalizeInvoice } from "@/domain/invoice/finalize";
import { decideOssInvoices, missingOssAccounts, saveOssSettings } from "@/domain/oss/settings";
import { allowEuRates, ossInvoice, privateCustomer } from "../helpers/oss-fixtures";
import { entriesFor, mkPostingInvoice, mkPostingOrg as mkOrg, pay, taskFor, type PostingTestOrg } from "../helpers/posting-fixtures";

const mkPostingOrg = async (opts: Parameters<typeof mkOrg>[0]): Promise<PostingTestOrg> => {
  const o = await mkOrg(opts);
  await allowEuRates(o.orgId);
  return o;
};

const YEAR = 2031;
const at = (day: string) => new Date(`${YEAR}-${day}T10:00:00.000Z`);
const NOW = at("12-30");
const run = (orgId: string) => runPostingTasks({ orgId, now: NOW });
const line = (accountNumber: number, side: "D" | "C", amountCents: number, vatKz: string | null = null, vatBaseCents: number | null = null) => expect.objectContaining({ accountNumber, side, amountCents, vatKz, vatBaseCents });

const vatOf = async (orgId: string, period: string) => getVatReturn(orgId, { year: YEAR, period, formYear: 2026, now: NOW });

/** Wie eine Firma, die ihre Buchhaltung vor dieser Fassung eingerichtet hat: ohne die Konten des One-Stop-Shops. */
async function removeOssAccounts(orgId: string): Promise<void> {
  await dbInternal.bookingCategory.deleteMany({ where: { orgId, key: "OSS_ZAHLUNG" } });
  await dbInternal.ledgerAccount.deleteMany({ where: { orgId, systemKey: { in: [...OSS_SYSTEM_KEYS] } } });
}

describe("ohne Einstellung", () => {
  it("Satz eines anderen Landes: Klärgrund in einfacher Sprache, nach dem Speichern bucht der Lauf von selbst", async () => {
    const o = await mkPostingOrg({ year: YEAR, name: "OSS Bestand" });
    await removeOssAccounts(o.orgId);
    const be = await ossInvoice(o, "BE", 21, at("02-03"));
    const paid = await pay(o, be.id, be.grossCents, at("02-10"));
    await run(o.orgId);
    const task = await taskFor(o.orgId, "INVOICE", be.id);
    expect(task).toMatchObject({ status: "BLOCKED", reasonCode: "OSS_NOT_SET" });
    expect(task?.reasonText).toContain("Nutzt du den One-Stop-Shop");
    expect(await taskFor(o.orgId, "PAYMENT", paid.recorded.id)).toMatchObject({ status: "BLOCKED" });
    expect(await missingOssAccounts(o.orgId)).toEqual([]);

    const saved = await saveOssSettings(o.orgId, { since: `${YEAR}-01-01`, defaultKind: "SERVICE" }, "tester", NOW);
    expect(saved).toMatchObject({ released: 1, missingAccounts: [] });
    await run(o.orgId);
    const [entry] = await entriesFor(o.orgId, "INVOICE", be.id);
    expect(entry?.lines).toEqual([line(1400, "D", 12100), line(8331, "C", 10000, "45", 10000), line(1728, "C", 2100)]);
    expect(await taskFor(o.orgId, "PAYMENT", paid.recorded.id)).toMatchObject({ status: "POSTED" });
    expect(await dbInternal.bookingCategory.count({ where: { orgId: o.orgId, key: "OSS_ZAHLUNG", ledgerAccountId: { not: null } } })).toBe(1);
  });

  it("19 % an einen EU-Privatkunden bleibt deutsche Steuer", async () => {
    const o = await mkPostingOrg({ year: YEAR, name: "OSS Aus" });
    const at19 = await ossInvoice(o, "AT", 19, at("02-03"));
    await run(o.orgId);
    const [entry] = await entriesFor(o.orgId, "INVOICE", at19.id);
    expect(entry?.lines).toEqual([line(1400, "D", 11900), line(8400, "C", 10000), line(1776, "C", 1900, "81", 10000)]);
  });

  it("Leistung vor dem Beginn bleibt ein Klärfall mit eigenem Hinweis", async () => {
    const o = await mkPostingOrg({ year: YEAR, name: "OSS Vorher" });
    await saveOssSettings(o.orgId, { since: `${YEAR}-04-01`, defaultKind: "SERVICE" }, "tester", NOW);
    const before = await ossInvoice(o, "BE", 21, at("04-02"), { delivery: at("03-31") });
    const first = await ossInvoice(o, "BE", 21, at("04-02"), { delivery: at("04-01") });
    await run(o.orgId);
    expect((await taskFor(o.orgId, "INVOICE", before.id))?.reasonText).toContain("vor deinem Beginn");
    expect(await taskFor(o.orgId, "INVOICE", first.id)).toMatchObject({ status: "POSTED" });
  });

  it("eine belegte Kontonummer anderer Art wird gemeldet und nie überschrieben, ein eigenes Konto gleicher Art übernommen", async () => {
    const o = await mkPostingOrg({ year: YEAR, name: "OSS Nummer belegt" });
    await removeOssAccounts(o.orgId);
    await dbInternal.ledgerAccount.createMany({ data: [{ orgId: o.orgId, number: 8331, name: "Eigener Aufwand", kind: "EXPENSE" }, { orgId: o.orgId, number: 8320, name: "Eigene Erlöse EU", kind: "REVENUE" }] });
    const saved = await saveOssSettings(o.orgId, { since: `${YEAR}-01-01`, defaultKind: "SERVICE" }, "tester", NOW);
    expect(saved.missingAccounts.map((a) => a.number)).toEqual([8331]);
    expect(await dbInternal.ledgerAccount.findFirst({ where: { orgId: o.orgId, number: 8320 }, select: { name: true, systemKey: true } })).toEqual({ name: "Eigene Erlöse EU", systemKey: "OSS_REVENUE_GOODS" });
    const be = await ossInvoice(o, "BE", 21, at("02-03"));
    await run(o.orgId);
    expect(await taskFor(o.orgId, "INVOICE", be.id)).toMatchObject({ status: "BLOCKED", reasonCode: "MISSING_TAX_ACCOUNT" });
    expect((await missingOssAccounts(o.orgId)).map((a) => a.systemKey)).toEqual(["OSS_REVENUE_SERVICE"]);
  });
});

describe.each(["SOLL", "IST"] as const)("mit Einstellung, %s-Versteuerung", (taxation) => {
  let o: PostingTestOrg;
  beforeAll(async () => {
    o = await mkPostingOrg({ year: YEAR, taxation, name: `OSS ${taxation}` });
    await saveOssSettings(o.orgId, { since: `${YEAR}-01-01`, defaultKind: "SERVICE" }, "tester", NOW);
  }, 60_000);

  it.each([
    ["BE", 21, 2100],
    ["FI", 25.5, 2550],
    ["CY", 19, 1900],
  ] as const)("%s %d %%: Steuer entsteht mit der Rechnung, Zahlung ohne Umbuchung", async (country, rate, tax) => {
    const inv = await ossInvoice(o, country, rate, at("02-03"));
    const paid = await pay(o, inv.id, inv.grossCents, at("02-10"));
    await run(o.orgId);
    const [entry] = await entriesFor(o.orgId, "INVOICE", inv.id);
    expect(entry?.lines).toEqual([line(1400, "D", 10000 + tax), line(8331, "C", 10000, "45", 10000), line(1728, "C", tax)]);
    const [payment] = await entriesFor(o.orgId, "PAYMENT", paid.recorded.id);
    expect(payment?.lines.map((l) => [l.side, l.amountCents])).toEqual([["D", 10000 + tax], ["C", 10000 + tax]]);
    expect(await entriesFor(o.orgId, "TAX_TRANSFER", paid.recorded.id)).toEqual([]);
  });

  it("Waren gehen auf die Konten für Lieferungen", async () => {
    const inv = await ossInvoice(o, "FR", 20, at("02-03"), { ossCategory: "GOODS_DISTANCE" });
    await run(o.orgId);
    const [entry] = await entriesFor(o.orgId, "INVOICE", inv.id);
    expect(entry?.lines).toEqual([line(1400, "D", 12000), line(8320, "C", 10000, "45", 10000), line(1767, "C", 2000)]);
  });

  it("Storno im selben und in einem späteren Quartal dreht dieselben Konten, auch nach einer Zahlung", async () => {
    for (const day of ["02-20", "07-05"]) {
      const inv = await ossInvoice(o, "BE", 21, at("02-03"));
      if (day === "07-05") await pay(o, inv.id, inv.grossCents, at("03-01"));
      await cancelInvoice(inv.id, { orgId: o.orgId, now: at(day) });
      const storno = await dbInternal.invoice.findFirstOrThrow({ where: { correctsInvoiceId: inv.id }, select: { id: true } });
      await run(o.orgId);
      expect(await taskFor(o.orgId, "INVOICE", storno.id)).toMatchObject({ status: "POSTED" });
      const [entry] = await entriesFor(o.orgId, "INVOICE", storno.id);
      expect(entry?.lines).toEqual(expect.arrayContaining([line(1400, "C", 12100), line(8331, "D", 10000, "45", -10000), line(1728, "D", 2100)]));
    }
  });

  it("Skonto mindert Umsatz und Steuer des Kundenlands", async () => {
    const inv = await ossInvoice(o, "BE", 21, at("02-03"), { skonto: true });
    const r = await pay(o, inv.id, 11858, at("02-05"), { applySkonto: true });
    await run(o.orgId);
    const [entry] = await entriesFor(o.orgId, "PAYMENT", r.recorded.id);
    expect(entry?.lines).toContainEqual(line(8730, "D", 200, "45", -200));
    expect(entry?.lines).toContainEqual(line(1728, "D", 42));
  });

  it("19 % in einem Land mit anderem Regelsatz: erst bestätigen, dann deutsche Steuer", async () => {
    const inv = await ossInvoice(o, "AT", 19, at("02-03"));
    await run(o.orgId);
    expect(await taskFor(o.orgId, "INVOICE", inv.id)).toMatchObject({ status: "BLOCKED", reasonCode: "OSS_RATE_CHECK" });
    expect(await decideOssInvoices(o.orgId, { invoiceIds: [inv.id], decision: "DOMESTIC" }, "tester", NOW)).toEqual({ decided: 1, released: 1 });
    await run(o.orgId);
    const [entry] = await entriesFor(o.orgId, "INVOICE", inv.id);
    expect(entry?.lines).toContainEqual(expect.objectContaining({ accountNumber: 8400, side: "C", amountCents: 10000 }));
    await expect(decideOssInvoices(o.orgId, { invoiceIds: [inv.id], decision: "OSS" }, "tester", NOW)).rejects.toThrow(/schon mit deutscher Steuer gebucht/);
  });

  it("Abschlag auf das Anzahlungskonto, die Schlussrechnung löst ihn auf: Umsatz und Steuer stimmen am Ende", async () => {
    const customerId = await privateCustomer(o.orgId, "BE");
    const quote = await createBusinessDocument(
      o.orgId,
      { kind: "ANGEBOT", customerId, taxScheme: "REGULAR", currency: "EUR", lines: [{ lineType: "ITEM", description: "Kurs", quantityMilli: 1000, unit: "C62", unitNetPriceCents: 100000, taxRate: 21, taxCategory: "S", discountPermille: 0, discountCents: 0 }] },
      { now: at("02-03") },
    );
    const dp = await finalizeInvoice((await createDownpaymentInvoice(o.orgId, { sourceType: "QUOTE", sourceId: quote.id, mode: "PERCENT", permille: 300 }, { now: at("02-03") })).id, { now: at("02-03"), actor: "tester" });
    await pay(o, dp.id, dp.grossTotalCents, at("02-10"));
    await run(o.orgId);
    const [dpEntry] = await entriesFor(o.orgId, "INVOICE", dp.id);
    expect(dpEntry?.lines).toEqual([line(1400, "D", 36300), line(1710, "C", 30000, "45", 30000), line(1728, "C", 6300)]);
    const fin = await finalizeInvoice((await createFinalInvoice(o.orgId, { sourceType: "QUOTE", sourceId: quote.id }, { now: at("05-04") })).id, { now: at("05-04"), actor: "tester" });
    await run(o.orgId);
    expect(await taskFor(o.orgId, "INVOICE", fin.id)).toMatchObject({ status: "POSTED" });
    const [finEntry] = await entriesFor(o.orgId, "INVOICE", fin.id);
    const sum = (n: number) => (finEntry?.lines ?? []).filter((l) => l.accountNumber === n).reduce((s, l) => s + (l.side === "C" ? l.amountCents : -l.amountCents), 0);
    expect([sum(8331), sum(1728), sum(1710), sum(1400)]).toEqual([100000, 21000 - 6300, -30000, -(121000 - 36300)]);
  });
});

describe("Auswertungen", () => {
  it("Voranmeldung: nur Kennzahl 45, keine Zahllast; EÜR: Umsatz ohne deutsche Steuer, Steuer als vereinnahmt", async () => {
    const o = await mkPostingOrg({ year: YEAR, name: "OSS Berichte" });
    await saveOssSettings(o.orgId, { since: `${YEAR}-01-01`, defaultKind: "SERVICE" }, "tester", NOW);
    const de = await mkPostingInvoice(o, at("02-02"));
    await pay(o, de.id, de.grossCents, at("02-05"));
    await run(o.orgId);
    const before = await vatOf(o.orgId, "Q1");
    const be = await ossInvoice(o, "BE", 21, at("02-03"));
    await pay(o, be.id, be.grossCents, at("02-10"));
    await run(o.orgId);
    const after = await vatOf(o.orgId, "Q1");
    const kz = (r: typeof after, n: number) => r.lines.find((l) => l.kz === n);
    expect(after.kz83Cents).toBe(before.kz83Cents);
    expect(kz(after, 81)).toEqual(kz(before, 81));
    expect(kz(after, 45)?.baseEuro).toBe(100);
    expect(kz(after, 45)?.taxCents ?? null).toBeNull();

    // Überweisung an das BZSt: gezahlte Umsatzsteuer in der EÜR, auch das nie in der Voranmeldung.
    await createManualEntry(o.orgId, { mode: "CATEGORY", categoryKey: "OSS_ZAHLUNG", flow: "OUT", grossCents: 2100, moneyAccountNumber: 1200, date: `${YEAR}-04-28`, text: "OSS 1. Quartal", reason: "Zahlung an das BZSt laut Kontoauszug", idempotencyKey: randomUUID() }, "tester", { now: NOW });
    expect((await vatOf(o.orgId, "Q2")).kz83Cents).toBe(0);

    const euer = await getEuerReport(o.orgId, { year: YEAR, formYear: 2026, now: NOW });
    const cents = (n: number) => euer.lines.find((l) => l.line === n)?.formCents;
    expect(cents(16)).toBe(10000);
    expect(cents(17)).toBe(1900 + 2100);
    expect(cents(59)).toBe(2100);
  });

  it("SKR04 nutzt die passenden Konten", async () => {
    const o = await mkPostingOrg({ year: YEAR, chart: "SKR04", name: "OSS SKR04" });
    await saveOssSettings(o.orgId, { since: `${YEAR}-01-01`, defaultKind: "GOODS" }, "tester", NOW);
    const a = await ossInvoice(o, "BE", 21, at("02-03"));
    const b = await ossInvoice(o, "BE", 21, at("02-03"), { ossCategory: "ELECTRONIC_SERVICE" });
    await run(o.orgId);
    const numbers = async (id: string) => (await entriesFor(o.orgId, "INVOICE", id))[0]?.lines.map((l) => l.accountNumber);
    expect(await numbers(a.id)).toEqual([1200, 4320, 3817]);
    expect(await numbers(b.id)).toEqual([1200, 4331, 3798]);
  });
});
