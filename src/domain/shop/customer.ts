/** Kaeufer einer Bestellung als Kunde: vorhandenen Kunden finden, sonst anlegen. Nie einen vorhandenen Kunden aendern. */
import { normalizeVatId } from "@/lib/vat-id";
import { createCustomerWithinTx } from "@/domain/customer/save";
import { customerSchema } from "@/schemas";
import type { ShopAddress, ShopOrderData } from "@/lib/shop/types";
import { ShopStop, type Tx } from "./context";
import { addressProblem } from "./classify";
import { recordCreated } from "@/domain/audit/record";

const norm = (v: string | null | undefined): string => (v ?? "").trim().toLowerCase().replace(/\s+/g, " ");
const sameAddress = (a: { addressLine1: string; postalCode: string; city: string; countryCode: string }, b: ShopAddress): boolean =>
  norm(a.addressLine1) === norm(b.line1) && norm(a.postalCode) === norm(b.postalCode) && norm(a.city) === norm(b.city) && a.countryCode === b.country;

export interface ShopBuyer {
  customerId: string;
  billingAddressId: string | null;
  shippingAddressId: string | null;
  /** E-Mail am Kunden gespeichert: nur dann geht Versand. */
  hasEmail: boolean;
  language: string | null;
}

async function addressId(tx: Tx, orgId: string, customerId: string, type: "BILLING" | "SHIPPING", a: ShopAddress, actor: string): Promise<string> {
  const rows = await tx.customerAddress.findMany({ where: { orgId, customerId, type }, select: { id: true, addressLine1: true, postalCode: true, city: true, countryCode: true } });
  const hit = rows.find((r) => sameAddress(r, a));
  if (hit) return hit.id;
  const label = type === "SHIPPING" ? [a.company, a.name].filter(Boolean).join(", ").slice(0, 100) : null;
  const row = await tx.customerAddress.create({ data: { orgId, customerId, type, label: label || null, addressLine1: a.line1 ?? "", addressLine2: a.line2, postalCode: a.postalCode ?? "", city: a.city ?? "", countryCode: a.country ?? "DE" }, select: { id: true } });
  await recordCreated(tx, { orgId, actor }, "CUSTOMER_ADDRESS", row.id);
  return row.id;
}

/**
 * Reihenfolge: gleiche USt-IdNr., dann gleiche E-Mail und gleicher Name, dann gleicher Name und gleiche Anschrift. Weicht die USt-IdNr.
 * ab, ist es ein anderer Kunde: Sie entscheidet im EU-Ausland ueber die Steuer.
 */
export async function shopBuyer(tx: Tx, orgId: string, o: ShopOrderData, actor: string): Promise<ShopBuyer> {
  const b = o.buyer.billing;
  if (addressProblem(b)) throw new ShopStop("ADDRESS_MISSING");
  const name = b.company ?? b.name ?? "";
  const vatId = o.buyer.vatId === null ? null : normalizeVatId(o.buyer.vatId);
  const email = o.buyer.email?.trim().toLowerCase() ?? null;
  const select = { id: true, name: true, email: true, vatId: true, addressLine1: true, postalCode: true, city: true, countryCode: true, language: true } as const;
  const candidates = await tx.customer.findMany({
    where: { orgId, isArchived: false, OR: [...(vatId ? [{ vatId }] : []), ...(email ? [{ email: { in: [email, o.buyer.email ?? email] } }] : []), { name, postalCode: b.postalCode ?? "" }] },
    select, orderBy: { createdAt: "asc" }, take: 50,
  });
  const vatOf = (c: { vatId: string | null }): string | null => (c.vatId ? normalizeVatId(c.vatId) : null);
  const fits = candidates.filter((c) => vatOf(c) === vatId || (b.country === "DE" && c.countryCode === "DE" && vatId === null));
  const hit = (vatId ? fits.find((c) => vatOf(c) === vatId) : undefined) ?? fits.find((c) => email !== null && norm(c.email) === email && norm(c.name) === norm(name)) ?? fits.find((c) => norm(c.name) === norm(name) && sameAddress(c, b));
  const customer =
    hit ??
    (await createCustomerWithinTx(
      tx,
      orgId,
      customerSchema.parse({
        type: b.company !== null || vatId !== null ? "BUSINESS" : "CONSUMER", name, ...(b.company !== null && b.name !== null ? { contactName: b.name } : {}), addressLine1: b.line1, ...(b.line2 ? { addressLine2: b.line2 } : {}),
        postalCode: b.postalCode, city: b.city, countryCode: b.country, ...(email ? { email: o.buyer.email } : {}), ...(vatId ? { vatId } : {}),
      }),
      actor,
    ));
  const s = o.buyer.shipping;
  const ships = s !== null && !addressProblem(s) && !(norm(s.line1) === norm(b.line1) && norm(s.postalCode) === norm(b.postalCode) && norm(s.city) === norm(b.city) && s.country === b.country);
  return {
    customerId: customer.id,
    billingAddressId: sameAddress(customer, b) ? null : await addressId(tx, orgId, customer.id, "BILLING", b, actor),
    shippingAddressId: ships ? await addressId(tx, orgId, customer.id, "SHIPPING", s, actor) : null,
    hasEmail: (customer.email ?? "") !== "", language: customer.language ?? null,
  };
}
