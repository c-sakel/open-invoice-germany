/**
 * Steuerfall einer Shop-Bestellung (rein). Grundlage sind immer Satz und Steuer aus der Bestellung; hier wird nur entschieden, ob sie
 * zu Land, Kaeufer und Einstellung passen. Was nicht eindeutig ist, bekommt einen Grund und wird nie gebucht.
 *
 * - Massgeblich ist das Land der Lieferung (§ 3 Abs. 6, § 3c UStG), bei digitalen Leistungen das Land des Kaeufers (§ 3a Abs. 5 UStG).
 * - Kleinunternehmer (§ 19 UStG): nie Steuer; steht doch welche in der Bestellung, schuldet er sie (§ 14c UStG) → pruefen.
 * - EU-Privatkunden ueber dieselbe Einordnung wie Rechnungen (`domain/oss/classify.ts`).
 * - Marktplatz als Steuerschuldner (fiktiver Lieferer, § 3 Abs. 3a UStG): gilt bei Lieferungen in der EU nur fuer Verkaeufer ohne Sitz in der
 *   EU. Meldet ein Marktplatz das fuer eine EU-Lieferung, stimmt also etwas nicht → pruefen. Bei Ausfuhr zieht er nur die Steuer des
 *   Ziellands ein; hier bleibt es eine steuerfreie Ausfuhr ohne diesen Betrag.
 */
import { EU_COUNTRY_CODES, EU_VAT_PREFIXES } from "@/lib/tax";
import { taxOf } from "@/lib/tax-rate";
import { normalizeVatId, vatIdFormatProblem } from "@/lib/vat-id";
import { ossVerdict, type OssConfig, type OssKind } from "@/domain/oss/classify";
import { rateToBasisPoints, standardRateBasisPoints } from "@/domain/oss/standard-rates";
import type { ShopAddress, ShopLine, ShopOrderData } from "@/lib/shop/types";
import type { ShopReason } from "./texts";

export type ShopTaxScheme = "REGULAR" | "KLEINUNTERNEHMER" | "IG_LIEFERUNG" | "IG_LEISTUNG" | "AUSFUHR";

export interface ShopTaxContext {
  smallBusiness: boolean;
  oss: OssConfig;
  goodsKind: OssKind;
  mode: "INVOICE" | "INCOME";
}

export interface ShopTaxResult {
  scheme: ShopTaxScheme;
  country: string;
  /** Umsatz im One-Stop-Shop. */
  oss: boolean;
  vatId: string | null;
  /** Ausfuhr ueber einen Marktplatz: Die Steuer des Ziellands zieht der Marktplatz ein, sie gehoert nicht zum Umsatz. */
  dropTax: boolean;
}

export type ShopVerdict = { ok: true; tax: ShopTaxResult } | { ok: false; reason: ShopReason; ignore?: boolean };

const stop = (reason: ShopReason): ShopVerdict => ({ ok: false, reason });

/** Orte mit eigenen Regeln trotz EU-Landeskennung (§ 1 Abs. 2, 2a UStG, Art. 6 MwStSystRL) und Nordirland. */
export function isSpecialRegion(a: Pick<ShopAddress, "country" | "postalCode">): boolean {
  const zip = (a.postalCode ?? "").toUpperCase().replace(/\s+/g, "");
  switch (a.country) {
    case "DE":
      return zip === "27498" || zip === "78266";
    case "GB":
      return zip.startsWith("BT");
    case "XI":
      return true;
    case "ES":
      return /^(35|38|51|52)\d{3}$/.test(zip);
    case "IT":
      return ["23041", "23030", "22060", "22061"].includes(zip);
    case "FR":
      return /^9[78]\d{3}$/.test(zip);
    case "FI":
      return /^22\d{3}$/.test(zip);
    case "GR":
      return zip.startsWith("63086") || zip.startsWith("63087");
    case "AT":
      return ["6691", "6991", "6992", "6993"].includes(zip);
    default:
      return false;
  }
}

export function deliveryAddress(o: Pick<ShopOrderData, "buyer">, kind: OssKind): ShopAddress {
  return kind === "GOODS" && o.buyer.shipping !== null ? o.buyer.shipping : o.buyer.billing;
}

/** Stimmen Summen und Steuer in sich? Rundungen je Zeile sind erlaubt. */
export function amountProblem(o: Pick<ShopOrderData, "lines" | "grossCents">): ShopReason | null {
  const sum = o.lines.reduce((s, l) => s + l.netCents + l.taxCents, 0);
  if (Math.abs(sum - o.grossCents) > Math.max(2, o.lines.length)) return "SUM_MISMATCH";
  const byRate = new Map<number, { net: number; tax: number; n: number }>();
  for (const l of o.lines) {
    if (l.taxRate === null) return "TAX_UNCLEAR";
    const g = byRate.get(l.taxRate) ?? { net: 0, tax: 0, n: 0 };
    byRate.set(l.taxRate, { net: g.net + l.netCents, tax: g.tax + l.taxCents, n: g.n + 1 });
  }
  // Ein Rabatt groesser als die Verkaeufe desselben Satzes gaebe negative Steuer.
  for (const g of byRate.values()) if (g.net < 0) return "TAX_UNCLEAR";
  for (const [rate, g] of byRate) if (Math.abs(taxOf(g.net, rate) - g.tax) > Math.max(2, g.n)) return "TAX_MISMATCH";
  return null;
}

const ratesOf = (lines: readonly ShopLine[]): number[] => [...new Set(lines.map((l) => l.taxRate ?? 0))];

export function addressProblem(a: ShopAddress): boolean {
  return (a.company ?? a.name) === null || a.line1 === null || a.postalCode === null || a.city === null || a.country === null;
}

export function classifyShopOrder(o: ShopOrderData, ctx: ShopTaxContext): ShopVerdict {
  for (const f of ["TEST_ORDER", "GIFT_CARD", "BUYER_HIDDEN", "FOREIGN_STOCK", "ROW_UNKNOWN", "TAX_UNCLEAR"] as const) if (o.flags.includes(f)) return { ok: false, reason: f, ignore: f === "TEST_ORDER" };
  if (o.grossCents <= 0) return { ok: false, reason: "EMPTY", ignore: true };
  const amounts = amountProblem(o);
  if (amounts !== null) return stop(amounts);
  if (o.currency !== "EUR") return stop("FOREIGN_CURRENCY");
  const to = deliveryAddress(o, ctx.goodsKind);
  const country = to.country;
  if (country === null) return stop("COUNTRY_MISSING");
  if (ctx.mode === "INVOICE" && addressProblem(o.buyer.billing)) return stop("ADDRESS_MISSING");
  const rates = ratesOf(o.lines);
  const taxed = o.lines.some((l) => l.taxCents !== 0);
  const vatId = o.buyer.vatId === null || o.buyer.vatId.trim() === "" ? null : normalizeVatId(o.buyer.vatId);
  const done = (scheme: ShopTaxScheme, extra: Partial<ShopTaxResult> = {}): ShopVerdict => ({ ok: true, tax: { scheme, country, oss: false, vatId, dropTax: false, ...extra } });

  if (ctx.smallBusiness) return taxed ? stop("KU_WITH_TAX") : done("KLEINUNTERNEHMER");
  if (isSpecialRegion(to)) return stop("SPECIAL_REGION");
  const eu = EU_COUNTRY_CODES.has(country);
  if (o.marketplace?.collectsTax) {
    if (eu || ctx.mode === "INVOICE" || ctx.goodsKind !== "GOODS") return stop("MARKETPLACE_TAX");
    return done("AUSFUHR", { dropTax: true });
  }
  // Die Rechnung richtet sich nach der Rechnungsadresse; weicht das Land der Lieferung ab, passt der Steuerfall nicht dazu.
  if (ctx.mode === "INVOICE" && o.buyer.billing.country !== country) return stop("COUNTRY_DIFFERS");

  if (country === "DE") {
    if (rates.includes(0)) return stop("ZERO_RATE");
    return rates.every((r) => r === 19 || r === 7) ? done("REGULAR") : stop("RATE_UNKNOWN");
  }
  if (!eu) {
    if (taxed) return stop("EXPORT_WITH_TAX");
    return ctx.goodsKind === "GOODS" ? done("AUSFUHR") : stop("SERVICE_ABROAD");
  }
  if (vatId !== null) {
    if (vatIdFormatProblem(vatId) !== null || vatId.startsWith("DE") || !EU_VAT_PREFIXES.has(vatId.slice(0, 2))) return stop("VAT_ID_INVALID");
    if (taxed) return stop("VAT_ID_WITH_TAX");
    return done(ctx.goodsKind === "GOODS" ? "IG_LIEFERUNG" : "IG_LEISTUNG");
  }
  if (rates.includes(0)) return stop("EU_WITHOUT_TAX");
  const day = new Date(o.paidAt ?? o.orderedAt);
  const source = { taxScheme: "REGULAR", buyer: { countryCode: country, vatId: null }, issueDate: day, deliveryDate: null, deliveryEnd: null, lines: [], decision: null };
  const verdicts = new Set(rates.map((r) => ossVerdict(source, "S", r, ctx.oss)));
  if (verdicts.has("NOT_SET")) return stop("OSS_NOT_SET");
  if (verdicts.has("CHECK_RATE") || verdicts.size > 1) return stop("OSS_CHECK");
  const standard = standardRateBasisPoints(country, day);
  if (verdicts.has("OSS")) return standard !== null && rates.some((r) => rateToBasisPoints(r) > standard) ? stop("OSS_RATE") : done("REGULAR", { oss: true });
  return done("REGULAR");
}

/** „Als Entwurf anlegen, ich prüfe selbst“: naheliegender Steuerfall ohne Pruefung, nur fuer einen Entwurf. */
export function draftScheme(o: ShopOrderData, ctx: ShopTaxContext): ShopTaxResult {
  const country = o.buyer.billing.country ?? deliveryAddress(o, ctx.goodsKind).country ?? "DE";
  const vatId = o.buyer.vatId === null ? null : normalizeVatId(o.buyer.vatId);
  const taxed = o.lines.some((l) => l.taxCents !== 0);
  const scheme: ShopTaxScheme = taxed || country === "DE" ? "REGULAR" : ctx.smallBusiness ? "KLEINUNTERNEHMER" : !EU_COUNTRY_CODES.has(country) ? "AUSFUHR" : vatId !== null ? (ctx.goodsKind === "GOODS" ? "IG_LIEFERUNG" : "IG_LEISTUNG") : "REGULAR";
  return { scheme: ctx.smallBusiness && !taxed ? "KLEINUNTERNEHMER" : scheme, country, oss: false, vatId, dropTax: false };
}
