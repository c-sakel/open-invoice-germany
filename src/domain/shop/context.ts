/** Gemeinsames fuer die Verarbeitung: Steuerangaben der Firma, gespeicherte Bestellung lesen, Ergebnis und Fehler festhalten. */
import { ZodError } from "zod";
import type { Prisma, ShopOrder, ShopRefund } from "@/generated/prisma/client";
import { dbInternal } from "@/lib/db";
import { effectiveTaxScheme } from "@/lib/small-business";
import { shopOrderSchema, shopRefundSchema, type ShopOrderData, type ShopRefundData } from "@/lib/shop/types";
import { loadOssConfig } from "@/domain/oss/config";
import type { MailProvider } from "@/lib/mail/provider";
import type { ShopTaxContext } from "./classify";
import type { ShopReason } from "./texts";
import type { ShopRow } from "./store";

export type Tx = Prisma.TransactionClient;
export const SHOP_ACTOR = "onlineshop";
/** Kennung der Zahlungen an Rechnungen: das Geld liegt beim Zahlungsdienst des Shops. */
export const SHOP_PAYMENT_PROVIDER = "SHOP";
export const MAX_ATTEMPTS = 5;

export interface ShopWork {
  shop: ShopRow;
  tax: ShopTaxContext;
  now: Date;
  actor: string;
  mail?: MailProvider;
}

export async function loadWork(shop: ShopRow, now: Date, actor: string = SHOP_ACTOR, mail?: MailProvider): Promise<ShopWork> {
  const [org, oss] = await Promise.all([dbInternal.organization.findUniqueOrThrow({ where: { id: shop.orgId }, select: { smallBusiness: true, defaultTaxScheme: true } }), loadOssConfig(shop.orgId)]);
  return { shop, now, actor, tax: { smallBusiness: effectiveTaxScheme(org) === "KLEINUNTERNEHMER", oss, goodsKind: shop.goodsKind === "SERVICE" ? "SERVICE" : "GOODS", mode: shop.mode === "INCOME" ? "INCOME" : "INVOICE" }, ...(mail ? { mail } : {}) };
}

export const orderData = (o: Pick<ShopOrder, "dataJson">): ShopOrderData => shopOrderSchema.parse(JSON.parse(o.dataJson));
export const refundData = (r: Pick<ShopRefund, "dataJson">): ShopRefundData => shopRefundSchema.parse(JSON.parse(r.dataJson));

/** Halt an einer Bestellung oder Erstattung mit Grund; `ignore` = nichts zu tun. */
export class ShopStop extends Error {
  constructor(
    readonly reason: ShopReason,
    readonly ignore: boolean = false,
  ) {
    super(reason);
    this.name = "ShopStop";
  }
}

/** Nur diese Fehler tragen eigene, verstaendliche Meldungen ohne Eingabeinhalt. */
const OWN_ERRORS: ReadonlySet<string> = new Set(["ValidationError", "InvalidOperationError", "EInvoiceInvalidError", "CreditError", "PaymentError", "IncomeError", "FinalizeError", "TaxRateNotAllowedError", "CustomerValidationError", "FxRateError", "GrossDeviationError", "NotFoundError"]);

export interface ShopFailure {
  state: "REVIEW" | "FAILED" | "IGNORED";
  reasonCode: ShopReason;
  reasonText: string | null;
}

/** Was nach einem Fehler gilt: fachlicher Grund → pruefen, alles andere → spaeter noch einmal. */
export function failureOf(e: unknown): ShopFailure {
  if (e instanceof ShopStop) return { state: e.ignore ? "IGNORED" : "REVIEW", reasonCode: e.reason, reasonText: null };
  if (e instanceof ZodError) return { state: "REVIEW", reasonCode: "NOT_ACCEPTED", reasonText: null };
  const name = e instanceof Error ? e.name : "";
  if (e instanceof Error && OWN_ERRORS.has(name)) return { state: "REVIEW", reasonCode: "NOT_ACCEPTED", reasonText: e.message.slice(0, 300) };
  console.error("Onlineshop: Verarbeitung fehlgeschlagen", name || "unbekannt");
  return { state: "FAILED", reasonCode: "INTERNAL", reasonText: null };
}

/** Bestellung in der laufenden Transaktion an ihren Beleg binden. Genau ein Beleg je Bestellung: sonst bricht alles ab. */
export async function claimOrder(tx: Tx, orderId: string, data: { invoiceId: string; paymentAt: Date | null; processedAt: Date } | { incomeId: string }): Promise<void> {
  const r = await tx.shopOrder.updateMany({
    where: { id: orderId, invoiceId: null, incomeId: null, state: { in: ["OPEN", "REVIEW", "FAILED"] } },
    data: "invoiceId" in data ? { ...data, state: "DONE", reasonCode: null, reasonText: null } : { ...data, state: "OPEN", reasonCode: null, reasonText: null },
  });
  if (r.count !== 1) throw new Error("Shop-Bestellung ist schon vergeben");
}
