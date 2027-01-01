/** Eingaben der Onlineshops: Verbinden und „Was soll aus einer Bestellung werden?“. */
import { z } from "zod";
import { SHOP_PROVIDERS } from "@/lib/shop/types";
import { isValidIsoDay } from "@/schemas/incoming";

const key = (label: string) => z.string(`${label} fehlt.`).trim().min(1, `${label} fehlt.`).max(300, `${label} ist zu lang.`).regex(/^[\x21-\x7e]+$/, `${label}: Bitte ohne Leerzeichen kopieren.`);
const name = z.string("Name fehlt.").trim().min(1, "Gib dem Shop einen Namen.").max(80, "Name: höchstens 80 Zeichen.");
const address = z.string("Adresse fehlt.").trim().min(3, "Trage die Adresse deines Shops ein.").max(300, "Diese Adresse ist zu lang.");

/** Leere Schluessel beim Aendern: gespeicherte bleiben. */
export const shopConnectSchema = z.discriminatedUnion("provider", [
  z.object({ provider: z.literal("WOOCOMMERCE"), name, address, key: key("Der Kundenschlüssel (Consumer key)"), secret: key("Der geheime Schlüssel (Consumer secret)") }).strict(),
  z.object({ provider: z.literal("SHOPIFY"), name, address, clientId: key("Die Client-ID"), clientSecret: key("Das Client-Secret") }).strict(),
  z.object({ provider: z.literal("SHOPWARE"), name, address, clientId: key("Die Zugangs-ID"), clientSecret: key("Der Sicherheitsschlüssel") }).strict(),
  z.object({ provider: z.literal("AMAZON"), name }).strict(),
]);
export type ShopConnectInput = z.infer<typeof shopConnectSchema>;

export const shopSettingsSchema = z
  .object({
    name,
    mode: z.enum(["INVOICE", "INCOME"], "Wähle, wer die Rechnung schreibt."),
    invoiceAction: z.enum(["DRAFT", "FINAL"]).default("DRAFT"),
    sendMail: z.boolean().default(false),
    incomeGrouping: z.enum(["SINGLE", "DAILY"]).default("SINGLE"),
    autoBook: z.boolean().default(false),
    recordPayments: z.boolean().default(true),
    goodsKind: z.enum(["GOODS", "SERVICE"]).default("GOODS"),
    syncProducts: z.boolean().default(false),
    deductStock: z.boolean().default(false),
    importFrom: z.string("Wähle, ab wann Bestellungen übernommen werden.").refine(isValidIsoDay, "Wähle, ab wann Bestellungen übernommen werden."),
  })
  .strict()
  // Verschickt wird nur, was fertig ist: ein Haekchen aus einer frueheren Auswahl gilt nicht weiter.
  .transform((v) => ({ ...v, sendMail: v.sendMail && v.mode === "INVOICE" && v.invoiceAction === "FINAL", autoBook: v.autoBook && v.mode === "INCOME" }));
export type ShopSettingsInput = z.input<typeof shopSettingsSchema>;
export type ShopSettings = z.output<typeof shopSettingsSchema>;

export const shopProviderSchema = z.enum(SHOP_PROVIDERS, "Diesen Shop gibt es hier nicht.");
export const SHOP_ORDER_FILTERS = ["all", "review", "open", "done", "ignored"] as const;
export type ShopOrderFilter = (typeof SHOP_ORDER_FILTERS)[number];
export const SHOP_ORDER_PAGE_SIZE = 25;
