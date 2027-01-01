"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { dbInternal } from "@/lib/db";
import { requireActionOrg, requireEditScope, requireSessionActor } from "@/lib/auth/require-session";
import { ensureOrgMasterdata } from "@/domain/masterdata/ensure";
import { organizationSchema, customerSchema, productSchema, type CustomerInput } from "@/schemas";
import { toMilli } from "@/lib/editor/parse";
import { parseEuroToCents } from "@/lib/money";
import { parseTaxRateInput } from "@/lib/tax-rate";
import { syncSmallBusiness } from "@/lib/small-business";
import { archiveCustomer as archiveCustomerDomain } from "@/domain/customer/archive";
import { createCustomer, CustomerValidationError } from "@/domain/customer/save";
import { updateCustomerWithDatev } from "@/domain/customer/update-with-datev";
import { DatevError } from "@/domain/export/datev/errors";
import { archiveProduct as archiveProductDomain } from "@/domain/product/archive";
import { categoryForRate, createProduct, updateProduct } from "@/domain/product/save";
import { productStockPath } from "@/domain/stock/scan";
import { TaxRateNotAllowedError } from "@/domain/settings/tax-rates";
import type { ActionResult } from "./result";
import { actionError } from "./action-error";
import { logBankChange } from "@/domain/masterdata/bank-change";
import { firstError } from "@/lib/forms/issue-text";

function str(fd: FormData, key: string): string | undefined {
  // Argumente einer Aktion kommen vom Client, der Typ gilt erst nach dieser Pruefung.
  if (!(fd instanceof FormData)) throw new TypeError("Formular erwartet.");
  const v = fd.get(key);
  const s = typeof v === "string" ? v.trim() : "";
  return s === "" ? undefined : s;
}

// ── Organisation ─────────────────────────────────────────────────────────
export async function saveOrganization(_prev: ActionResult, fd: FormData): Promise<ActionResult> {
  const actor = await requireSessionActor();
  // Hier steht die Bankverbindung: der Bereich wird auch in der Aktion selbst geprueft.
  await requireEditScope("EINSTELLUNGEN");
  const parsed = organizationSchema.safeParse({
    legalName: str(fd, "legalName"),
    ownerName: str(fd, "ownerName"),
    addressLine1: str(fd, "addressLine1"),
    addressLine2: str(fd, "addressLine2"),
    postalCode: str(fd, "postalCode"),
    city: str(fd, "city"),
    country: str(fd, "country") ?? "DE",
    email: str(fd, "email") ?? "",
    phone: str(fd, "phone"),
    website: str(fd, "website"),
    taxNumber: str(fd, "taxNumber"),
    vatId: str(fd, "vatId"),
    kuIdNr: str(fd, "kuIdNr"),
    smallBusiness: fd.get("smallBusiness") === "on",
    defaultTaxScheme: str(fd, "defaultTaxScheme") ?? "REGULAR",
    iban: str(fd, "iban"),
    bic: str(fd, "bic"),
    bankName: str(fd, "bankName"),
    accountHolder: str(fd, "accountHolder"),
    sepaCreditorId: str(fd, "sepaCreditorId"),
    electronicAddress: str(fd, "electronicAddress"),
    // Schema ohne Adresse (Formular sendet immer einen Select-Wert) wird verworfen.
    electronicAddressScheme: str(fd, "electronicAddress") ? str(fd, "electronicAddressScheme") : undefined,
  });
  if (!parsed.success) {
    // Gläubiger-ID: Meldung ohne Feldpraefix (Formularfeld traegt die Beschriftung selbst).
    const first = parsed.error.issues[0];
    if (first && first.path[0] === "sepaCreditorId") return { ok: false, error: first.message };
    return { ok: false, error: firstError(parsed.error.issues) };
  }
  const v = syncSmallBusiness(parsed.data);
  const data = {
    legalName: v.legalName,
    ownerName: v.ownerName ?? null,
    addressLine1: v.addressLine1,
    addressLine2: v.addressLine2 ?? null,
    postalCode: v.postalCode,
    city: v.city,
    country: v.country,
    email: v.email || null,
    phone: v.phone ?? null,
    website: v.website ?? null,
    taxNumber: v.taxNumber ?? null,
    vatId: v.vatId ?? null,
    kuIdNr: v.kuIdNr ?? null,
    smallBusiness: v.smallBusiness,
    defaultTaxScheme: v.defaultTaxScheme,
    iban: v.iban ?? null,
    bic: v.bic ?? null,
    bankName: v.bankName ?? null,
    accountHolder: v.accountHolder ?? null,
    sepaCreditorId: v.sepaCreditorId || null,
    electronicAddress: v.electronicAddress ?? null,
    electronicAddressScheme: v.electronicAddress ? (v.electronicAddressScheme ?? "EM") : null,
  };

  try {
    // Erste Einrichtung (noch keine Organisation) legt an; sonst wird die aktive Organisation geaendert.
    // Nur "noch keine Organisation" gilt als Ersteinrichtung; DB-Fehler werden geworfen (sonst entstuende eine zweite Organisation).
    const existing = await dbInternal.organization.findFirst({ orderBy: { createdAt: "asc" }, select: { id: true, iban: true, bic: true, bankName: true, accountHolder: true } });
    const org = existing
      ? await dbInternal.$transaction(async (tx) => {
          const updated = await tx.organization.update({ where: { id: existing.id }, data });
          const bank = (o: { iban: string | null; bic: string | null; bankName: string | null; accountHolder: string | null }) => ({ iban: o.iban, bic: o.bic, bankName: o.bankName, accountHolder: o.accountHolder });
          await logBankChange(tx, { orgId: updated.id, entityId: updated.id, target: "ORGANIZATION", actor, before: bank(existing), after: bank(updated) });
          return updated;
        })
      : await dbInternal.organization.create({ data });
    // idempotent: Bestandsorganisationen ohne Systemdaten bekommen sie beim naechsten Speichern
    await ensureOrgMasterdata(dbInternal, org.id);
  } catch (e) {
    return actionError(e, "saveOrganization", "Speichern fehlgeschlagen.");
  }
  revalidatePath("/einstellungen");
  revalidatePath("/");
  redirect("/einstellungen?saved=1");
}

// ── Kunde ────────────────────────────────────────────────────────────────
export async function saveCustomer(_prev: ActionResult, fd: FormData): Promise<ActionResult> {
  const id = str(fd, "id");
  const parsed = customerSchema.safeParse({
    type: str(fd, "type") ?? "BUSINESS",
    name: str(fd, "name"),
    contactName: str(fd, "contactName"),
    addressLine1: str(fd, "addressLine1"),
    addressLine2: str(fd, "addressLine2"),
    postalCode: str(fd, "postalCode"),
    city: str(fd, "city"),
    countryCode: str(fd, "countryCode") ?? "DE",
    email: str(fd, "email") ?? "",
    phone: str(fd, "phone"),
    vatId: str(fd, "vatId"),
    leitwegId: str(fd, "leitwegId"),
    peppolId: str(fd, "peppolId"),
    peppolScheme: str(fd, "peppolScheme"),
    legalRegistrationId: str(fd, "legalRegistrationId"),
    // S1 (Fix-Welle Phase 7): leeres Feld = kein Kunden-Override (null), NICHT der
    // bisherige Zwangs-Default 14 — sonst wuerde ein zufaellig auf 14 gesetzter Wert weiter
    // die Zahlungsmethode/DocumentSettings.invoiceDueDays-Kaskade unterbrechen.
    defaultPaymentTermsDays: str(fd, "defaultPaymentTermsDays") ? Number(str(fd, "defaultPaymentTermsDays")) : null,
    defaultPaymentMethodId: str(fd, "defaultPaymentMethodId"),
    customerNumber: str(fd, "customerNumber"),
    notes: str(fd, "notes"),
    deliveryChannel: str(fd, "deliveryChannel"),
    onlinePaymentProvider: str(fd, "onlinePaymentProvider"),
    sepaMandateReference: str(fd, "sepaMandateReference"),
    sepaMandateSignedAt: str(fd, "sepaMandateSignedAt"),
    sepaDebitIban: str(fd, "sepaDebitIban"),
    sepaDebitAccountName: str(fd, "sepaDebitAccountName"),
  });
  if (!parsed.success) return { ok: false, error: firstError(parsed.error.issues) };
  const v = parsed.data;
  // Debitorennummer: nur wenn das Feld im Formular steht (gesperrte Felder werden nicht gesendet).
  let datevAccount: number | null | undefined;
  if (fd.has("datevAccount")) {
    const raw = str(fd, "datevAccount");
    if (raw === undefined) datevAccount = null;
    else if (/^\d{1,9}$/.test(raw)) datevAccount = Number(raw);
    else return { ok: false, error: "DATEV-Debitorennummer: bitte nur Ziffern eingeben." };
  }

  try {
    const org = await requireActionOrg();
    // Fix-Runde 1 (Koordinator-Ruling a, 2026-09-04): Anlage-/Aenderungslogik
    // (Nummernkreis, defaultPaymentMethodId-Mandantenpruefung) lebt jetzt ausschliesslich
    // in src/domain/customer/save.ts — dieselbe Funktion nutzen MCP-Tools und die v1-API.
    if (id) {
      const res = await dbInternal.customer.findFirst({ where: { id, orgId: org.id }, select: { id: true } });
      if (!res) return { ok: false, error: "Kunde nicht gefunden." };
      // Alle Formularfelder sind Schluessel des Formulars; leere Felder loeschen den Wert (PATCH-Semantik der Domain).
      await updateCustomerWithDatev(org.id, id, datevAccount === undefined ? v : { ...v, datevAccount }, await requireSessionActor());
    } else {
      await createCustomer(org.id, v);
    }
  } catch (e) {
    if (e instanceof CustomerValidationError || e instanceof DatevError) return { ok: false, error: e.message };
    return actionError(e, "saveCustomer", "Speichern fehlgeschlagen.");
  }
  revalidatePath("/kunden");
  redirect("/kunden");
}

export interface CreateCustomerInlineInput {
  name: string;
  type?: CustomerInput["type"];
  addressLine1: string;
  postalCode: string;
  city: string;
  /** ISO-2; ohne Angabe das Land der Firma aus den Einstellungen. */
  countryCode?: string;
  email?: string;
  vatId?: string;
}
export type CreateCustomerInlineResult =
  | {
      ok: true;
      customer: { id: string; name: string; customerNumber: string | null; email: string | null; countryCode: string; defaultPaymentMethodId?: string | null };
    }
  | { ok: false; error: string };

/**
 * Inline-Anlage eines Kunden aus dem Beleg-Editor (Phase 11c, CustomerPicker „+ Neuen
 * Kunden anlegen"). Nutzt dieselbe Domain/Zod wie saveCustomer (createCustomer) — anders
 * als saveCustomer jedoch KEIN redirect, sondern Rueckgabe des angelegten Kunden, damit
 * der Aufrufer ihn sofort in den gerade bearbeiteten Beleg uebernehmen kann.
 */
export async function createCustomerInline(input: CreateCustomerInlineInput): Promise<CreateCustomerInlineResult> {
  const orgForDefaults = input.countryCode ? null : await requireActionOrg().catch(() => null);
  const parsed = customerSchema.safeParse({
    countryCode: input.countryCode ?? orgForDefaults?.country ?? undefined,
    type: input.type ?? "BUSINESS",
    name: input.name,
    addressLine1: input.addressLine1,
    postalCode: input.postalCode,
    city: input.city,
    email: input.email ?? "",
    vatId: input.vatId,
  });
  if (!parsed.success) return { ok: false, error: firstError(parsed.error.issues) };
  const v = parsed.data;

  try {
    const org = await requireActionOrg();
    const customer = await createCustomer(org.id, v);
    revalidatePath("/kunden");
    return {
      ok: true,
      customer: {
        id: customer.id,
        name: customer.name,
        customerNumber: customer.customerNumber,
        email: customer.email,
        countryCode: customer.countryCode,
        defaultPaymentMethodId: customer.defaultPaymentMethodId,
      },
    };
  } catch (e) {
    if (e instanceof CustomerValidationError) return { ok: false, error: e.message };
    return actionError(e, "createCustomerInline", "Speichern fehlgeschlagen.");
  }
}

export async function archiveCustomer(fd: FormData): Promise<void> {
  const id = str(fd, "id");
  if (!id) return;
  const org = await requireActionOrg();
  try {
    await archiveCustomerDomain(org.id, id, await requireSessionActor());
  } catch {
    // Unbekannte/fremde ID: wie zuvor stillschweigend ignorieren (Server Action ohne Rueckgabewert).
  }
  revalidatePath("/kunden");
}

// ── Produkt ──────────────────────────────────────────────────────────────
export async function saveProduct(_prev: ActionResult, fd: FormData): Promise<ActionResult> {
  const id = str(fd, "id");
  const priceRaw = str(fd, "netPrice") ?? "0";
  let netPriceCents: number;
  try {
    netPriceCents = parseEuroToCents(priceRaw);
  } catch {
    return { ok: false, error: "Ungültiger Preis (z. B. 1.234,56 oder 1234.56)." };
  }
  const taxRate = parseTaxRateInput(str(fd, "taxRate") ?? "19");
  if (taxRate === null) return { ok: false, error: "Ungültiger Steuersatz (0 bis 100, höchstens 2 Nachkommastellen, z. B. 25,5)." };
  const minStock = str(fd, "minStock");
  const minStockMilli = minStock === undefined ? null : toMilli(minStock);
  if (minStock !== undefined && (minStockMilli === null || minStockMilli < 0)) return { ok: false, error: "Mindestbestand: bitte eine Zahl eingeben, zum Beispiel 10." };
  const trackStock = fd.get("trackStock") === "on";
  const parsed = productSchema.omit({ taxCategory: true }).safeParse({
    name: str(fd, "name"),
    description: str(fd, "description"),
    articleNumber: str(fd, "articleNumber"),
    unit: str(fd, "unit") ?? "C62",
    netPriceCents,
    // "gross" = Endpreis (Kleinunternehmer), "net" = netto; ohne Feld entscheidet createProduct.
    priceIncludesTax: str(fd, "priceMode") === undefined ? undefined : str(fd, "priceMode") === "gross",
    taxRate,
    differential: fd.get("differential") === "on",
    ossCategory: str(fd, "ossCategory"),
    ...(fd.get("stockFields") === "1" ? { gtin: str(fd, "gtin") ?? null, trackStock } : {}),
    // Ausgeschaltet zeigt das Formular Mindestbestand und Ort nicht: gespeicherte Werte bleiben fuer spaeter stehen.
    ...(trackStock ? { minStockMilli, ...(fd.has("defaultLocationId") ? { defaultLocationId: str(fd, "defaultLocationId") ?? null } : {}) } : {}),
  });
  if (!parsed.success) return { ok: false, error: firstError(parsed.error.issues) };
  const v = parsed.data;
  // Frisch eingeschaltet: gleich auf die Lagerseite, dort fehlt nur noch die gezaehlte Menge.
  let countNext: string | null = null;

  try {
    const org = await requireActionOrg();
    // Fix-Runde 1 (Koordinator-Ruling a, 2026-09-04): Anlage-/Aenderungslogik lebt jetzt
    // ausschliesslich in src/domain/product/save.ts — dieselbe Funktion nutzen MCP-Tools
    // und die v1-API.
    if (id) {
      const res = await dbInternal.product.findFirst({ where: { id, orgId: org.id }, select: { taxCategory: true, trackStock: true } });
      if (!res) return { ok: false, error: "Produkt nicht gefunden." };
      if (v.trackStock && !res.trackStock) countNext = id;
      // Das Formular kennt keine Kategorie: eine gespeicherte 0-%-Kategorie bleibt erhalten.
      await updateProduct(org.id, id, { ...v, taxCategory: categoryForRate(v.taxRate, res.taxCategory) });
    } else {
      const created = await createProduct(org.id, { ...v, taxCategory: categoryForRate(v.taxRate) });
      if (v.trackStock) countNext = created.id;
    }
  } catch (e) {
    // Fix-Welle 12c (I2): TaxRateNotAllowedError trug eine praezise, fuer den Nutzer
    // verwertbare Meldung ("Steuersatz X % ist ... nicht freigegeben") — die ging vorher
    // im generischen "Speichern fehlgeschlagen." unter.
    if (e instanceof TaxRateNotAllowedError) return { ok: false, error: e.message };
    return actionError(e, "saveProduct", "Speichern fehlgeschlagen.");
  }
  revalidatePath("/", "layout");
  redirect(countNext ? productStockPath(countNext) : "/produkte");
}

export interface CreateProductInlineInput {
  name: string;
  description?: string;
  articleNumber?: string;
  unit: string;
  netPrice: string; // Euro, Komma oder Punkt (wie ProductForm)
  priceIncludesTax?: boolean; // true: Endpreis (Kleinunternehmer)
  taxRate: number;
  differential: boolean;
}
export type CreateProductInlineResult =
  | {
      ok: true;
      product: { id: string; name: string; description: string | null; articleNumber: string | null; unit: string; netPriceCents: number; priceIncludesTax: boolean; taxRate: number; taxCategory: string };
    }
  | { ok: false; error: string };

/**
 * Inline-Anlage eines Produkts aus dem Positions-Editor (Phase 4b, Produkt-Picker
 * „Neues Produkt"). Nutzt dieselbe Domain/Zod wie saveProduct — anders als saveProduct
 * jedoch KEIN redirect, sondern Rueckgabe des angelegten Produkts, damit der Aufrufer
 * es sofort in die gerade bearbeitete Position uebernehmen kann.
 */
export async function createProductInline(input: CreateProductInlineInput): Promise<CreateProductInlineResult> {
  let netPriceCents: number;
  try {
    netPriceCents = parseEuroToCents(input.netPrice);
  } catch {
    return { ok: false, error: "Ungültiger Preis (z. B. 1.234,56 oder 1234.56)." };
  }
  const parsed = productSchema.safeParse({
    name: input.name,
    description: input.description,
    articleNumber: input.articleNumber,
    unit: input.unit || "C62",
    netPriceCents,
    priceIncludesTax: input.priceIncludesTax,
    taxRate: input.taxRate,
    taxCategory: input.taxRate === 0 ? "Z" : "S",
    differential: input.differential,
  });
  if (!parsed.success) return { ok: false, error: firstError(parsed.error.issues) };
  const v = parsed.data;

  try {
    const org = await requireActionOrg();
    const product = await createProduct(org.id, v);
    revalidatePath("/produkte");
    return { ok: true, product: {
        id: product.id,
        name: product.name,
        description: product.description,
        // Auch die automatisch vergebene Nummer: sonst fehlte sie auf der Position.
        articleNumber: product.articleNumber,
        unit: product.unit,
        netPriceCents: product.netPriceCents,
        priceIncludesTax: product.priceIncludesTax,
        taxRate: product.taxRate,
        taxCategory: product.taxCategory,
      },
    };
  } catch (e) {
    if (e instanceof TaxRateNotAllowedError) return { ok: false, error: e.message };
    return actionError(e, "createProductInline", "Speichern fehlgeschlagen.");
  }
}

export async function archiveProduct(fd: FormData): Promise<void> {
  const id = str(fd, "id");
  if (!id) return;
  const org = await requireActionOrg();
  try {
    await archiveProductDomain(org.id, id);
  } catch {
    // Unbekannte/fremde ID: wie zuvor stillschweigend ignorieren (Server Action ohne Rueckgabewert).
  }
  revalidatePath("/produkte");
}
