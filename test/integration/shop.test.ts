/** Onlineshops: verbinden, lesen, Belege, Zahlungen, Erstattungen. Nur gegen Attrappen, nie gegen einen echten Shop. */
import { describe, expect, it } from "vitest";
import { dbInternal } from "@/lib/db";
import { connectShop, findShop, previewOrders, removeShop, saveShopSettings } from "@/domain/shop/store";
import { importAmazonFile, runShopNow, runShopsJob } from "@/domain/shop/run";
import { creditRefund, dismissOrder, draftOrder, retryAll, retryOrder } from "@/domain/shop/manage";
import { saveOssSettings } from "@/domain/oss/settings";
import { createProduct } from "@/domain/product/save";
import { bookStock } from "@/domain/stock/book";
import { runPostingTasks } from "@/domain/accounting/posting/runner";
import { finalizeInvoice } from "@/domain/invoice/finalize";
import type { ShopSettingsInput } from "@/schemas/shop";
import { mkPostingOrg } from "../helpers/posting-fixtures";
import { amazonFile, FakeShopify, FakeShopware, FakeWoo, type WooInput } from "../helpers/shop-fixtures";

const YEAR = 2031;
const at = (day: string, time = "10:00:00") => new Date(`${YEAR}-${day}T${time}.000Z`);
const iso = (day: string, time?: string) => at(day, time).toISOString();
process.env.AUTH_SECRET = "shop-test-geheimnis-0123456789abcdef";
const wait = async () => {};
let n = 0;

async function shopOf(settings: Partial<ShopSettingsInput> = {}, opts: { taxation?: "SOLL" | "IST"; enabled?: boolean; smallBusiness?: boolean; oss?: boolean } = {}) {
  const org = await mkPostingOrg({ year: YEAR, enabled: opts.enabled ?? true, ...(opts.taxation ? { taxation: opts.taxation } : {}) });
  if (opts.smallBusiness) await dbInternal.organization.update({ where: { id: org.orgId }, data: { smallBusiness: true, defaultTaxScheme: "KLEINUNTERNEHMER" } });
  if (opts.oss) await saveOssSettings(org.orgId, { since: `${YEAR}-01-01`, defaultKind: "GOODS" }, "tester", at("01-02"));
  const woo = new FakeWoo();
  const deps = { http: woo.http, wait };
  const { id } = await connectShop(org.orgId, { provider: "WOOCOMMERCE", name: "Tassenladen", address: `shop${++n}.example.com`, key: "ck_test", secret: "cs_test" }, "tester", { now: at("02-01"), deps });
  await saveShopSettings(org.orgId, id, { mode: "INVOICE", importFrom: `${YEAR}-01-01`, ...settings }, { activate: true, now: at("02-01") });
  const run = async (now: Date) => {
    const r = await runShopNow(org.orgId, id, "tester", now, deps);
    if (r.locked) throw new Error("gesperrt");
    return r.result;
  };
  const orders = () => dbInternal.shopOrder.findMany({ where: { connectionId: id }, orderBy: { orderedAt: "asc" }, include: { invoice: { include: { lines: { orderBy: { position: "asc" } }, payments: true } }, income: { include: { lines: { orderBy: { position: "asc" } }, payments: true } }, refunds: true } });
  return { ...org, id, woo, deps, run, orders };
}

const order = (id: number, day = "02-03", over: Partial<WooInput> = {}): WooInput => ({
  id, day: iso(day), total: "23.80", tax: "3.80", items: [{ id: id * 100, sku: "T1", quantity: 2, net: "15.00", tax: "2.85" }], shipping: { net: "5.00", tax: "0.95" }, ...over,
});

describe("Verbinden", () => {
  it("testet vor dem Speichern, legt Zugangsdaten verschlüsselt ab und zeigt eine Vorschau ohne zu speichern", async () => {
    const s = await shopOf();
    const row = await findShop(s.orgId, s.id);
    expect(row.secretsEnc).not.toContain("cs_test");
    s.woo.orders = [1, 2, 3, 4, 5, 6].map((i) => order(i, `02-0${i}`));
    const list = await previewOrders(s.orgId, s.id, 5, { now: at("02-07"), deps: s.deps });
    expect(list.map((o) => o.number)).toEqual(["6", "5", "4", "3", "2"]);
    expect(await dbInternal.shopOrder.count({ where: { connectionId: s.id } })).toBe(0);
    const input = { provider: "WOOCOMMERCE", name: "X", address: "anderer.example.com", key: "ck_falsch", secret: "cs_test" };
    await expect(connectShop(s.orgId, input, "tester", { deps: s.deps })).rejects.toMatchObject({ code: "LOGIN_FAILED" });
    expect(await dbInternal.shopConnection.count({ where: { orgId: s.orgId } })).toBe(1);
    await expect(connectShop(s.orgId, { ...input, key: "ck_test", address: row.host! }, "tester", { deps: s.deps })).rejects.toThrow("schon verbunden");
  });

  it("gehört nur der eigenen Firma; Trennen löscht die Zugangsdaten und behält die Bestellungen", async () => {
    const s = await shopOf();
    const other = await mkPostingOrg({ year: YEAR, enabled: false });
    await expect(findShop(other.orgId, s.id)).rejects.toThrow("nicht gefunden");
    s.woo.orders = [order(1)];
    await s.run(at("02-04"));
    const [o] = await s.orders();
    await expect(dismissOrder(other.orgId, o!.id)).rejects.toThrow("nicht gefunden");
    await removeShop(s.orgId, s.id);
    expect(await dbInternal.shopConnection.findUnique({ where: { id: s.id } })).toMatchObject({ secretsEnc: null, tokenEnc: null, status: "REMOVED" });
    expect(await dbInternal.shopOrder.count({ where: { connectionId: s.id } })).toBe(1);
  });
});

describe("Ich schreibe die Rechnung hier", () => {
  it("Standard ist ein Entwurf ohne Zahlung, der zweite Lauf legt nichts doppelt an", async () => {
    const s = await shopOf();
    s.woo.orders = [order(1)];
    expect(await s.run(at("02-03", "20:00:00"))).toMatchObject({ read: 1, created: 1, done: 1, error: null });
    expect(await s.run(at("02-04"))).toMatchObject({ read: 1, created: 0, done: 0 });
    const [o, ...rest] = await s.orders();
    expect(rest).toEqual([]);
    expect(o).toMatchObject({ state: "DONE", paymentAt: null, invoice: { status: "DRAFT", number: null, grossTotalCents: 2_380, orderNumber: "1", payments: [] } });
    expect(o!.invoice!.lines.map((l) => [l.description, l.quantityMilli, l.unitNetPriceCents, l.taxRate, l.lineNetCents])).toEqual([["Tasse", 2_000, 750, 19, 1_500], ["Versand (DHL)", 1_000, 500, 19, 500]]);
    expect(await dbInternal.emailLog.count({ where: { docId: o!.invoiceId! } })).toBe(0);
    // Wird der Entwurf von Hand fertig gemacht, folgt die Zahlung.
    await finalizeInvoice(o!.invoiceId!, { now: at("02-05"), actor: "tester" });
    await s.run(at("02-05"));
    expect((await s.orders())[0]).toMatchObject({ invoice: { status: "PAID", payments: [{ method: "PAYPAL", provider: "SHOP", amountCents: 2_380, reference: "TX1" }] } });
  });

  it("fertige Rechnung mit Zahlung auf Geldtransit; Vorkasse bleibt offen für den Bankabgleich", async () => {
    const s = await shopOf({ invoiceAction: "FINAL" });
    s.woo.orders = [order(1), order(2, "02-03", { method: "bacs", methodTitle: "Direkte Banküberweisung" }), order(3, "02-03", { status: "on-hold", paid: false })];
    await s.run(at("02-04"));
    const [a, b, c] = await s.orders();
    expect(a!.invoice).toMatchObject({ status: "PAID" });
    expect(a!.invoice!.number).toMatch(/^PR/);
    expect(b!.invoice).toMatchObject({ status: "FINALIZED", paidAmountCents: 0 });
    expect(c).toMatchObject({ state: "WAITING", invoiceId: null });
    await runPostingTasks({ orgId: s.orgId, now: at("02-04") });
    const entry = await dbInternal.journalEntry.findFirst({ where: { orgId: s.orgId, origin: "PAYMENT", originId: a!.invoice!.payments[0]!.id }, include: { lines: true } });
    expect(entry?.lines.find((l) => l.side === "D")?.accountNumber).toBe(1360);
  });

  it("Käufer werden wiedergefunden, auch nach einer zweiten Bestellung", async () => {
    const s = await shopOf();
    s.woo.orders = [order(7), { ...order(8), id: 8 }];
    await s.run(at("02-04"));
    const before = await dbInternal.customer.count({ where: { orgId: s.orgId } });
    s.woo.orders.push({ ...order(7, "02-04"), id: 9 });
    const raw = s.woo.http;
    // Bestellung 9 kommt von derselben Person wie Bestellung 7.
    s.deps.http = (host) => async (req) => {
      const r = await raw(host)(req);
      return { ...r, body: r.body.replaceAll("Beispiel9", "Beispiel7").replaceAll("kunde9@", "kunde7@") };
    };
    await s.run(at("02-05"));
    expect(await dbInternal.customer.count({ where: { orgId: s.orgId } })).toBe(before);
    const [a, , c] = await s.orders();
    expect(c!.invoice!.customerId).toBe(a!.invoice!.customerId);
  });

  it("verschickt nur mit fertiger Rechnung und eingeschaltetem Häkchen", async () => {
    const s = await shopOf({ invoiceAction: "DRAFT", sendMail: true });
    expect((await findShop(s.orgId, s.id)).sendMail).toBe(false);
    await saveShopSettings(s.orgId, s.id, { mode: "INVOICE", invoiceAction: "FINAL", sendMail: true, importFrom: `${YEAR}-01-01` }, { now: at("02-01") });
    expect((await findShop(s.orgId, s.id)).sendMail).toBe(true);
    s.woo.orders = [order(1)];
    await s.run(at("02-04"));
    const [o] = await s.orders();
    expect(await dbInternal.invoiceAutoSend.count({ where: { invoiceId: o!.invoiceId! } })).toBe(1);
  });

  it("Firmenkunde im EU-Ausland mit USt-IdNr. ohne Steuer, Kleinunternehmer und Drittland", async () => {
    const s = await shopOf({ invoiceAction: "FINAL" });
    s.woo.orders = [
      order(1, "02-03", { total: "20.00", tax: "0.00", items: [{ net: "20.00", tax: "0" }], shipping: undefined, country: "AT", vatId: "ATU12345675", company: "Muster GmbH" }),
      order(2, "02-04", { total: "20.00", tax: "0.00", items: [{ net: "20.00", tax: "0" }], shipping: undefined, country: "CH" }),
      order(3, "02-05", { total: "20.00", tax: "0.00", items: [{ net: "20.00", tax: "0" }], shipping: undefined, country: "AT" }),
    ];
    await s.run(at("02-06"));
    const [a, b, c] = await s.orders();
    expect([a!.reasonCode, a!.reasonText]).toEqual([null, null]);
    expect(a!.invoice).toMatchObject({ taxScheme: "IG_LIEFERUNG", taxTotalCents: 0 });
    expect(b!.invoice).toMatchObject({ taxScheme: "AUSFUHR" });
    expect(c).toMatchObject({ state: "REVIEW", reasonCode: "EU_WITHOUT_TAX", invoiceId: null });
    const ku = await shopOf({ invoiceAction: "FINAL" }, { smallBusiness: true, enabled: false });
    ku.woo.orders = [order(1, "02-03", { total: "20.00", tax: "0.00", items: [{ net: "20.00", tax: "0" }], shipping: undefined }), order(2, "02-04")];
    await ku.run(at("02-06"));
    const [d, e] = await ku.orders();
    expect(d!.invoice).toMatchObject({ taxScheme: "KLEINUNTERNEHMER", grossTotalCents: 2_000 });
    expect(e).toMatchObject({ state: "REVIEW", reasonCode: "KU_WITH_TAX" });
  });

  it("Privatkunde im EU-Ausland: ohne OSS-Einstellung prüfen, danach klappt „noch einmal“", async () => {
    const s = await shopOf({ invoiceAction: "FINAL" });
    await dbInternal.documentSettings.upsert({ where: { orgId: s.orgId }, create: { orgId: s.orgId }, update: {} });
    s.woo.orders = [order(1, "02-03", { total: "24.00", tax: "4.00", items: [{ net: "20.00", tax: "4.00" }], shipping: undefined, country: "AT", rates: { 1: 20 } })];
    await s.run(at("02-04"));
    let [o] = await s.orders();
    expect(o).toMatchObject({ state: "REVIEW", reasonCode: "OSS_NOT_SET" });
    await saveOssSettings(s.orgId, { since: `${YEAR}-01-01`, defaultKind: "GOODS" }, "tester", at("02-04"));
    await retryAll(s.orgId, s.id, "tester", at("02-04"));
    [o] = await s.orders();
    expect(o!.reasonText).toBeNull();
    expect(o!.invoice).toMatchObject({ grossTotalCents: 2_400, taxTotalCents: 400 });
    expect(o!.invoice!.lines[0]).toMatchObject({ taxRate: 20, ossCategory: "GOODS_DISTANCE" });
  });

  it("unklarer Fall als Entwurf oder selbst kümmern", async () => {
    const s = await shopOf({ invoiceAction: "FINAL" });
    s.woo.orders = [order(1, "02-03", { postcode: "27498" }), order(2, "02-04", { postcode: "27498" })];
    await s.run(at("02-05"));
    let [a, b] = await s.orders();
    expect(a).toMatchObject({ reasonCode: "SPECIAL_REGION" });
    await draftOrder(s.orgId, a!.id, "tester", at("02-05"));
    await dismissOrder(s.orgId, b!.id, at("02-05"));
    await s.run(at("02-06"));
    [a, b] = await s.orders();
    expect(a!.invoice).toMatchObject({ status: "DRAFT" });
    expect(b).toMatchObject({ state: "IGNORED", reasonCode: "BY_USER", invoiceId: null });
    await retryOrder(s.orgId, b!.id, "tester", at("02-06"));
    expect((await s.orders())[1]).toMatchObject({ state: "REVIEW", reasonCode: "SPECIAL_REGION" });
  });

  it("Erstattung: Teilbetrag und Rest als Gutschrift, Zahlung gegengebucht", async () => {
    const s = await shopOf({ invoiceAction: "FINAL" });
    s.woo.orders = [order(1)];
    await s.run(at("02-04"));
    s.woo.orders[0] = { ...s.woo.orders[0]!, modified: iso("02-06"), refunds: [{ id: 51, day: iso("02-06"), amount: "8.93", items: [{ id: 100, net: "7.50", tax: "1.43" }] }] };
    await s.run(at("02-07"));
    let [o] = await s.orders();
    expect(o!.refunds).toMatchObject([{ state: "DONE", grossCents: 893 }]);
    const credit = await dbInternal.invoice.findUniqueOrThrow({ where: { id: o!.refunds[0]!.creditInvoiceId! }, include: { lines: true } });
    expect(credit).toMatchObject({ type: "CREDIT_NOTE", grossTotalCents: -893, correctsInvoiceId: o!.invoiceId });
    expect(o!.invoice).toMatchObject({ status: "PAID" });
    expect(o!.invoice!.payments.filter((p) => p.provider === "SHOP" || p.kind === "REVERSAL").map((p) => [p.kind, p.amountCents])).toEqual([["PAYMENT", 2_380], ["REVERSAL", -893]]);
    await s.run(at("02-08"));
    expect(await dbInternal.invoice.count({ where: { orgId: s.orgId, type: "CREDIT_NOTE" } })).toBe(1);
    // Noch eine Bestellung, im Entwurf-Modus ganz erstattet: erst auf Klick.
    await saveShopSettings(s.orgId, s.id, { mode: "INVOICE", invoiceAction: "DRAFT", importFrom: `${YEAR}-01-01` }, { now: at("02-08") });
    s.woo.orders.push(order(2, "02-08"));
    await s.run(at("02-09"));
    [, o] = await s.orders();
    await finalizeInvoice(o!.invoiceId!, { now: at("02-09"), actor: "tester" });
    s.woo.orders[1] = { ...s.woo.orders[1]!, status: "refunded", modified: iso("02-10"), refunds: [{ id: 52, day: iso("02-10"), amount: "23.80" }] };
    await s.run(at("02-11"));
    [, o] = await s.orders();
    expect(o!.refunds).toMatchObject([{ state: "REVIEW", reasonCode: "REFUND_CREDIT" }]);
    await creditRefund(s.orgId, o!.refunds[0]!.id, "tester", at("02-11"));
    [, o] = await s.orders();
    expect(o!.refunds).toMatchObject([{ state: "DONE" }]);
    const full = await dbInternal.invoice.findUniqueOrThrow({ where: { id: o!.refunds[0]!.creditInvoiceId! }, include: { lines: true } });
    expect(full.grossTotalCents).toBe(-2_380);
    expect(full.lines).toHaveLength(2);
  });

  it("vor der Übernahme ganz erstattet: kein Beleg; danach geändert: Hinweis", async () => {
    const s = await shopOf({ invoiceAction: "FINAL" });
    s.woo.orders = [order(1, "02-03", { status: "refunded", refunds: [{ id: 5, day: iso("02-03"), amount: "23.80" }] }), order(2, "02-04")];
    await s.run(at("02-05"));
    let [a, b] = await s.orders();
    expect(a).toMatchObject({ state: "IGNORED", reasonCode: "REFUNDED_BEFORE", invoiceId: null, refunds: [{ state: "IGNORED" }] });
    s.woo.orders[1] = { ...order(2, "02-04", { total: "35.70", tax: "5.70", items: [{ net: "25.00", tax: "4.75" }] }), modified: iso("02-06") };
    await s.run(at("02-06"));
    [a, b] = await s.orders();
    expect(b).toMatchObject({ state: "REVIEW", reasonCode: "CHANGED_AFTER", invoice: { grossTotalCents: 2_380 } });
    await dismissOrder(s.orgId, b!.id, at("02-06"));
    await s.run(at("02-06", "12:00:00"));
    expect((await s.orders())[1]).toMatchObject({ state: "DONE", reasonCode: null });
  });

  it("bucht beim Festschreiben den Lagerabgang", async () => {
    const s = await shopOf({ invoiceAction: "FINAL", deductStock: true });
    const p = await createProduct(s.orgId, { name: "Tasse", articleNumber: "T1", netPriceCents: 750, trackStock: true });
    await bookStock(s.orgId, p.id, { type: "RECEIPT", quantityMilli: 10_000, requestKey: "anfang-1" }, { actor: "tester", now: at("02-01") });
    s.woo.orders = [order(1)];
    await s.run(at("02-04"));
    const sum = await dbInternal.stockMovement.aggregate({ where: { orgId: s.orgId, productId: p.id }, _sum: { quantityMilli: true } });
    expect(sum._sum.quantityMilli).toBe(8_000);
  });
});

describe("Abbruch und Fehler", () => {
  it("bricht der Abruf mittendrin ab, geht nichts verloren und nichts doppelt", async () => {
    const s = await shopOf();
    s.woo.pageSize = 2;
    s.woo.orders = [1, 2, 3, 4, 5].map((i) => order(i, `02-0${i}`));
    s.woo.breakAtPage = 2;
    const r = await s.run(at("02-06"));
    expect(r).toMatchObject({ created: 2, done: 2, error: "SHOP_DOWN" });
    expect(await findShop(s.orgId, s.id)).toMatchObject({ syncedUntil: null, lastRunOk: false, lastRunError: "SHOP_DOWN" });
    s.woo.breakAtPage = null;
    expect(await s.run(at("02-06", "12:00:00"))).toMatchObject({ created: 3, done: 3, error: null });
    expect(await dbInternal.invoice.count({ where: { orgId: s.orgId } })).toBe(5);
    expect(await dbInternal.shopRun.findMany({ where: { connectionId: s.id }, orderBy: { startedAt: "asc" }, select: { ordersNew: true, errorCode: true } })).toEqual([{ ordersNew: 2, errorCode: "SHOP_DOWN" }, { ordersNew: 3, errorCode: null }]);
  });

  it("der Zeitplaner ruft nach 30 Minuten wieder ab, nach einem Fehler nach einer Stunde, und meldet falsche Zugangsdaten", async () => {
    const s = await shopOf();
    s.woo.orders = [order(1, "02-03", { postcode: "27498" })];
    const count = () => dbInternal.shopRun.count({ where: { connectionId: s.id } });
    await runShopsJob(at("02-04"), s.deps);
    await runShopsJob(at("02-04", "10:10:00"), s.deps);
    expect(await count()).toBe(1);
    s.woo.broken = 401;
    await runShopsJob(at("02-04", "10:31:00"), s.deps);
    await runShopsJob(at("02-04", "11:10:00"), s.deps);
    expect(await count()).toBe(2);
    const notes = await dbInternal.notification.findMany({ where: { orgId: s.orgId, type: { in: ["SHOP_REVIEW", "SHOP_ERROR"] } }, select: { type: true, link: true }, orderBy: { type: "asc" } });
    expect(notes).toEqual([{ type: "SHOP_ERROR", link: `/shops/${s.id}` }, { type: "SHOP_REVIEW", link: `/shops/${s.id}?status=review` }]);
  });
});

describe("Der Shop schreibt die Rechnung", () => {
  it("einzeln: Entwurf als Standard, auf Wunsch gebucht und bezahlt", async () => {
    const s = await shopOf({ mode: "INCOME" });
    s.woo.orders = [order(1)];
    await s.run(at("02-04"));
    expect((await s.orders())[0]).toMatchObject({ state: "DONE", income: { status: "DRAFT", grossCents: 2_380, number: null, buyerCountry: "DE" } });
    await saveShopSettings(s.orgId, s.id, { mode: "INCOME", autoBook: true, importFrom: `${YEAR}-01-01` }, { now: at("02-04") });
    s.woo.orders.push(order(2, "02-04"), order(3, "02-04", { method: "bacs", methodTitle: "Vorkasse" }));
    await s.run(at("02-05"));
    const [, b, c] = await s.orders();
    expect(b!.income).toMatchObject({ status: "CONFIRMED", lines: [{ taxRate: 19, netCents: 2_000, taxCents: 380 }], payments: [{ method: "ONLINE", amountCents: 2_380 }] });
    expect(c!.income).toMatchObject({ status: "CONFIRMED", number: "3", payments: [] });
  });

  it("Tagessumme je Land und Satz, heutiger Tag wartet, Erstattung mindert den Tag", async () => {
    const s = await shopOf({ mode: "INCOME", incomeGrouping: "DAILY", autoBook: true }, { oss: true });
    const at20 = { country: "AT", rates: { 1: 20 }, total: "24.00", tax: "4.00", items: [{ net: "20.00", tax: "4.00" }], shipping: undefined };
    const mixed = { total: "22.60", tax: "2.60", items: [{ net: "10.00", tax: "1.90" }, { net: "10.00", tax: "0.70", rateId: 2 }], shipping: undefined, rates: { 1: 19, 2: 7 } };
    s.woo.orders = [order(1), order(2, "02-03", mixed), order(3, "02-03", at20), order(4, "02-04")];
    await s.run(at("02-04", "20:00:00"));
    const rows = await s.orders();
    expect(rows.map((o) => o.state)).toEqual(["DONE", "DONE", "DONE", "OPEN"]);
    expect(rows[0]!.incomeId).toBe(rows[1]!.incomeId);
    expect(rows[0]!.income).toMatchObject({ grossCents: 4_640, buyerName: "Tassenladen", lines: [{ taxRate: 19, netCents: 3_000, taxCents: 570 }, { taxRate: 7, netCents: 1_000, taxCents: 70 }], payments: [{ amountCents: 4_640 }] });
    expect(rows[2]!.income).toMatchObject({ grossCents: 2_400, buyerCountry: "AT", ossKind: "GOODS" });
    s.woo.orders[0] = { ...s.woo.orders[0]!, modified: iso("02-04", "21:00:00"), refunds: [{ id: 9, day: iso("02-04", "21:00:00"), amount: "5.95", items: [{ net: "5.00", tax: "0.95" }] }] };
    await s.run(at("02-05"));
    const after = await s.orders();
    expect(after[3]!.income).toMatchObject({ grossCents: 1_785, lines: [{ taxRate: 19, netCents: 1_500, taxCents: 285 }] });
    expect(after[0]!.refunds).toMatchObject([{ state: "DONE", incomeId: after[3]!.incomeId }]);
  });

  it("Tagessumme vieler Bestellungen mit Rundung lässt sich buchen", async () => {
    const s = await shopOf({ mode: "INCOME", incomeGrouping: "DAILY", autoBook: true });
    s.woo.orders = Array.from({ length: 30 }, (_, i) => order(i + 1, "02-03", { total: "0.99", tax: "0.16", items: [{ net: "0.83", tax: "0.16" }], shipping: undefined }));
    await s.run(at("02-04"));
    const [o] = await s.orders();
    expect(o!.income).toMatchObject({ status: "CONFIRMED", grossCents: 2_970, lines: [{ netCents: 2_496, taxCents: 474 }] });
  });

  it("gebuchte Einnahme: Korrektur am Tag der Erstattung, der Rest bleibt bezahlt; zweimal laufen ändert nichts", async () => {
    const s = await shopOf({ mode: "INCOME", autoBook: true });
    s.woo.orders = [order(1)];
    await s.run(at("02-04"));
    s.woo.orders[0] = { ...s.woo.orders[0]!, modified: iso("03-02"), refunds: [{ id: 9, day: iso("03-02"), amount: "8.93", items: [{ net: "7.50", tax: "1.43" }] }] };
    await s.run(at("03-03"));
    await s.run(at("03-04"));
    const [o] = await s.orders();
    expect(o!.refunds).toMatchObject([{ state: "DONE" }]);
    const credits = await dbInternal.externalIncome.findMany({ where: { orgId: s.orgId, kind: "CREDIT_NOTE" } });
    expect(credits).toMatchObject([{ status: "CONFIRMED", grossCents: 893, number: "1-E1", correctsId: o!.incomeId }]);
    const active = await dbInternal.externalIncomePayment.findMany({ where: { incomeId: o!.incomeId!, reversesPaymentId: null, reversedBy: { is: null } } });
    expect(active.map((p) => p.amountCents)).toEqual([1_487]);
  });

  it("Ist-Versteuerung: Erstattung in einem anderen Monat bucht ein Mensch", async () => {
    const s = await shopOf({ mode: "INCOME", autoBook: true }, { taxation: "IST" });
    s.woo.orders = [order(1)];
    await s.run(at("02-04"));
    s.woo.orders[0] = { ...s.woo.orders[0]!, modified: iso("03-02"), refunds: [{ id: 9, day: iso("03-02"), amount: "23.80" }] };
    await s.run(at("03-03"));
    expect((await s.orders())[0]).toMatchObject({ refunds: [{ state: "REVIEW", reasonCode: "REFUND_IST_MONTH" }], income: { payments: [{ amountCents: 2_380 }] } });
  });

  it("Erstattung zu einem Entwurf macht ihn kleiner, ganz erstattet verwirft ihn", async () => {
    const s = await shopOf({ mode: "INCOME" });
    s.woo.orders = [order(1), order(2, "02-04")];
    await s.run(at("02-05"));
    s.woo.orders = [
      { ...s.woo.orders[0]!, modified: iso("02-06"), refunds: [{ id: 1, day: iso("02-06"), amount: "5.95", items: [{ net: "5.00", tax: "0.95" }] }] },
      { ...s.woo.orders[1]!, modified: iso("02-06"), refunds: [{ id: 2, day: iso("02-06"), amount: "23.80" }] },
    ];
    await s.run(at("02-07"));
    const [a, b] = await s.orders();
    expect(a!.income).toMatchObject({ status: "DRAFT", grossCents: 1_785 });
    expect(b!.income).toMatchObject({ status: "DISCARDED" });
  });

  it("bucht das Lager je Bestellung genau einmal ab", async () => {
    const s = await shopOf({ mode: "INCOME", deductStock: true });
    const p = await createProduct(s.orgId, { name: "Tasse", articleNumber: "T1", netPriceCents: 750, trackStock: true });
    await bookStock(s.orgId, p.id, { type: "RECEIPT", quantityMilli: 10_000, requestKey: "anfang-2" }, { actor: "tester", now: at("02-01") });
    s.woo.orders = [order(1)];
    await s.run(at("02-04"));
    // Abbruch nach dem Lagerabgang: die Bestellung ist noch offen.
    await dbInternal.shopOrder.updateMany({ where: { connectionId: s.id }, data: { state: "OPEN" } });
    await s.run(at("02-05"));
    const sum = await dbInternal.stockMovement.aggregate({ where: { orgId: s.orgId, productId: p.id }, _sum: { quantityMilli: true } });
    expect(sum._sum.quantityMilli).toBe(8_000);
    expect(await dbInternal.externalIncome.count({ where: { orgId: s.orgId } })).toBe(1);
  });
});

describe("Artikel", () => {
  it("fehlende Artikel kommen dazu, vorhandene bleiben unverändert", async () => {
    const s = await shopOf({ syncProducts: true });
    await createProduct(s.orgId, { name: "Mein Name", articleNumber: "T1", netPriceCents: 1 });
    s.woo.products = [{ id: 1, sku: "T1", name: "Tasse", price: "9.90", regular_price: "9.90" }, { id: 2, sku: "T2", name: "Teller", price: "12.00", regular_price: "14.00" }, { id: 3, sku: "", name: "Ohne Nummer", price: "1" }];
    await s.run(at("02-04"));
    const list = await dbInternal.product.findMany({ where: { orgId: s.orgId }, orderBy: { articleNumber: "asc" }, select: { name: true, articleNumber: true, netPriceCents: true, priceIncludesTax: true } });
    expect(list).toEqual([{ name: "Mein Name", articleNumber: "T1", netPriceCents: 1, priceIncludesTax: false }, { name: "Teller", articleNumber: "T2", netPriceCents: 1_400, priceIncludesTax: true }]);
  });

  it("liest nur: kein Abruf schreibt in den Shop", async () => {
    const s = await shopOf({ syncProducts: true, deductStock: true });
    s.woo.orders = [order(1)];
    await s.run(at("02-04"));
    expect(s.woo.requests.every((r) => r.method === "GET")).toBe(true);
  });
});

describe("Shopify und Shopware", () => {
  it("Shopify: Anmeldung mit Client-ID, Bestellung mit Rabatt, Gebühr und Erstattung", async () => {
    const org = await mkPostingOrg({ year: YEAR });
    const fake = new FakeShopify();
    const deps = { http: fake.http, wait };
    const input = { provider: "SHOPIFY", name: "Posterladen", address: `poster-${++n}`, clientId: "abc", clientSecret: "falsch" };
    await expect(connectShop(org.orgId, input, "tester", { now: at("02-01"), deps })).rejects.toMatchObject({ code: "LOGIN_FAILED" });
    const { id } = await connectShop(org.orgId, { ...input, clientSecret: "geheim" }, "tester", { now: at("02-01"), deps });
    await saveShopSettings(org.orgId, id, { mode: "INVOICE", invoiceAction: "FINAL", importFrom: `${YEAR}-01-01` }, { activate: true, now: at("02-01") });
    fake.orders = [{ id: 1001, day: iso("02-03"), lines: [{ unit: "20.00", quantity: 2, discount: "4.00", tax: "5.75", rate: 19 }], shipping: { amount: "4.90", tax: "0.78", rate: 19 }, total: "40.90", tax: "6.53", fee: "0.95" }];
    fake.throttled = 2;
    await runShopNow(org.orgId, id, "tester", at("02-04"), deps);
    let o = await dbInternal.shopOrder.findFirstOrThrow({ where: { connectionId: id }, include: { invoice: true, refunds: true } });
    expect(o).toMatchObject({ number: "#1001", reasonCode: null, feeCents: 95, invoice: { grossTotalCents: 4_090, status: "PAID" } });
    fake.orders[0]!.refunds = [{ id: 77, day: iso("02-05"), total: "18.00", subtotal: "18.00", tax: "2.87", rate: 19 }];
    await runShopNow(org.orgId, id, "tester", at("02-06"), deps);
    o = await dbInternal.shopOrder.findFirstOrThrow({ where: { connectionId: id }, include: { invoice: true, refunds: true } });
    expect(o.refunds).toMatchObject([{ state: "DONE", grossCents: 1_800 }]);
    expect(fake.requests.every((r) => !(r.body ?? "").includes("mutation"))).toBe(true);
  });

  it("Shopware: erneuert ein abgelaufenes Token, teilt einen Gutschein über gemischte Artikel", async () => {
    const org = await mkPostingOrg({ year: YEAR });
    const fake = new FakeShopware();
    const deps = { http: fake.http, wait };
    const { id } = await connectShop(org.orgId, { provider: "SHOPWARE", name: "Lampenladen", address: `lampen${++n}.example.com`, clientId: "SWIA", clientSecret: "geheim" }, "tester", { now: at("02-01"), deps });
    await saveShopSettings(org.orgId, id, { mode: "INVOICE", invoiceAction: "FINAL", importFrom: `${YEAR}-01-01` }, { activate: true, now: at("02-01") });
    fake.orders = [{
      id: "o1", number: "10001", day: iso("02-03"), total: 207, taxStatus: "gross", taxes: [{ tax: 17.24, taxRate: 19, price: 108 }, { tax: 6.48, taxRate: 7, price: 99 }],
      items: [
        { total: 119, taxes: [{ tax: 19, taxRate: 19, price: 119 }] }, { label: "Buch", sku: "B1", total: 107, taxes: [{ tax: 7, taxRate: 7, price: 107 }] },
        { label: "Gutschein WINTER", type: "promotion", total: -19, taxes: [{ tax: -1.76, taxRate: 19, price: -11 }, { tax: -0.52, taxRate: 7, price: -8 }] },
      ],
    }];
    fake.expireOnce = true;
    const r = await runShopNow(org.orgId, id, "tester", at("02-04"), deps);
    expect(await dbInternal.shopOrder.findMany({ where: { connectionId: id }, select: { reasonCode: true, reasonText: true } })).toEqual([{ reasonCode: null, reasonText: null }]);
    expect(r).toMatchObject({ locked: false, result: { error: null, done: 1 } });
    expect(fake.tokens).toBeGreaterThan(1);
    const o = await dbInternal.shopOrder.findFirstOrThrow({ where: { connectionId: id }, include: { invoice: true } });
    expect(o.invoice).toMatchObject({ grossTotalCents: 20_700 });
  });
});

describe("Amazon-Datei", () => {
  it("Verkauf, Erstattung und doppelte Datei; Erstattung ohne Verkauf wartet auf den älteren Bericht", async () => {
    const org = await mkPostingOrg({ year: YEAR });
    const { id } = await connectShop(org.orgId, { provider: "AMAZON", name: "Amazon" }, "tester", { now: at("02-01") });
    await expect(saveShopSettings(org.orgId, id, { mode: "INVOICE", importFrom: `${YEAR}-01-01` }, { activate: true, now: at("02-01") })).rejects.toThrow("Amazon");
    await saveShopSettings(org.orgId, id, { mode: "INCOME", autoBook: true, importFrom: `${YEAR}-01-01` }, { activate: true, now: at("02-01") });
    const sale = (order: string, day: string) => ({ TRANSACTION_EVENT_ID: order, TAX_CALCULATION_DATE: day, TOTAL_ACTIVITY_VALUE_AMT_VAT_EXCL: "10.00", TOTAL_ACTIVITY_VALUE_VAT_AMT: "1.90", TOTAL_ACTIVITY_VALUE_AMT_VAT_INCL: "11.90", PRICE_OF_ITEMS_VAT_RATE_PERCENT: "0.19" });
    const refund = (order: string, day: string) => ({ ...sale(order, day), TRANSACTION_TYPE: "REFUND", ACTIVITY_TRANSACTION_ID: "R1", TOTAL_ACTIVITY_VALUE_AMT_VAT_EXCL: "-10.00", TOTAL_ACTIVITY_VALUE_VAT_AMT: "-1.90", TOTAL_ACTIVITY_VALUE_AMT_VAT_INCL: "-11.90" });
    const feb = amazonFile([sale("302-1", "03-02-2031"), refund("302-0", "04-02-2031"), { ...sale("302-9", "04-02-2031"), TRANSACTION_TYPE: "FC_TRANSFER" }, { ...sale("302-8", "04-02-2031"), TRANSACTION_TYPE: "NEUES" }]);
    const r = await importAmazonFile(org.orgId, id, feb, "tester", at("03-01"));
    expect(r).toMatchObject({ locked: false, result: { created: 1, done: 1, unknown: 1, error: null } });
    await importAmazonFile(org.orgId, id, feb, "tester", at("03-01"));
    expect(await dbInternal.externalIncome.count({ where: { orgId: org.orgId } })).toBe(1);
    expect(await dbInternal.shopRefund.findMany({ where: { orgId: org.orgId }, select: { state: true, reasonCode: true } })).toEqual([{ state: "REVIEW", reasonCode: "REFUND_ORDER_UNKNOWN" }]);
    await importAmazonFile(org.orgId, id, amazonFile([sale("302-0", "20-01-2031")]), "tester", at("03-01"));
    expect(await dbInternal.shopRefund.findMany({ where: { orgId: org.orgId }, select: { state: true } })).toEqual([{ state: "IGNORED" }]);
    await expect(importAmazonFile(org.orgId, id, new TextEncoder().encode("a;b\n1;2"), "tester", at("03-01"))).rejects.toMatchObject({ code: "FILE_COLUMNS" });
  });

  it("Amazon als Steuerschuldner und Ware aus dem Ausland werden nicht still gebucht", async () => {
    const org = await mkPostingOrg({ year: YEAR });
    const { id } = await connectShop(org.orgId, { provider: "AMAZON", name: "Amazon" }, "tester", { now: at("02-01") });
    await saveShopSettings(org.orgId, id, { mode: "INCOME", autoBook: true, importFrom: `${YEAR}-01-01` }, { activate: true, now: at("02-01") });
    const base = { TAX_CALCULATION_DATE: "03-02-2031", TOTAL_ACTIVITY_VALUE_AMT_VAT_EXCL: "10.00", TOTAL_ACTIVITY_VALUE_VAT_AMT: "2.00", TOTAL_ACTIVITY_VALUE_AMT_VAT_INCL: "12.00" };
    await importAmazonFile(org.orgId, id, amazonFile([
      { ...base, TRANSACTION_EVENT_ID: "1", SALE_ARRIVAL_COUNTRY: "FR", TAX_COLLECTION_RESPONSIBILITY: "MARKETPLACE" },
      { ...base, TRANSACTION_EVENT_ID: "2", SALE_ARRIVAL_COUNTRY: "GB", TAX_COLLECTION_RESPONSIBILITY: "MARKETPLACE" },
      { ...base, TRANSACTION_EVENT_ID: "3", SALE_DEPART_COUNTRY: "PL" },
    ]), "tester", at("03-01"));
    const rows = await dbInternal.shopOrder.findMany({ where: { connectionId: id }, orderBy: { number: "asc" }, include: { income: true } });
    expect(rows.map((o) => [o.state, o.reasonCode])).toEqual([["REVIEW", "MARKETPLACE_TAX"], ["DONE", null], ["REVIEW", "FOREIGN_STOCK"]]);
    // Die britische Steuer zieht Amazon ein, sie ist kein Umsatz.
    expect(rows[1]!.income).toMatchObject({ taxScheme: "AUSFUHR", grossCents: 1_000, taxCents: 0 });
  });
});
