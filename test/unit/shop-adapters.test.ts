/** Übersetzer der Shop-Antworten, Beträge, Steuerfall und Netzschutz (ohne Datenbank, ohne Netz). */
import { describe, expect, it } from "vitest";
import { netForGross, rateFromAmounts, toCents, toIso } from "@/lib/shop/amounts";
import { fileCents, parseAmazonFile } from "@/lib/shop/amazon-file";
import { isDirectMethod, shopPaymentMethod } from "@/lib/shop/payment-method";
import { shopifyOrder, shopifyRefund } from "@/lib/shop/shopify";
import { shopwareOrder } from "@/lib/shop/shopware";
import { assertShopUrl, createShopTransport, parseShopAddress, parseShopifyAddress, shopJson, shopNetworkBlocked } from "@/lib/shop/transport";
import type { ShopOrderData, ShopTransport } from "@/lib/shop/types";
import { shopOrderSchema } from "@/lib/shop/types";
import { wooOrder } from "@/lib/shop/woocommerce";
import { partsOf, priceLine, settledLines, spreadDiscounts } from "@/domain/shop/build";
import { classifyShopOrder, draftScheme, isSpecialRegion, type ShopTaxContext } from "@/domain/shop/classify";
import { refundParts } from "@/domain/shop/refund-parts";
import { SHOP_ERROR_TEXT, SHOP_REASONS, SHOP_REASON_TEXT } from "@/domain/shop/texts";
import { SHOP_ERROR_CODES } from "@/lib/shop/types";
import { amazonFile, shopifyRaw, shopifyRefundRaw, shopwareRaw, wooRaw, wooRefundsRaw, type WooInput } from "../helpers/shop-fixtures";

const DAY = "2031-02-03T10:00:00.000Z";
const woo = (over: Partial<WooInput> = {}): WooInput => ({ id: 1, day: DAY, total: "23.80", tax: "3.80", items: [{ sku: "T1", quantity: 2, net: "15.00", tax: "2.85" }], shipping: { net: "5.00", tax: "0.95" }, ...over });
const read = (o: WooInput): ShopOrderData => shopOrderSchema.parse(wooOrder(wooRaw(o), wooRefundsRaw(o)));
const ctx = (over: Partial<ShopTaxContext> = {}): ShopTaxContext => ({ smallBusiness: false, oss: { since: null, defaultKind: "GOODS" }, goodsKind: "GOODS", mode: "INVOICE", ...over });
const reason = (o: ShopOrderData, c: Partial<ShopTaxContext> = {}) => {
  const v = classifyShopOrder(o, ctx(c));
  return v.ok ? v.tax.scheme : v.reason;
};

describe("Beträge", () => {
  it("rechnet Dezimalzahlen exakt in Cent und lehnt fremde Formate ab", () => {
    expect(["12.345", "12.344", "-0.005", "0.1", "", "1000"].map(toCents)).toEqual([1_235, 1_234, -1, 10, 0, 100_000]);
    expect(toCents(8.96)).toBe(896);
    expect(() => toCents("1,50")).toThrow();
    expect(["1.234,56", "1234,5", "1,234.56", "-7.00", "1000", ""].map(fileCents)).toEqual([123_456, 123_450, 123_456, -700, 100_000, 0]);
    expect(toIso("2031-02-03T10:00:00")).toBe(DAY);
  });

  it("findet den Satz und das Netto zum Brutto", () => {
    expect([rateFromAmounts(1_000, 190), rateFromAmounts(1_000, 70), rateFromAmounts(1_000, 200), rateFromAmounts(1_000, 0), rateFromAmounts(1_000, 333)]).toEqual([19, 7, 20, 0, null]);
    for (let gross = 1; gross < 400; gross++) {
      const net = netForGross(gross, 19);
      if (net !== null) expect(net + Math.round((net * 19) / 100)).toBe(gross);
    }
  });
});

describe("WooCommerce", () => {
  it("liest Zeilen, Versand, Zahlung und USt-IdNr.", () => {
    const o = read(woo({ vatId: "AT U123 45678", company: "Muster GmbH" }));
    expect(o).toMatchObject({ number: "1", phase: "READY", paidAt: DAY, netCents: 2_000, taxCents: 380, grossCents: 2_380, payment: { method: "PAYPAL", transactionId: "TX1" }, buyer: { vatId: "ATU12345678", billing: { company: "Muster GmbH", country: "DE" } } });
    expect(o.lines.map((l) => [l.kind, l.quantityMilli, l.netCents, l.taxCents, l.taxRate])).toEqual([["ITEM", 2_000, 1_500, 285, 19], ["SHIPPING", 1_000, 500, 95, 19]]);
  });
  it("leitet den Satz ab, wenn der Shop ihn nicht nennt, und meldet zwei Steuern auf einer Zeile", () => {
    expect(read(woo({ rates: {} })).lines[0]!.taxRate).toBe(19);
    const raw = wooRaw(woo());
    (raw.line_items as { taxes: unknown[] }[])[0]!.taxes.push({ id: 2, total: "1.00" });
    expect(wooOrder(raw).flags).toEqual(["TAX_UNCLEAR"]);
  });
  it("Zustände: wartend, abgebrochen, Nachnahme unbezahlt", () => {
    expect([read(woo({ status: "on-hold" })).phase, read(woo({ status: "cancelled" })).phase, read(woo({ status: "eigener-status" })).phase]).toEqual(["WAITING", "CANCELLED", "WAITING"]);
    expect(read(woo({ method: "cod", methodTitle: "Nachnahme" })).paidAt).toBeNull();
  });
  it("Erstattung ohne Positionen hat keine Aufteilung", () => {
    const o = read(woo({ refunds: [{ id: 5, day: DAY, amount: "5.00" }, { id: 6, day: DAY, amount: "8.93", items: [{ id: 7, net: "7.50", tax: "1.43" }] }] }));
    expect(o.refunds.map((r) => [r.grossCents, r.parts])).toEqual([[500, []], [893, [{ taxRate: 19, netCents: 750, taxCents: 143 }]]]);
  });
});

describe("Shopify und Shopware", () => {
  it("Shopify: Preise mit und ohne Steuer, Geschenkkarte, Testbestellung, Marktplatz", () => {
    const base = { id: 9, day: DAY, lines: [{ unit: "11.90", tax: "1.90", rate: 19 }], total: "11.90", tax: "1.90" };
    expect(shopifyOrder(shopifyRaw(base)).lines[0]).toMatchObject({ netCents: 1_000, taxCents: 190, taxRate: 19 });
    expect(shopifyOrder(shopifyRaw({ ...base, included: false, lines: [{ unit: "10.00", tax: "1.90", rate: 19 }] })).lines[0]).toMatchObject({ netCents: 1_000, taxCents: 190 });
    expect(shopifyOrder(shopifyRaw({ ...base, test: true, lines: [{ unit: "11.90", tax: "1.90", rate: 19, giftCard: true }] })).flags.sort()).toEqual(["GIFT_CARD", "TEST_ORDER"]);
    expect(shopifyOrder(shopifyRaw({ ...base, liable: true })).marketplace).toEqual({ name: "web", collectsTax: true });
    expect(shopifyRefund(shopifyRefundRaw({ id: 1, day: DAY, total: "11.90", subtotal: "11.90", tax: "1.90", rate: 19 }), true).parts).toEqual([{ taxRate: 19, netCents: 1_000, taxCents: 190 }]);
    // Erstattet wurde ein freier Betrag: keine Aufteilung behaupten.
    expect(shopifyRefund(shopifyRefundRaw({ id: 1, day: DAY, total: "5.00", subtotal: "11.90", tax: "1.90", rate: 19 }), true).parts).toEqual([]);
  });
  it("Shopware: netto, steuerfrei, teilweise bezahlt", () => {
    const base = { id: "o1", number: "1", day: DAY, total: 119, taxes: [{ tax: 19, taxRate: 19, price: 119 }], items: [{ total: 119, taxes: [{ tax: 19, taxRate: 19, price: 119 }] }] };
    expect(shopwareOrder(shopwareRaw(base)).lines[0]).toMatchObject({ netCents: 10_000, taxCents: 1_900, taxRate: 19 });
    expect(shopwareOrder(shopwareRaw({ ...base, taxStatus: "net", items: [{ total: 100, taxes: [{ tax: 19, taxRate: 19, price: 100 }] }], taxes: [{ tax: 19, taxRate: 19, price: 100 }] })).lines[0]).toMatchObject({ netCents: 10_000, taxCents: 1_900 });
    expect(shopwareOrder(shopwareRaw({ ...base, taxStatus: "tax-free", total: 100, items: [{ total: 100, taxes: [] }], taxes: [], vatIds: ["ATU12345678"] }))).toMatchObject({ taxCents: 0, buyer: { vatId: "ATU12345678" } });
    expect(shopwareOrder(shopwareRaw({ ...base, payment: "paid_partially" }))).toMatchObject({ phase: "WAITING", paidAt: null });
    expect(shopwareOrder(shopwareRaw({ ...base, payment: "refunded_partially" })).refunds).toMatchObject([{ flags: ["REFUND_UNCLEAR"] }]);
  });
  it("Antworten in fremder Form sind ein Fehler, keine leere Bestellung", () => {
    for (const f of [wooOrder, shopifyOrder, shopwareOrder]) expect(() => f({ id: 1 })).toThrow("ANSWER_INVALID");
  });
});

describe("Amazon-Datei", () => {
  it("fasst eine Sendung zusammen und zählt unbekannte Vorgänge", () => {
    const row = { TRANSACTION_EVENT_ID: "302-1", TAX_CALCULATION_DATE: "03-02-2031", TOTAL_ACTIVITY_VALUE_AMT_VAT_EXCL: "10.00", TOTAL_ACTIVITY_VALUE_VAT_AMT: "1.90", TOTAL_ACTIVITY_VALUE_AMT_VAT_INCL: "11.90" };
    const f = parseAmazonFile(new TextDecoder().decode(amazonFile([row, row, { ...row, TRANSACTION_TYPE: "RETURN" }, { ...row, TRANSACTION_TYPE: "ETWAS" }])));
    expect(f).toMatchObject({ unknown: 1, rows: 4, refunds: [], orders: [{ number: "302-1", grossCents: 2_380, marketplace: { collectsTax: false } }] });
    expect(() => parseAmazonFile("a\tb\n1\t2")).toThrow("FILE_COLUMNS");
  });
});

describe("Zahlungsart", () => {
  it("Vorkasse, Rechnung und Nachnahme kommen direkt aufs Konto", () => {
    expect(["bacs", "Vorkasse", "Kauf auf Rechnung", "cod", "ppcp-gateway", "stripe", "unbekannt"].map((m) => [shopPaymentMethod(m).method, isDirectMethod(shopPaymentMethod(m).method)])).toEqual([["TRANSFER", true], ["TRANSFER", true], ["TRANSFER", true], ["CASH", true], ["PAYPAL", false], ["CREDIT_CARD", false], ["ONLINE", false]]);
  });
});

describe("Adresse und Netzschutz", () => {
  it("nimmt Adressen wie aus dem Browser und lehnt interne Ziele ab", () => {
    expect(parseShopAddress(" https://www.Laden.example/shop/wp-admin/index.php ")).toEqual({ host: "www.laden.example", basePath: "/shop" });
    expect(parseShopifyAddress("https://admin.shopify.com/store/mein-laden/orders")).toEqual({ host: "mein-laden.myshopify.com", basePath: "" });
    for (const bad of ["127.0.0.1", "localhost", "https://[::1]/", "http://user:pw@laden.example", "laden.example:8443", "ftp://laden.example", "169.254.169.254", "laden.example/a b"]) expect(() => parseShopAddress(bad), bad).toThrow("ADDRESS_INVALID");
    expect(() => parseShopifyAddress("böse.example/x")).toThrow("ADDRESS_INVALID");
  });
  it("prüft jede aufgelöste Adresse und bleibt beim Rechnernamen der Verbindung", async () => {
    expect(() => assertShopUrl("https://anders.example/", "laden.example")).toThrow("NETWORK_BLOCKED");
    expect(() => assertShopUrl("http://laden.example/", "laden.example")).toThrow("NETWORK_BLOCKED");
    for (const list of [[{ address: "10.0.0.5", family: 4 }], [{ address: "93.184.216.34", family: 4 }, { address: "::1", family: 6 }], [{ address: "::ffff:127.0.0.1", family: 6 }]]) {
      await expect(createShopTransport("laden.example", { env: {}, lookup: async () => list })({ url: "https://laden.example/", method: "GET" })).rejects.toMatchObject({ code: "ADDRESS_INVALID" });
    }
    expect([shopNetworkBlocked({}), shopNetworkBlocked({ SHOP_NETWORK: "0" }), shopNetworkBlocked({ VITEST: "true" })]).toEqual([false, true, true]);
  });
  it("macht aus HTTP-Fehlern feste Codes ohne Inhalt der Antwort", async () => {
    const http = (status: number, body = "geheimer Text"): ShopTransport => async () => ({ status, body, headers: {} });
    for (const [status, code] of [[401, "LOGIN_FAILED"], [403, "RIGHTS_MISSING"], [404, "NOT_A_SHOP"], [429, "RATE_LIMIT"], [502, "SHOP_DOWN"], [200, "NOT_A_SHOP"]] as const) {
      const e = await shopJson(http(status), { url: "https://x.example/", method: "GET" }).catch((x: Error & { code: string }) => x);
      expect(e).toMatchObject({ code });
      expect((e as Error).message).not.toContain("geheim");
    }
  });
});

describe("Steuerfall", () => {
  const plain = { shipping: undefined };
  const free = (country: string, over: Partial<WooInput> = {}) => read(woo({ ...plain, country, total: "20.00", tax: "0.00", items: [{ net: "20.00", tax: "0" }], ...over }));
  const taxed = (country: string, rate: number, tax: string, total: string, over: Partial<WooInput> = {}) => read(woo({ ...plain, country, total, tax, items: [{ net: "20.00", tax }], rates: { 1: rate }, ...over }));

  it("Inland, Ausfuhr und EU", () => {
    expect(reason(read(woo()))).toBe("REGULAR");
    expect(reason(free("DE"))).toBe("ZERO_RATE");
    expect(reason(taxed("DE", 20, "4.00", "24.00"))).toBe("RATE_UNKNOWN");
    expect(reason(free("CH"))).toBe("AUSFUHR");
    expect(reason(free("CH"), { goodsKind: "SERVICE" })).toBe("SERVICE_ABROAD");
    expect(reason(taxed("CH", 19, "3.80", "23.80"))).toBe("EXPORT_WITH_TAX");
    expect(reason(free("AT", { vatId: "ATU12345678" }))).toBe("IG_LIEFERUNG");
    expect(reason(free("AT", { vatId: "ATU12345678" }), { goodsKind: "SERVICE" })).toBe("IG_LEISTUNG");
    expect(reason(free("AT", { vatId: "XX1" }))).toBe("VAT_ID_INVALID");
    expect(reason(taxed("AT", 20, "4.00", "24.00", { vatId: "ATU12345678" }))).toBe("VAT_ID_WITH_TAX");
    expect(reason(free("AT"))).toBe("EU_WITHOUT_TAX");
  });
  it("One-Stop-Shop folgt der Einstellung", () => {
    const oss = { since: new Date("2031-01-01T00:00:00Z"), defaultKind: "GOODS" as const };
    const v = classifyShopOrder(taxed("AT", 20, "4.00", "24.00"), ctx({ oss }));
    expect(v).toMatchObject({ ok: true, tax: { scheme: "REGULAR", oss: true, country: "AT" } });
    expect(reason(taxed("AT", 20, "4.00", "24.00"))).toBe("OSS_NOT_SET");
    expect(reason(taxed("AT", 21, "4.20", "24.20"), { oss })).toBe("OSS_RATE");
  });
  it("Kleinunternehmer, Sondergebiete, Fremdwährung, Summen", () => {
    expect(reason(free("DE"), { smallBusiness: true })).toBe("KLEINUNTERNEHMER");
    expect(reason(read(woo()), { smallBusiness: true })).toBe("KU_WITH_TAX");
    expect(reason(read(woo({ postcode: "27498" })))).toBe("SPECIAL_REGION");
    expect(isSpecialRegion({ country: "ES", postalCode: "35001" })).toBe(true);
    expect(isSpecialRegion({ country: "ES", postalCode: "28001" })).toBe(false);
    expect(reason(read(woo({ currency: "USD" })))).toBe("FOREIGN_CURRENCY");
    expect(reason(read(woo({ total: "30.00" })))).toBe("SUM_MISMATCH");
    expect(reason(read(woo({ total: "0.00", tax: "0.00", items: [{ net: "0", tax: "0" }], shipping: undefined })))).toBe("EMPTY");
  });
  it("Marktplatz als Steuerschuldner: in der EU prüfen, bei Ausfuhr ohne dessen Steuer", () => {
    const o = { ...taxed("GB", 20, "4.00", "24.00"), marketplace: { name: "Amazon", collectsTax: true } };
    const v = classifyShopOrder(o, ctx({ mode: "INCOME" }));
    expect(v).toMatchObject({ ok: true, tax: { scheme: "AUSFUHR", dropTax: true } });
    expect(partsOf(settledLines(o, { dropTax: true }).lines)).toEqual([{ taxRate: 0, netCents: 2_000, taxCents: 0 }]);
    expect(reason({ ...taxed("FR", 20, "4.00", "24.00"), marketplace: { name: "Amazon", collectsTax: true } }, { mode: "INCOME" })).toBe("MARKETPLACE_TAX");
  });
  it("Entwurf auf Wunsch bekommt den naheliegenden Steuerfall", () => {
    expect(draftScheme(free("CH"), ctx()).scheme).toBe("AUSFUHR");
    expect(draftScheme(free("AT", { vatId: "ATU12345678" }), ctx()).scheme).toBe("IG_LIEFERUNG");
  });
});

describe("Zeilen und Erstattung", () => {
  it("gleicht Rundungen je Satz aus und verteilt Rabatte auf denselben Satz", () => {
    const o = read(woo({ shipping: undefined, total: "29.97", tax: "4.77", items: [{ net: "8.40", tax: "1.59" }, { net: "8.40", tax: "1.59" }, { net: "8.40", tax: "1.59" }] }));
    const [p] = partsOf(settledLines(o).lines);
    expect(p!.netCents + p!.taxCents).toBeGreaterThanOrEqual(2_996);
    const line = (kind: "ITEM" | "DISCOUNT", taxRate: number, netCents: number, title = "x") => ({ kind, ref: null, sku: null, title, quantityMilli: 1_000, netCents, taxCents: 0, taxRate });
    const d = spreadDiscounts([line("ITEM", 19, 3_000), line("ITEM", 19, 1_000), line("ITEM", 7, 1_000), line("DISCOUNT", 19, -400, "Gutschein")]);
    expect(d.names).toEqual(["Gutschein"]);
    expect(d.lines.map((l) => l.discountCents)).toEqual([300, 100, 0]);
  });
  it("Einzelpreis nur, wenn er genau aufgeht", () => {
    expect(priceLine({ quantityMilli: 2_000, netCents: 1_500 })).toMatchObject({ unitNetPriceCents: 750, lump: false });
    const odd = priceLine({ quantityMilli: 3_000, netCents: 1_000 });
    expect(odd.lump ? odd.unitNetPriceCents : Math.round(((odd.unitNetPriceMilliCents ?? odd.unitNetPriceCents * 1000) * 3) / 1000)).toBe(1_000);
  });
  it("Erstattung: ganzer Betrag, ein Satz, unklar bei zwei Sätzen", () => {
    const tax = { scheme: "REGULAR" as const, dropTax: false };
    const refund = (grossCents: number, parts: { taxRate: number; netCents: number; taxCents: number }[] = []) => ({ externalId: "1", refundedAt: DAY, grossCents, parts, items: [], flags: [] });
    const one = read(woo());
    const two = read(woo({ shipping: undefined, total: "22.60", tax: "2.60", items: [{ net: "10.00", tax: "1.90" }, { net: "10.00", tax: "0.70", rateId: 2 }], rates: { 1: 19, 2: 7 } }));
    expect(refundParts(one, refund(1_190), tax)).toEqual([{ taxRate: 19, netCents: 1_000, taxCents: 190 }]);
    expect(refundParts(two, refund(2_260), tax)).toHaveLength(2);
    expect(() => refundParts(two, refund(500), tax)).toThrow("REFUND_UNCLEAR");
    expect(() => refundParts(one, refund(9_999), tax)).toThrow("REFUND_TOO_HIGH");
  });
});

describe("Worte", () => {
  it("jeder Grund und jeder Fehler hat einen Satz ohne Gedankenstrich", () => {
    for (const t of [...SHOP_REASONS.map((r) => SHOP_REASON_TEXT[r]), ...SHOP_ERROR_CODES.map((c) => SHOP_ERROR_TEXT[c])]) {
      expect(t.length).toBeGreaterThan(10);
      expect(t).not.toMatch(/[–—]/);
    }
  });
});
