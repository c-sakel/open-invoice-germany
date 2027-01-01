/**
 * Amazon: Umsatzsteuer-Transaktionsbericht als Datei (Tabulator, ersatzweise Semikolon oder Komma). Rein, ohne Datenbank und Netz.
 * Spalten: https://developer-docs.amazon/sp-api/docs/report-type-values-tax
 *
 * Eine Sendung (Bestellung plus Versandkennung) wird eine Bestellung in gemeinsamer Form, weil Amazon je Sendung abrechnet und eine
 * Bestellung sich ueber zwei Monatsdateien verteilen kann. Warenbewegungen (Retoure, Umlagerung) sind kein Umsatz. Amazon
 * dokumentiert die moeglichen Werte nicht vollstaendig: Unbekannte Vorgaenge werden gezaehlt, nie gebucht.
 */
import { countryOf, cut, rateFromAmounts, toCents } from "./amounts";
import { ShopError, type ShopFlag, type ShopLine, type ShopOrderData, type ShopRefundData } from "./types";

export const MAX_AMAZON_BYTES = 20 * 1024 * 1024;
const MAX_ROWS = 100_000;

const REQUIRED = ["transaction_type", "transaction_event_id", "total_activity_value_amt_vat_excl", "total_activity_value_vat_amt", "total_activity_value_amt_vat_incl", "transaction_currency_code"] as const;
/** Bewegungen ohne Umsatz. */
const MOVES = new Set(["RETURN", "FC_TRANSFER", "INBOUND", "CONSIGNMENT_RECEIPT", "DISPOSAL"]);

export interface AmazonRefund {
  orderNumber: string;
  refund: ShopRefundData;
}
export interface AmazonFile {
  orders: ShopOrderData[];
  refunds: AmazonRefund[];
  /** Zeilen mit unbekanntem Vorgang. */
  unknown: number;
  rows: number;
}

function cells(line: string, delimiter: string): string[] {
  if (!line.includes('"')) return line.split(delimiter);
  const out: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === '"') {
      if (quoted && line[i + 1] === '"') {
        field += '"';
        i++;
      } else quoted = !quoted;
    } else if (c === delimiter && !quoted) {
      out.push(field);
      field = "";
    } else field += c;
  }
  out.push(field);
  return out;
}

/** „1.234,56“, „1234,56“, „1,234.56“ und „1234.56“. Das letzte Trennzeichen mit bis zu zwei Stellen trennt die Cent. */
export function fileCents(v: string): number {
  const t = v.trim().replace(/\s/g, "");
  if (t === "") return 0;
  const m = /^(-?)([\d.,]*?)(?:[.,](\d{1,2}))?$/.exec(t);
  if (!m || !/\d/.test(t)) throw new ShopError("FILE_INVALID");
  const whole = (m[2] ?? "").replace(/[.,]/g, "");
  return toCents(`${m[1]}${whole === "" ? "0" : whole}.${m[3] ?? "00"}`);
}

/** Tag als 12 Uhr UTC (gleicher Kalendertag in Berlin): TT-MM-JJJJ oder JJJJ-MM-TT. */
function fileDay(v: string): string | null {
  const t = v.trim();
  const de = /^(\d{2})[-./](\d{2})[-./](\d{4})/.exec(t);
  const isoDay = /^(\d{4})-(\d{2})-(\d{2})/.exec(t);
  const [y, m, d] = de ? [de[3], de[2], de[1]] : isoDay ? [isoDay[1], isoDay[2], isoDay[3]] : [];
  if (!y || !m || !d) return null;
  const date = new Date(`${y}-${m}-${d}T12:00:00.000Z`);
  return Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== `${y}-${m}-${d}` ? null : date.toISOString();
}

export function parseAmazonFile(text: string): AmazonFile {
  const lines = text.replace(/^\uFEFF/, "").split(/\r\n|\n|\r/).filter((l) => l.trim() !== "");
  const head = lines[0];
  if (head === undefined || lines.length > MAX_ROWS) throw new ShopError("FILE_INVALID");
  const delimiter = head.includes("\t") ? "\t" : head.includes(";") ? ";" : ",";
  const columns = cells(head, delimiter).map((c) => c.trim().toLowerCase().replace(/[\s-]+/g, "_"));
  if (REQUIRED.some((c) => !columns.includes(c))) throw new ShopError("FILE_COLUMNS");

  type Row = (name: string) => string;
  const groups = new Map<string, { type: "SALE" | "REFUND"; rows: Row[] }>();
  let unknown = 0;
  for (const l of lines.slice(1)) {
    const values = cells(l, delimiter);
    const row: Row = (name) => (values[columns.indexOf(name)] ?? "").trim();
    const type = row("transaction_type").toUpperCase();
    if (MOVES.has(type)) continue;
    if ((type !== "SALE" && type !== "REFUND") || row("transaction_event_id") === "") {
      unknown += 1;
      continue;
    }
    const key = [type, row("transaction_event_id"), row("activity_transaction_id")].join("|");
    const g = groups.get(key) ?? { type, rows: [] };
    g.rows.push(row);
    groups.set(key, g);
  }

  const out: AmazonFile = { orders: [], refunds: [], unknown, rows: lines.length - 1 };
  for (const { type, rows } of groups.values()) {
    const first = rows[0]!;
    const orderNumber = cut(first("transaction_event_id"), 80)!;
    const activity = cut(first("activity_transaction_id"), 80) ?? "1";
    const day = fileDay(first("tax_calculation_date")) ?? fileDay(first("transaction_complete_date")) ?? fileDay(first("transaction_depart_date"));
    const currency = first("transaction_currency_code").toUpperCase();
    if (day === null || !/^[A-Z]{3}$/.test(currency)) throw new ShopError("FILE_INVALID");
    const flags = new Set<ShopFlag>();
    const items: ShopLine[] = rows.map((r) => {
      const netCents = Math.abs(fileCents(r("total_activity_value_amt_vat_excl")));
      const taxCents = Math.abs(fileCents(r("total_activity_value_vat_amt")));
      const stated = r("price_of_items_vat_rate_percent").replace(",", ".").replace("%", "");
      // Der Bericht nennt den Satz als Anteil (0.19) oder in Prozent (19).
      const n = stated === "" ? null : Number(stated);
      const percent = n === null || !Number.isFinite(n) ? null : n > 0 && n < 1 ? Math.round(n * 10_000) / 100 : n;
      const taxRate = taxCents === 0 ? 0 : rateFromAmounts(netCents, taxCents, percent === null ? [] : [percent]);
      if (taxRate === null) flags.add("TAX_UNCLEAR");
      const qty = Math.max(1, Math.abs(Math.round(Number(r("qty") || "1"))) || 1);
      return { kind: "ITEM", ref: cut(r("seller_sku"), 100), sku: cut(r("seller_sku"), 100), title: cut(r("item_description"), 500) ?? "Artikel", quantityMilli: qty * 1000, netCents, taxCents, taxRate };
    });
    const netCents = items.reduce((s, l) => s + l.netCents, 0);
    const taxCents = items.reduce((s, l) => s + l.taxCents, 0);
    if (type === "REFUND") {
      const parts = new Map<number, { taxRate: number; netCents: number; taxCents: number }>();
      for (const l of items) {
        if (l.taxRate === null) continue;
        const p = parts.get(l.taxRate) ?? { taxRate: l.taxRate, netCents: 0, taxCents: 0 };
        parts.set(l.taxRate, { taxRate: l.taxRate, netCents: p.netCents + l.netCents, taxCents: p.taxCents + l.taxCents });
      }
      out.refunds.push({
        orderNumber,
        refund: { externalId: `${orderNumber}:${activity}`.slice(0, 100), refundedAt: day, grossCents: netCents + taxCents, parts: flags.has("TAX_UNCLEAR") ? [] : [...parts.values()], items: items.flatMap((l) => (l.ref ? [{ ref: l.ref, quantityMilli: l.quantityMilli }] : [])), flags: [] },
      });
      continue;
    }
    const from = countryOf(first("sale_depart_country") || first("departure_country"));
    const to = countryOf(first("sale_arrival_country") || first("arrival_country"));
    if (from !== null && from !== "DE") flags.add("FOREIGN_STOCK");
    const liable = first("tax_collection_responsibility").toUpperCase() === "MARKETPLACE";
    const vatId = cut(first("buyer_vat_number"), 30)?.replace(/\s+/g, "") ?? null;
    out.orders.push({
      externalId: `${orderNumber}:${activity}`.slice(0, 100), number: orderNumber, orderedAt: day, updatedAt: null, paidAt: day, phase: "READY", status: "SALE", currency,
      buyer: { email: null, vatId, billing: { company: vatId === null ? null : cut(first("buyer_name"), 200), name: cut(first("buyer_name"), 200), line1: null, line2: null, postalCode: cut(first("arrival_post_code"), 30), city: cut(first("arrival_city"), 120), country: to }, shipping: null },
      lines: items, netCents, taxCents, grossCents: netCents + taxCents,
      payment: { label: "Amazon", method: "ONLINE", transactionId: orderNumber, feeCents: null }, marketplace: { name: "Amazon", collectsTax: liable }, refunds: [], flags: [...flags],
    });
  }
  return out;
}

export function decodeAmazonBytes(bytes: Uint8Array): string {
  if (bytes.length > MAX_AMAZON_BYTES) throw new ShopError("TOO_LARGE");
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder("utf-16le").decode(bytes);
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder("windows-1252").decode(bytes);
  }
}
