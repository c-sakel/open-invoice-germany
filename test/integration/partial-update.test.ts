/**
 * Teil-Updates: PATCH und MCP-Aenderungen fassen nur an, was der Aufruf nennt.
 *  1. Schema-Pruefung ueber ALLE PATCH-Routen und update_-/upsert_-Tools: kein Feld bringt einen
 *     Default mit (sonst wird Weggelassenes still zurueckgesetzt).
 *  2. Je Ressource: Datensatz mit lauter nicht voreingestellten Werten, jedes Feld einzeln aendern bzw.
 *     leeren — alle uebrigen Spalten bleiben gleich.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { z } from "zod";

const orgStore: { id: string | null } = vi.hoisted(() => ({ id: null }));
vi.mock("@/lib/org", () => ({
  getActiveOrg: async () => {
    if (!orgStore.id) throw new Error("Test-Org noch nicht gesetzt.");
    return { id: orgStore.id };
  },
}));

// Server-Actions ohne Next-Laufzeit: Sitzung und Weiterleitung ersetzt.
vi.mock("@/lib/auth/require-session", () => ({ requireActionOrg: async () => ({ id: orgStore.id }), requireSessionActor: async () => "test", requireEditScope: async () => undefined }));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw new Error(`REDIRECT ${url}`);
  },
}));

import { dbInternal } from "@/lib/db";
import { saveProduct } from "@/app/actions/masterdata";
import { savePaymentMethodAction } from "@/app/actions/payment-methods";
import { setCustomerCustomFields, parseCustomerCustomFields } from "@/domain/customer/custom-fields";
import { ensureOrgMasterdata } from "@/domain/masterdata/ensure";
import { createApiKey } from "@/domain/api-key/create";
import { resetRateLimits } from "@/lib/rate-limit";
import { server } from "@/mcp/server";
import { discoverRouteSpecs } from "@/api/openapi";
import { PATCH as ContactPatch } from "@/app/api/v1/Contact/[id]/route";
import { PATCH as AddressPatch } from "@/app/api/v1/ContactAddress/[id]/route";
import { PATCH as PersonPatch } from "@/app/api/v1/ContactPerson/[id]/route";
import { PATCH as ProductPatch } from "@/app/api/v1/Product/[id]/route";
import { PATCH as PaymentMethodPatch } from "@/app/api/v1/PaymentMethod/[id]/route";
import { PATCH as TextTemplatePatch } from "@/app/api/v1/TextTemplate/[id]/route";
import { PATCH as EmailTemplatePatch } from "@/app/api/v1/EmailTemplate/[id]/route";
import { PATCH as TagPatch } from "@/app/api/v1/Tag/[id]/route";
import { PATCH as CustomFieldPatch } from "@/app/api/custom-fields/[id]/route";
import { PATCH as DunningStagePatch } from "@/app/api/dunning-stages/[id]/route";

type Row = Record<string, unknown>;
interface Tool {
  inputSchema?: z.ZodObject;
  handler: (args: Row) => Promise<{ content: { text: string }[]; isError?: boolean }>;
}
const tools = (server as unknown as { _registeredTools: Record<string, Tool> })._registeredTools;

/** Wie der SDK-Dispatch: erst das inputSchema (hier wirkten die Defaults), dann der Handler. */
async function callTool(name: string, args: Row) {
  const res = await tools[name].handler(tools[name].inputSchema!.parse(args) as Row);
  expect(res.isError, res.content[0]?.text).toBeFalsy();
}

let orgId: string;
let customerId: string;
let token: string;

beforeAll(async () => {
  const org = await dbInternal.organization.create({
    data: { legalName: "Teil-Update GmbH", addressLine1: "Testweg 1", postalCode: "10115", city: "Berlin", vatId: "DE123456789" },
  });
  orgId = orgStore.id = org.id;
  await ensureOrgMasterdata(dbInternal, orgId);
  customerId = (await dbInternal.customer.create({ data: { orgId, name: "Halter AG", addressLine1: "A 1", postalCode: "1", city: "B" } })).id;
  token = (await createApiKey(orgId, { name: "Teil-Update", scopes: ["read", "write", "admin"] })).token;
});
beforeEach(() => resetRateLimits());

/** Felder, die ohne Angabe trotzdem einen Wert liefern. */
function defaultedFields(schema: unknown): string[] {
  const shape = (schema as { shape?: Record<string, z.ZodType> }).shape ?? {};
  return Object.entries(shape).flatMap(([key, field]) => {
    const parsed = field.safeParse(undefined);
    return parsed.success && parsed.data !== undefined ? [key] : [];
  });
}

describe("kein Teil-Update bringt Defaults mit", () => {
  it("alle PATCH-Routen", async () => {
    const bad: string[] = [];
    let checked = 0;
    for (const { spec } of await discoverRouteSpecs()) {
      for (const s of Object.values(spec)) {
        if (s.method !== "PATCH" || !s.request?.body) continue;
        checked++;
        const fields = defaultedFields(s.request.body);
        if (fields.length) bad.push(`${s.path}: ${fields.join(", ")}`);
        for (const [key, inner] of Object.entries((s.request.body as unknown as { shape?: Record<string, unknown> }).shape ?? {})) {
          let field = inner as { unwrap?: () => unknown };
          while (field?.unwrap && !("element" in field)) field = field.unwrap() as typeof field;
          // Bloecke mit eigenen Pflichtfeldern (z. B. manual) werden als Ganzes ersetzt.
          const nested = (field as unknown as z.ZodType).safeParse?.({}).success ? defaultedFields(field) : [];
          if (nested.length) bad.push(`${s.path} ${key}: ${nested.join(", ")}`);
        }
      }
    }
    expect(checked).toBeGreaterThan(15);
    expect(bad).toEqual([]);
  });

  it("alle update_- und upsert_-Tools", () => {
    const names = Object.keys(tools).filter((n) => /^(update|upsert)_/.test(n) || n === "setup_company");
    expect(names.length).toBeGreaterThan(20);
    const bad = names
      // Dokumentierter Vollersatz (docs/MCP.md): weggelassene Vorgaben werden zurueckgesetzt.
      .filter((n) => n !== "update_customer_defaults")
      .flatMap((n) => defaultedFields(tools[n].inputSchema).map((f) => `${n}.${f}`));
    expect(bad).toEqual([]);
  });
});

type PatchHandler = (req: Request, ctx: { params: Promise<{ id: string }> }) => Promise<Response>;
const viaRoute = (handler: unknown) => async (id: string, body: Row) => {
  const res = await (handler as PatchHandler)(
    new Request("http://test/api", { method: "PATCH", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify(body) }),
    { params: Promise.resolve({ id }) },
  );
  expect(res.status, JSON.stringify(await res.clone().json())).toBe(200);
};

interface Case {
  name: string;
  table: "customer" | "customerAddress" | "contactPerson" | "product" | "paymentMethod" | "textTemplate" | "emailTemplate" | "tag" | "customFieldDefinition" | "dunningStage";
  /** Ausgangszeile: kein Feld auf seinem Default. */
  row: () => Row;
  /** Je Feld die Eingabe und die Spalten, die sie veraendern darf (ohne Angabe: Feld = Spalte, gleicher Wert). */
  fields: [input: Row, changes?: Row][];
  patch: (id: string, body: Row) => Promise<void>;
}

const address = { type: "SHIPPING", label: "Lager", addressLine1: "Hafen 1", addressLine2: "Tor 2", postalCode: "4020", city: "Linz", countryCode: "AT", isDefault: true };
const addressFields: Case["fields"] = [
  [{ type: "OTHER" }], [{ label: "Neu" }], [{ label: null }], [{ addressLine1: "Neu 1" }], [{ addressLine2: null }], [{ postalCode: "4021" }], [{ city: "Wels" }], [{ countryCode: "CH" }], [{ isDefault: false }],
];
const person = { firstName: "Ada", lastName: "Muster", role: "Einkauf", phone: "1", mobile: "2", email: "ada@example.com", isDefault: true };
const personFields: Case["fields"] = [
  [{ firstName: "Eva" }], [{ lastName: "Beispiel" }], [{ role: null }], [{ phone: null }], [{ phone: "9" }], [{ mobile: null }], [{ email: null }], [{ email: "" }, { email: null }], [{ isDefault: false }],
];
const customer = {
  type: "CONSUMER", name: "Teil Kunde", contactName: "C", addressLine1: "Weg 1", addressLine2: "Hof", postalCode: "1010", city: "Wien", countryCode: "AT", email: "k@example.com", phone: "3", vatId: "ATU12345675",
  customerNumber: "K-1", notes: "N", defaultPaymentTermsDays: 30, deliveryChannel: "POST",
};
const customerFields: Case["fields"] = [
  [{ type: "BUSINESS" }], [{ contactName: "" }, { contactName: null }], [{ addressLine1: "Weg 2" }], [{ postalCode: "1020" }], [{ city: "Graz" }], [{ countryCode: "CH" }], [{ email: "" }, { email: null }], [{ phone: "4" }], [{ notes: "M" }], [{ defaultPaymentTermsDays: null }],
];
const product = { name: "Teil Artikel", description: "D", articleNumber: "A-1", unit: "HUR", netPriceCents: 1234, priceIncludesTax: true, taxRate: 7, taxCategory: "S", differential: true, ossCategory: "GOODS_DISTANCE", gtin: "4006381333931", trackStock: true, minStockMilli: 5000 };

const cases: Case[] = [
  { name: "REST Contact", table: "customer", row: () => customer, fields: customerFields, patch: viaRoute(ContactPatch) },
  { name: "MCP update_customer", table: "customer", row: () => customer, fields: customerFields, patch: (id, body) => callTool("update_customer", { customer: id, ...body }) },
  {
    name: "MCP upsert_customer",
    table: "customer",
    row: () => ({ ...customer, name: "Upsert Kunde" }),
    fields: [[{ phone: "5" }], [{ type: "BUSINESS" }], [{ email: "" }, { email: null }]],
    patch: (_id, body) => callTool("upsert_customer", { name: "Upsert Kunde", addressLine1: "Weg 1", postalCode: "1010", city: "Wien", ...body }),
  },
  { name: "REST ContactAddress", table: "customerAddress", row: () => ({ ...address, customerId }), fields: addressFields, patch: viaRoute(AddressPatch) },
  { name: "MCP upsert_customer_address", table: "customerAddress", row: () => ({ ...address, customerId }), fields: addressFields, patch: (id, body) => callTool("upsert_customer_address", { customer: customerId, id, ...body }) },
  { name: "REST ContactPerson", table: "contactPerson", row: () => ({ ...person, customerId }), fields: personFields, patch: viaRoute(PersonPatch) },
  {
    name: "MCP upsert_contact_person",
    table: "contactPerson",
    row: () => ({ ...person, customerId }),
    fields: personFields.filter(([input]) => input.email !== ""),
    patch: (id, body) => callTool("upsert_contact_person", { customer: customerId, id, ...body }),
  },
  {
    name: "REST Product",
    table: "product",
    row: () => product,
    fields: [[{ gtin: null }], [{ gtin: "96385074" }], [{ trackStock: false }], [{ minStockMilli: null }], [{ name: "Neu" }], [{ description: "" }], [{ unit: "DAY" }], [{ netPriceCents: 5 }], [{ taxRate: 19 }], [{ differential: false }], [{ priceIncludesTax: false }], [{ ossCategory: "NONE" }]],
    patch: viaRoute(ProductPatch),
  },
  {
    name: "MCP update_product",
    table: "product",
    row: () => product,
    fields: [[{ trackStock: false }], [{ minStockMilli: 1000 }], [{ name: "Neu" }], [{ unit: "DAY" }], [{ netPriceEuro: 5 }, { netPriceCents: 500 }], [{ taxRatePercent: 19 }, { taxRate: 19 }], [{ differential: false }], [{ priceIncludesTax: false }]],
    patch: (id, body) => callTool("update_product", { product: id, ...body }),
  },
  {
    name: "MCP update_product mit 0-%-Kategorie",
    table: "product",
    row: () => ({ ...product, taxRate: 0, taxCategory: "AE" }),
    fields: [[{ taxRatePercent: 0 }, {}], [{ taxRatePercent: 19 }, { taxRate: 19, taxCategory: "S" }]],
    patch: (id, body) => callTool("update_product", { product: id, ...body }),
  },
  {
    name: "MCP upsert_product",
    table: "product",
    row: () => ({ ...product, name: "Upsert Artikel" }),
    fields: [[{ netPriceEuro: 5 }, { netPriceCents: 500 }], [{ netPriceEuro: 12.34, unit: "DAY" }, { unit: "DAY" }]],
    patch: (_id, body) => callTool("upsert_product", { name: "Upsert Artikel", ...body }),
  },
  {
    name: "REST PaymentMethod",
    table: "paymentMethod",
    row: () => ({ code: "TEIL", name: "Teil", description: "D", paymentTermsDays: 21, invoiceText: "T", bankAccountRef: "R", bankIban: "DE89370400440532013000", bankBic: "COBADEFFXXX", bankName: "Bank", untdidCode: "58", isActive: false, sortOrder: 7, onlineProvider: "NONE" }),
    fields: [[{ name: "Neu" }], [{ description: null }], [{ paymentTermsDays: null }], [{ invoiceText: null }], [{ bankIban: null }], [{ bankBic: null }], [{ bankName: "" }, { bankName: null }], [{ untdidCode: "30" }], [{ isActive: true }], [{ sortOrder: 8 }], [{ onlineProvider: null }]],
    patch: viaRoute(PaymentMethodPatch),
  },
  {
    name: "REST TextTemplate",
    table: "textTemplate",
    row: () => ({ name: "Teil", docType: "INVOICE", position: "HEAD", language: "en", body: "B", isDefault: true }),
    fields: [[{ name: "Neu" }], [{ body: "C" }], [{ isDefault: false }]],
    patch: viaRoute(TextTemplatePatch),
  },
  {
    name: "REST EmailTemplate",
    table: "emailTemplate",
    row: () => ({ name: "Teil", docType: "INVOICE", language: "en", subject: "S", body: "B", signature: "G", isDefault: true }),
    fields: [[{ name: "Neu" }], [{ subject: "T" }], [{ body: "C" }], [{ signature: null }], [{ isDefault: false }]],
    patch: viaRoute(EmailTemplatePatch),
  },
  { name: "REST Tag", table: "tag", row: () => ({ name: "Teil", color: "rose" }), fields: [[{ name: "Neu" }], [{ color: "sky" }]], patch: viaRoute(TagPatch) },
  ...[
    ["PATCH custom-fields", viaRoute(CustomFieldPatch)] as const,
    ["MCP upsert_custom_field", (id: string, body: Row) => callTool("upsert_custom_field", { id, ...body })] as const,
  ].map(
    ([name, patch]): Case => ({
      name,
      table: "customFieldDefinition",
      row: () => ({ key: "teilfeld", label: "Teil", type: "SELECT", optionsJson: '["a","b"]', required: true, sortOrder: 4, isActive: false }),
      fields: [[{ label: "Neu" }], [{ options: ["c"] }, { optionsJson: '["c"]' }], [{ type: "TEXT" }, { type: "TEXT", optionsJson: null }], [{ required: false }], [{ sortOrder: 5 }], [{ isActive: true }]],
      patch,
    }),
  ),
  ...[
    ["PATCH dunning-stages", viaRoute(DunningStagePatch)] as const,
    ["MCP update_dunning_stage", (id: string, body: Row) => callTool("update_dunning_stage", { id, ...body })] as const,
  ].map(
    ([name, patch]): Case => ({
      name,
      table: "dunningStage",
      row: () => ({ order: 9, name: "Teil", daysAfterDue: 40, newDueDays: 9, feeCents: 500, calculateInterest: true, includeB2BFlatFee: true, autoSend: true, enabled: false, channel: "POST", postFallback: false }),
      fields: [[{ name: "Neu" }], [{ daysAfterDue: 41 }], [{ feeCents: 0 }], [{ autoSend: false }], [{ enabled: true }], [{ channel: "EMAIL" }], [{ postFallback: true }]],
      patch,
    }),
  ),
];

describe.each(cases)("$name", ({ table, row, fields, patch }) => {
  const model = dbInternal[table] as unknown as {
    create(a: { data: Row }): Promise<Row & { id: string }>;
    findUniqueOrThrow(a: { where: { id: string } }): Promise<Row>;
    delete(a: { where: { id: string } }): Promise<unknown>;
  };
  it.each(fields.map(([input, changes]) => [JSON.stringify(input), input, changes ?? input] as const))("%s aendert nur das", async (_label, input, changes) => {
    const before = await model.create({ data: { orgId, ...row() } });
    try {
      await patch(before.id, input);
      const after = await model.findUniqueOrThrow({ where: { id: before.id } });
      expect({ ...after, updatedAt: null }).toEqual({ ...before, ...changes, updatedAt: null });
    } finally {
      await model.delete({ where: { id: before.id } });
    }
  });
});

describe("Pflichtfelder und Anlage", () => {
  it("null auf Pflichtfeld oder Feld mit Default wird abgelehnt, nichts geschrieben", async () => {
    const a = await dbInternal.customerAddress.create({ data: { orgId, customerId, ...address } });
    for (const body of [{ city: null }, { city: "" }, { countryCode: null }, { isDefault: null }]) {
      const res = await (AddressPatch as unknown as PatchHandler)(
        new Request("http://test/api", { method: "PATCH", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify(body) }),
        { params: Promise.resolve({ id: a.id }) },
      );
      expect(res.status).toBe(400);
    }
    expect(await dbInternal.customerAddress.findUniqueOrThrow({ where: { id: a.id } })).toEqual(a);
  });

  it("Anlage ueber MCP verlangt weiterhin die Pflichtfelder und setzt die Voreinstellungen", async () => {
    const res = await tools.upsert_customer_address.handler({ customer: customerId, city: "Berlin" });
    expect(res.isError).toBe(true);
    await callTool("upsert_customer", { name: "Neu ueber MCP", addressLine1: "Weg 1", postalCode: "10115", city: "Berlin" });
    expect(await dbInternal.customer.findFirstOrThrow({ where: { orgId, name: "Neu ueber MCP" } })).toMatchObject({ type: "BUSINESS", countryCode: "DE", email: null });
    await callTool("upsert_product", { name: "Artikel ueber MCP", netPriceEuro: 5 });
    expect(await dbInternal.product.findFirstOrThrow({ where: { orgId, name: "Artikel ueber MCP" } })).toMatchObject({ taxRate: 19, taxCategory: "S", unit: "C62", differential: false, priceIncludesTax: false });
  });

  it("Ansprechpartner mit leerer E-Mail (so sendet es das Formular) laesst sich anlegen", async () => {
    const { createContact } = await import("@/domain/customer/contacts");
    expect(await createContact(orgId, customerId, { firstName: "O", lastName: "M", role: "", phone: "", mobile: "", email: "", isDefault: false })).toMatchObject({ email: null, role: null });
    await expect(createContact(orgId, customerId, { firstName: "O", lastName: "M", email: "keine-adresse" })).rejects.toThrow();
  });
});

describe("Endpreis-Schalter bei Kleinunternehmern", () => {
  it("bleibt beim Aktualisieren, wie er gespeichert ist", async () => {
    await dbInternal.organization.update({ where: { id: orgId }, data: { smallBusiness: true, defaultTaxScheme: "KLEINUNTERNEHMER" } });
    const p = await dbInternal.product.create({ data: { orgId, ...product, name: "Netto beim KU", priceIncludesTax: false } });
    await callTool("upsert_product", { name: "Netto beim KU", netPriceEuro: 9 });
    await callTool("update_product", { product: p.id, netPriceEuro: 10 });
    expect(await dbInternal.product.findUniqueOrThrow({ where: { id: p.id } })).toMatchObject({ priceIncludesTax: false, netPriceCents: 1000, taxRate: 7 });
    await callTool("upsert_product", { name: "Neu beim KU", netPriceEuro: 9 });
    expect(await dbInternal.product.findFirstOrThrow({ where: { orgId, name: "Neu beim KU" } })).toMatchObject({ priceIncludesTax: true });
  });
});

describe("setup_company", () => {
  const full = {
    legalName: "Firma X", addressLine1: "Weg 1", postalCode: "10115", city: "Berlin", country: "AT", email: "x@example.com", phone: "1", taxNumber: "12/345/67890", vatId: "DE123456789",
    iban: "DE89370400440532013000", bic: "COBADEFFXXX", bankName: "Bank", accountHolder: "Inhaber X", smallBusiness: true, defaultTaxScheme: "KLEINUNTERNEHMER", electronicAddress: "x@example.com", electronicAddressScheme: "EM", sepaCreditorId: "DE98ZZZ09999999999",
  };
  const load = () => dbInternal.organization.findUniqueOrThrow({ where: { id: orgId } });
  beforeEach(() => dbInternal.organization.update({ where: { id: orgId }, data: full }));

  it.each([
    [{ phone: "2" }, { phone: "2" }],
    [{ email: "" }, { email: null }],
    [{ bankName: "" }, { bankName: null }],
    [{ city: "Hamburg" }, { city: "Hamburg" }],
    [{ smallBusiness: false }, { smallBusiness: false, defaultTaxScheme: "REGULAR" }],
    [{ defaultTaxScheme: "REGULAR" }, { smallBusiness: false, defaultTaxScheme: "REGULAR" }],
    [{ defaultTaxScheme: "REVERSE_CHARGE" }, { defaultTaxScheme: "REVERSE_CHARGE" }],
  ])("%j aendert nur das", async (input, changes) => {
    const before = await load();
    const { legalName, addressLine1, postalCode, city } = full;
    await callTool("setup_company", { legalName, addressLine1, postalCode, city, ...input });
    expect({ ...(await load()), updatedAt: null }).toEqual({ ...before, ...changes, updatedAt: null });
  });
});

function form(values: Record<string, string>): FormData {
  const fd = new FormData();
  for (const [key, value] of Object.entries(values)) fd.set(key, value);
  return fd;
}

describe("Formulare", () => {
  const productForm = { name: "Formularartikel", netPrice: "12,34", unit: "HUR", priceMode: "net" };
  it.each([
    ["AE", "0", "AE"],
    ["K", "0", "K"],
    ["S", "0", "Z"],
    ["AE", "19", "S"],
  ])("Artikel mit Kategorie %s und Satz %s gespeichert: %s", async (stored, taxRate, expected) => {
    const p = await dbInternal.product.create({ data: { orgId, ...product, name: "Formularartikel", taxRate: stored === "S" ? 19 : 0, taxCategory: stored } });
    await expect(saveProduct({ ok: false }, form({ ...productForm, id: p.id, taxRate }))).rejects.toThrow("REDIRECT");
    expect(await dbInternal.product.findUniqueOrThrow({ where: { id: p.id } })).toMatchObject({ taxCategory: expected, taxRate: Number(taxRate) });
  });

  it("Aufrufer ohne Lagerfelder lassen Bestandsfuehrung, Mindestbestand und EAN stehen", async () => {
    const p = await dbInternal.product.create({ data: { orgId, ...product, name: "Formularartikel" } });
    await expect(saveProduct({ ok: false }, form({ ...productForm, id: p.id, taxRate: "7" }))).rejects.toThrow("REDIRECT /produkte");
    expect(await dbInternal.product.findUniqueOrThrow({ where: { id: p.id } })).toMatchObject({ gtin: "4006381333931", trackStock: true, minStockMilli: 5000 });
  });

  it("Zahlungsmethode: im Formular geleerte Felder sind danach leer", async () => {
    const m = await dbInternal.paymentMethod.create({ data: { orgId, code: "FORM", name: "Form", description: "D", paymentTermsDays: 9, invoiceText: "T", bankName: "B" } });
    await expect(savePaymentMethodAction({ ok: false }, form({ id: m.id, code: "FORM", name: "Form", isActive: "on" }))).rejects.toThrow("REDIRECT");
    expect(await dbInternal.paymentMethod.findUniqueOrThrow({ where: { id: m.id } })).toMatchObject({ description: null, paymentTermsDays: null, invoiceText: null, bankName: null });
  });
});

describe("Kundenfeld-Werte", () => {
  it("Werte deaktivierter und geloeschter Felder ueberstehen das Speichern", async () => {
    const def = (key: string) => dbInternal.customFieldDefinition.create({ data: { orgId, key, label: key, type: "TEXT" } });
    const [, aus, weg] = [await def("aktiv"), await def("aus"), await def("weg")];
    await setCustomerCustomFields(orgId, customerId, { aktiv: "1", aus: "2", weg: "3" });
    await dbInternal.customFieldDefinition.update({ where: { id: aus.id }, data: { isActive: false } });
    await dbInternal.customFieldDefinition.delete({ where: { id: weg.id } });
    const saved = await setCustomerCustomFields(orgId, customerId, {});
    expect(JSON.parse(saved.customFieldsJson!)).toEqual({ aus: "2", weg: "3" });
    expect(await parseCustomerCustomFields(orgId, saved.customFieldsJson)).toEqual({ aus: "2" });
    await expect(setCustomerCustomFields(orgId, customerId, { aus: "x" })).rejects.toThrow();
  });
});
