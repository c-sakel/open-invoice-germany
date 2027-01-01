// ── Kunden (Stammdaten, Adressen, Ansprechpartner, Vorgaben, Custom Fields) ──
// Task 1 (Phase 9): reiner Move aus server.ts + neue Tools update_customer/
// archive_customer (Domain: archiveCustomer aus src/domain/customer/archive.ts).
import { z } from "zod";
import { MCP_ACTOR } from "../actor";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

import { dbInternal } from "@/lib/db";
import { listContactsApi } from "@/domain/customer/list";
import { syncToolShape } from "./sync-shape";
import { customerOverview } from "@/domain/customer/overview";
import { listAddresses, createAddress, updateAddress, deleteAddress, setDefaultAddress } from "@/domain/customer/addresses";
import { listContacts, createContact, updateContact, deleteContact, setDefaultContact } from "@/domain/customer/contacts";
import { saveCustomerDefaults, customerDefaultsFor } from "@/domain/customer/defaults";
import {
  listCustomFieldDefinitions,
  upsertCustomFieldDefinition,
  deleteCustomFieldDefinition,
  reorderCustomFields,
  setCustomerCustomFields,
  parseCustomerCustomFields,
} from "@/domain/customer/custom-fields";
import { checkVatId, listVatIdChecks, VatCheckDisabledError, VatCheckRateLimitError } from "@/domain/customer/vat-check";
import { serializeVatIdCheck } from "@/api/serializers/vat-check";
import { archiveCustomer } from "@/domain/customer/archive";
import { createCustomer, updateCustomer, CustomerValidationError } from "@/domain/customer/save";
import { updateCustomerWithDatev } from "@/domain/customer/update-with-datev";
import { DatevError } from "@/domain/export/datev/errors";
import { datevAccountInputSchema } from "@/schemas/datev";
import { CONTACTS_BULK_MAX, ContactsBulkRejectedError, createContactsBulk } from "@/domain/import/contacts-bulk";
import { RateLimitError } from "@/lib/rate-limit";
import { NotFoundError, InvalidOperationError } from "@/domain/errors";
import {
  customerFieldsSchema,
  CustomerType,
  customerAddressInputSchema,
  contactPersonInputSchema,
  customFieldDefinitionInputSchema,
  customFieldsReorderSchema,
  customerDefaultsInputSchema,
} from "@/schemas";
import { partialInputShape, patchShape } from "@/schemas/partial-input";
import { ToolError, type McpToolsContext, type Result } from "./context";

export function registerCustomerTools(server: McpServer, ctx: McpToolsContext): void {
  // ── list_customers ───────────────────────────────────────────────────────────
  server.registerTool(
    "list_customers",
    {
      title: "Kunden auflisten",
      description:
        "Listet die Kunden (optional gefiltert nach Namensteil). Abgleich: mit updatedSince (ISO 8601 mit Zone) kommen geänderte Kunden aufsteigend nach updatedAt; nextCursor als cursor für die Folgeseite (limit 1-200, includeArchived).",
      inputSchema: { query: z.string().optional().describe("Namensteil zum Filtern"), ...syncToolShape, includeArchived: z.boolean().optional() },
    },
    async ({ query, updatedSince, cursor, limit, includeArchived }): Promise<Result> => {
      // Testbarkeit-/Korrektheits-Fix (Task 2): fehlte bisher orgId im where — listete
      // Kunden ueber ALLE Organisationen hinweg statt nur der aktiven (anders als jedes
      // andere Kunden-Tool in dieser Datei, die alle ueber ctx.requireOrg()+orgId scopen).
      // Fix-Welle Punkt 4: requireOrg jetzt innerhalb try/catch (analog list_documents in
      // documents.ts) statt ungefangen durchzuwerfen.
      let org: Awaited<ReturnType<typeof ctx.requireOrg>>;
      try {
        org = await ctx.requireOrg();
      } catch {
        return ctx.fail("Kein Unternehmen eingerichtet. Zuerst setup_company.");
      }
      // limit gilt nur im Abgleich; im Legacy-Pfad nicht still ignorieren (einfachste konsistente Variante: ablehnen).
      if (limit !== undefined && updatedSince === undefined && cursor === undefined) {
        return ctx.fail("Validierung fehlgeschlagen: limit nur zusammen mit updatedSince.");
      }
      if (updatedSince !== undefined || cursor !== undefined) {
        try {
          const result = await listContactsApi(org.id, { updatedSince, cursor, limit, includeArchived, ...(query ? { search: query } : {}) });
          return ctx.ok(
            JSON.stringify(
              { total: result.total, nextCursor: result.nextCursor ?? null, rows: result.rows.map((c) => ({ id: c.id, name: c.name, city: c.city, type: c.type, vatId: c.vatId })) },
              null,
              2,
            ),
          );
        } catch (e) {
          if (e instanceof z.ZodError) return ctx.fail(`Validierung fehlgeschlagen: ${e.issues.map((i) => i.message).join("; ")}`);
          return ctx.failUnknown(e);
        }
      }
      const all = await dbInternal.customer.findMany({ where: { orgId: org.id, isArchived: false }, orderBy: { name: "asc" } });
      const filtered = query ? all.filter((c) => c.name.toLowerCase().includes(query.toLowerCase())) : all;
      return ctx.ok(
        JSON.stringify(
          filtered.map((c) => ({ id: c.id, name: c.name, city: c.city, type: c.type, vatId: c.vatId })),
          null,
          2,
        ),
      );
    },
  );

  // ── upsert_customer ──────────────────────────────────────────────────────────
  server.registerTool(
    "upsert_customer",
    {
      title: "Kunde anlegen/aktualisieren",
      description:
        "Legt einen Kunden an oder aktualisiert ihn (Match per exaktem Namen; dabei bleiben nicht angegebene Felder unverändert). Für rechtssichere Rechnungen sind Name + vollständige Anschrift nötig. Ohne Angabe gilt bei der Anlage type BUSINESS und countryCode DE.",
      // Fix-Welle Punkt 8: Feldliste aus customerSchema komponiert statt handgepflegtem
      // inline-Zod (analog update_customer/Fix-Runde 1) — sonst driften upsert_customer und
      // customerSchema/saveCustomer auseinander (z. B. fehlten hier bisher addressLine2,
      // phone, peppolId, customerNumber). Lookup-Feld "name" bleibt ueber customerFieldsSchema
      // (min(1)) Pflicht. defaultPaymentMethodId entfaellt: der MCP-Aufrufer uebergibt einen
      // Namen/Code (defaultPaymentMethod), keine interne ID.
      inputSchema: {
        ...customerFieldsSchema.omit({ defaultPaymentMethodId: true }).shape,
        // Ohne Default: sonst setzte jede Aktualisierung Art und Land zurueck (die Anlage kennt sie aus dem Domain-Schema).
        type: CustomerType.optional(),
        countryCode: z.string().length(2).optional(),
        defaultPaymentMethod: z.string().optional().describe("Name oder Code der Standard-Zahlungsmethode"),
      },
    },
    async (args): Promise<Result> => {
      try {
        const org = await ctx.requireOrg();
        const { defaultPaymentMethod, ...rest } = args;
        const method = defaultPaymentMethod ? await ctx.resolvePaymentMethod(org.id, defaultPaymentMethod) : null;
        // Fix-Runde 1 (Koordinator-Ruling a, 2026-09-04): Anlage/Aenderung laeuft
        // ausschliesslich ueber src/domain/customer/save.ts (createCustomer/
        // updateCustomer) — kein eigenes Feld-Mapping/Prisma-Write mehr hier. Die
        // Namens-Zuordnung ("Match per exaktem Namen") bleibt Tool-spezifisch.
        // defaultPaymentMethodId nur als Schluessel setzen, wenn tatsaechlich ein
        // defaultPaymentMethod aufgeloest wurde — sonst wuerde updateCustomer (PATCH-
        // Semantik: Schluessel vorhanden -> Feld anfassen) eine bestehende Standard-
        // Zahlungsmethode faelschlich auf null zuruecksetzen, nur weil der Aufrufer das
        // Feld schlicht nicht mitgegeben hat.
        const payload = { ...rest, ...(method ? { defaultPaymentMethodId: method.id } : {}) };
        const existing = (await dbInternal.customer.findMany({ where: { orgId: org.id, isArchived: false } })).find(
          (c) => c.name.toLowerCase() === (rest.name ?? "").toLowerCase(),
        );
        const customer = existing ? await updateCustomer(org.id, existing.id, payload, MCP_ACTOR) : await createCustomer(org.id, payload, MCP_ACTOR);
        return ctx.ok(`Kunde ${existing ? "aktualisiert" : "angelegt"}: ${customer.name} (${customer.id}).`);
      } catch (e) {
        if (e instanceof z.ZodError) return ctx.fail(`Validierung fehlgeschlagen: ${e.issues.map((i) => i.message).join("; ")}`);
        if (e instanceof CustomerValidationError) return ctx.fail(e.message);
        if (e instanceof ToolError) return ctx.fail(e.message);
        return ctx.failUnknown(e);
      }
    },
  );

  // ── create_contacts (Phase 18d) ───────────────────────────────────────────────
  server.registerTool(
    "create_contacts",
    {
      title: "Kunden sammelweise anlegen",
      description:
        `Legt 1 bis ${CONTACTS_BULK_MAX} Kunden in einem Schritt an, alles oder nichts (nur Anlage, kein Update; Duplikate und Fehler lehnen die gesamte Sammelanlage ab). ` +
        "Jeder Eintrag hat die Felder von upsert_customer (Pflicht: name, addressLine1, postalCode, city; optional type, countryCode, email, vatId, leitwegId, customerNumber, defaultPaymentMethod, …); " +
        "ohne customerNumber vergibt der Nummernkreis die Nummer. Fehler werden mit Index (ab 0), Feld und Meldung je Eintrag gemeldet.",
      inputSchema: {
        contacts: z.array(z.record(z.string(), z.unknown())).min(1).max(CONTACTS_BULK_MAX).describe("Kunden (Felder wie upsert_customer)"),
      },
    },
    async (args): Promise<Result> => {
      try {
        const org = await ctx.requireOrg();
        // defaultPaymentMethod (Name/Code wie upsert_customer) je Eintrag in die Id aufloesen; Unbekanntes lehnt alles ab.
        const contacts: Record<string, unknown>[] = [];
        const problems: string[] = [];
        for (const [i, { defaultPaymentMethod: ref, ...contact }] of args.contacts.entries()) {
          if (ref !== undefined && ref !== null && ref !== "") {
            try {
              if (typeof ref !== "string") throw new ToolError("Name oder Code als Text erwartet.");
              contact.defaultPaymentMethodId = (await ctx.resolvePaymentMethod(org.id, ref)).id;
            } catch (e) {
              if (!(e instanceof ToolError)) throw e;
              problems.push(`Eintrag ${i}, defaultPaymentMethod: ${e.message}`);
            }
          }
          contacts.push(contact);
        }
        if (problems.length > 0) return ctx.fail([`Sammelanlage abgelehnt: ${problems.length} Fehler.`, ...problems.slice(0, 20)].join("\n"));
        const created = await createContactsBulk(org.id, { contacts }, { actor: MCP_ACTOR, source: "MCP" });
        return ctx.ok(`${created.length} Kunden angelegt: ${created.map((c) => c.id).join(", ")}.`);
      } catch (e) {
        if (e instanceof ContactsBulkRejectedError) {
          const lines = e.errors.slice(0, 20).map((r) => `Eintrag ${r.index}${r.field ? `, ${r.field}` : ""}: ${r.message}`);
          return ctx.fail([`${e.message} ${e.errorCount} Fehler.`, ...lines].join("\n"));
        }
        if (e instanceof z.ZodError) return ctx.fail(`Validierung fehlgeschlagen: ${e.issues.map((i) => i.message).join("; ")}`);
        if (e instanceof RateLimitError) return ctx.fail("Zu viele Sammelanlagen — bitte kurz warten.");
        if (e instanceof ToolError) return ctx.fail(e.message);
        return ctx.failUnknown(e);
      }
    },
  );

  // ── update_customer ──────────────────────────────────────────────────────────
  // Fix-Runde 1 (Koordinator, Task 1): Feldliste jetzt aus customerFieldsSchema
  // komponiert statt handgepflegtem inline-Zod — sonst geht z. B. die E-Mail-Format-
  // Pruefung verloren und die Felder driften auseinander (§55, dieselbe Validierung wie
  // upsert_customer/saveCustomer). defaultPaymentMethodId bleibt ausgenommen: der MCP-
  // Aufrufer uebergibt einen Namen/Code (defaultPaymentMethod), keine interne ID.
  server.registerTool(
    "update_customer",
    {
      title: "Kunde bearbeiten (per ID/Name)",
      description:
        "Aktualisiert einen bestehenden Kunden gezielt per ID oder Name (anders als upsert_customer KEIN Anlegen). Nicht angegebene Felder bleiben unverändert.",
      inputSchema: {
        customer: z.string().describe("Kunden-ID oder -Name"),
        ...partialInputShape(customerFieldsSchema.omit({ defaultPaymentMethodId: true })),
        defaultPaymentMethod: z.string().optional().describe("Name oder Code der Standard-Zahlungsmethode"),
        datevAccount: datevAccountInputSchema.optional().describe("DATEV-Debitorennummer (null = entfernen); nach dem ersten DATEV-Export gesperrt"),
      },
    },
    async (args): Promise<Result> => {
      try {
        const org = await ctx.requireOrg();
        const existing = await ctx.resolveCustomer(org.id, args.customer);
        const { customer: _customerRef, defaultPaymentMethod, ...rest } = args;
        void _customerRef;
        // Fix-Runde 1 (Koordinator-Ruling a, 2026-09-04): PATCH-Anwendung laeuft jetzt
        // ueber src/domain/customer/save.ts#updateCustomer (nur die im Payload
        // vorhandenen Schluessel werden geschrieben) statt eines eigenen Patch-Baus hier.
        const payload: Record<string, unknown> = { ...rest };
        if (defaultPaymentMethod !== undefined) {
          const method = await ctx.resolvePaymentMethod(org.id, defaultPaymentMethod);
          payload.defaultPaymentMethodId = method.id;
        }
        const customer = await updateCustomerWithDatev(org.id, existing.id, payload, MCP_ACTOR);
        return ctx.ok(`Kunde aktualisiert: ${customer.name} (${customer.id}).`);
      } catch (e) {
        if (e instanceof z.ZodError) return ctx.fail(`Validierung fehlgeschlagen: ${e.issues.map((i) => i.message).join("; ")}`);
        if (e instanceof DatevError) return ctx.fail(`${e.message} (${e.code})`);
        if (e instanceof CustomerValidationError) return ctx.fail(e.message);
        if (e instanceof ToolError) return ctx.fail(e.message);
        return ctx.failUnknown(e);
      }
    },
  );

  // ── archive_customer ─────────────────────────────────────────────────────────
  server.registerTool(
    "archive_customer",
    {
      title: "Kunde archivieren",
      description: "Archiviert einen Kunden (verschwindet aus list_customers/dem Kunden-Picker, bleibt aber in bestehenden Belegen als Snapshot erhalten).",
      inputSchema: { customer: z.string().describe("Kunden-ID oder -Name") },
    },
    async ({ customer }): Promise<Result> => {
      try {
        const org = await ctx.requireOrg();
        const existing = await ctx.resolveCustomer(org.id, customer);
        await archiveCustomer(org.id, existing.id, MCP_ACTOR);
        return ctx.ok(`Kunde archiviert: ${existing.name}.`);
      } catch (e) {
        if (e instanceof ToolError) return ctx.fail(e.message);
        return ctx.failUnknown(e);
      }
    },
  );

  // ── get_customer_overview ────────────────────────────────────────────────────
  server.registerTool(
    "get_customer_overview",
    {
      title: "Kunden-Übersicht abrufen",
      description: "Liefert KPIs (offen/ueberfaellig/Nettoumsatz) und die letzten Belege eines Kunden je Belegart (Rechnungen, Angebote, Lieferscheine, Abos).",
      inputSchema: { customer: z.string().describe("Kundenname oder -ID") },
    },
    async ({ customer }): Promise<Result> => {
      try {
        const org = await ctx.requireOrg();
        const c = await ctx.resolveCustomer(org.id, customer);
        const overview = await customerOverview(org.id, c.id);
        return ctx.ok(JSON.stringify(overview, null, 2));
      } catch (e) {
        if (e instanceof NotFoundError) return ctx.fail(e.message);
        if (e instanceof ToolError) return ctx.fail(e.message);
        return ctx.failUnknown(e);
      }
    },
  );

  // ── list_customer_addresses ────────────────────────────────────────────────────
  server.registerTool(
    "list_customer_addresses",
    {
      title: "Kunden-Zusatzadressen auflisten",
      description: "Listet alle Zusatzadressen (Rechnung/Lieferung/Sonstige) eines Kunden (§29, Phase 8a/§55).",
      inputSchema: { customer: z.string().describe("Kundenname oder -ID") },
    },
    async ({ customer }): Promise<Result> => {
      try {
        const org = await ctx.requireOrg();
        const c = await ctx.resolveCustomer(org.id, customer);
        const addresses = await listAddresses(org.id, c.id);
        return ctx.ok(JSON.stringify(addresses, null, 2));
      } catch (e) {
        if (e instanceof NotFoundError) return ctx.fail(e.message);
        if (e instanceof ToolError) return ctx.fail(e.message);
        return ctx.failUnknown(e);
      }
    },
  );

  // ── upsert_customer_address ────────────────────────────────────────────────────
  server.registerTool(
    "upsert_customer_address",
    {
      title: "Kunden-Zusatzadresse anlegen/aktualisieren",
      description:
        "Legt eine Zusatzadresse eines Kunden an (ohne id) oder ändert eine bestehende (mit id, §29: nicht angegebene Felder bleiben unverändert, null leert). Pflicht bei der Anlage: type, addressLine1, postalCode, city. isDefault: true verdrängt den bisherigen Default desselben Typs.",
      inputSchema: {
        customer: z.string().describe("Kundenname oder -ID"),
        id: z.string().optional().describe("Adress-ID für ein Update; ohne id wird eine neue Adresse angelegt"),
        ...patchShape(customerAddressInputSchema),
      },
    },
    async ({ customer, id, ...args }): Promise<Result> => {
      try {
        const org = await ctx.requireOrg();
        const c = await ctx.resolveCustomer(org.id, customer);
        const address = id ? await updateAddress(org.id, c.id, id, args, MCP_ACTOR) : await createAddress(org.id, c.id, args, MCP_ACTOR);
        return ctx.ok(`Adresse gespeichert: ${JSON.stringify(address)}`);
      } catch (e) {
        if (e instanceof z.ZodError) return ctx.fail(`Validierung fehlgeschlagen: ${e.issues.map((i) => i.message).join("; ")}`);
        if (e instanceof NotFoundError) return ctx.fail(e.message);
        if (e instanceof InvalidOperationError) return ctx.fail(e.message);
        if (e instanceof ToolError) return ctx.fail(e.message);
        return ctx.failUnknown(e);
      }
    },
  );

  // ── delete_customer_address ────────────────────────────────────────────────────
  server.registerTool(
    "delete_customer_address",
    {
      title: "Kunden-Zusatzadresse löschen",
      description: "Löscht eine Zusatzadresse eines Kunden (§29). Kein Snapshot-Effekt — Belege behalten ihre Adresse als Snapshot.",
      inputSchema: { customer: z.string().describe("Kundenname oder -ID"), id: z.string().describe("Adress-ID") },
    },
    async ({ customer, id }): Promise<Result> => {
      try {
        const org = await ctx.requireOrg();
        const c = await ctx.resolveCustomer(org.id, customer);
        await deleteAddress(org.id, c.id, id, MCP_ACTOR);
        return ctx.ok(`Adresse ${id} gelöscht.`);
      } catch (e) {
        if (e instanceof NotFoundError) return ctx.fail(e.message);
        if (e instanceof ToolError) return ctx.fail(e.message);
        return ctx.failUnknown(e);
      }
    },
  );

  // ── set_default_address ────────────────────────────────────────────────────────
  // Nit (Fix-Welle): fehlte bisher als eigenes MCP-Tool — upsert_customer_address deckt
  // isDefault zwar mit ab, aber nur ueber die Adressaenderung
  // (§55, keine Bypass-Pfade — nutzt denselben Domain-Aufruf wie das UI).
  server.registerTool(
    "set_default_address",
    {
      title: "Kunden-Zusatzadresse als Default setzen",
      description: "Setzt eine Zusatzadresse als Default ihres Typs (§29); verdrängt den bisherigen Default desselben Typs.",
      inputSchema: { customer: z.string().describe("Kundenname oder -ID"), id: z.string().describe("Adress-ID") },
    },
    async ({ customer, id }): Promise<Result> => {
      try {
        const org = await ctx.requireOrg();
        const c = await ctx.resolveCustomer(org.id, customer);
        const address = await setDefaultAddress(org.id, c.id, id, MCP_ACTOR);
        return ctx.ok(`Default gesetzt: ${JSON.stringify(address)}`);
      } catch (e) {
        if (e instanceof NotFoundError) return ctx.fail(e.message);
        if (e instanceof ToolError) return ctx.fail(e.message);
        return ctx.failUnknown(e);
      }
    },
  );

  // ── list_contact_persons ───────────────────────────────────────────────────────
  server.registerTool(
    "list_contact_persons",
    {
      title: "Ansprechpartner auflisten",
      description: "Listet alle Ansprechpartner eines Kunden (§30, Phase 8a/§55).",
      inputSchema: { customer: z.string().describe("Kundenname oder -ID") },
    },
    async ({ customer }): Promise<Result> => {
      try {
        const org = await ctx.requireOrg();
        const c = await ctx.resolveCustomer(org.id, customer);
        const contacts = await listContacts(org.id, c.id);
        return ctx.ok(JSON.stringify(contacts, null, 2));
      } catch (e) {
        if (e instanceof NotFoundError) return ctx.fail(e.message);
        if (e instanceof ToolError) return ctx.fail(e.message);
        return ctx.failUnknown(e);
      }
    },
  );

  // ── upsert_contact_person ──────────────────────────────────────────────────────
  server.registerTool(
    "upsert_contact_person",
    {
      title: "Ansprechpartner anlegen/aktualisieren",
      description:
        "Legt einen Ansprechpartner eines Kunden an (ohne id) oder ändert einen bestehenden (mit id, §30: nicht angegebene Felder bleiben unverändert, null leert). Pflicht bei der Anlage: firstName, lastName. isDefault: true verdrängt den bisherigen kundenweiten Default.",
      inputSchema: {
        customer: z.string().describe("Kundenname oder -ID"),
        id: z.string().optional().describe("Ansprechpartner-ID für ein Update; ohne id wird ein neuer angelegt"),
        ...patchShape(contactPersonInputSchema),
      },
    },
    async ({ customer, id, ...args }): Promise<Result> => {
      try {
        const org = await ctx.requireOrg();
        const c = await ctx.resolveCustomer(org.id, customer);
        const contact = id ? await updateContact(org.id, c.id, id, args) : await createContact(org.id, c.id, args);
        return ctx.ok(`Ansprechpartner gespeichert: ${JSON.stringify(contact)}`);
      } catch (e) {
        if (e instanceof z.ZodError) return ctx.fail(`Validierung fehlgeschlagen: ${e.issues.map((i) => i.message).join("; ")}`);
        if (e instanceof NotFoundError) return ctx.fail(e.message);
        if (e instanceof InvalidOperationError) return ctx.fail(e.message);
        if (e instanceof ToolError) return ctx.fail(e.message);
        return ctx.failUnknown(e);
      }
    },
  );

  // ── delete_contact_person ──────────────────────────────────────────────────────
  server.registerTool(
    "delete_contact_person",
    {
      title: "Ansprechpartner löschen",
      description: "Löscht einen Ansprechpartner eines Kunden (§30). Kein Snapshot-Effekt — Belege behalten ihn als Snapshot.",
      inputSchema: { customer: z.string().describe("Kundenname oder -ID"), id: z.string().describe("Ansprechpartner-ID") },
    },
    async ({ customer, id }): Promise<Result> => {
      try {
        const org = await ctx.requireOrg();
        const c = await ctx.resolveCustomer(org.id, customer);
        await deleteContact(org.id, c.id, id);
        return ctx.ok(`Ansprechpartner ${id} gelöscht.`);
      } catch (e) {
        if (e instanceof NotFoundError) return ctx.fail(e.message);
        if (e instanceof ToolError) return ctx.fail(e.message);
        return ctx.failUnknown(e);
      }
    },
  );

  // ── set_default_contact ────────────────────────────────────────────────────────
  // Nit (Fix-Welle): siehe set_default_address oben.
  server.registerTool(
    "set_default_contact",
    {
      title: "Ansprechpartner als Default setzen",
      description: "Setzt einen Ansprechpartner als kundenweiten Default (§30); verdrängt den bisherigen Default.",
      inputSchema: { customer: z.string().describe("Kundenname oder -ID"), id: z.string().describe("Ansprechpartner-ID") },
    },
    async ({ customer, id }): Promise<Result> => {
      try {
        const org = await ctx.requireOrg();
        const c = await ctx.resolveCustomer(org.id, customer);
        const contact = await setDefaultContact(org.id, c.id, id);
        return ctx.ok(`Default gesetzt: ${JSON.stringify(contact)}`);
      } catch (e) {
        if (e instanceof NotFoundError) return ctx.fail(e.message);
        if (e instanceof ToolError) return ctx.fail(e.message);
        return ctx.failUnknown(e);
      }
    },
  );

  // ── update_customer_defaults ───────────────────────────────────────────────────
  server.registerTool(
    "update_customer_defaults",
    {
      title: "Kundenvorgaben aktualisieren",
      description:
        "Ersetzt die Kundenvorgaben eines Kunden vollständig (§28: Währung, Rabatt, E-Mail-Ziele, E-Rechnung-Vorliebe, Bestellreferenz, Konditionstexte, Sprache). Kein Merge — weggelassene optionale Felder werden zurückgesetzt (NULL).",
      inputSchema: { customer: z.string().describe("Kundenname oder -ID"), ...customerDefaultsInputSchema.shape },
    },
    async ({ customer, ...args }): Promise<Result> => {
      try {
        const org = await ctx.requireOrg();
        const c = await ctx.resolveCustomer(org.id, customer);
        await saveCustomerDefaults(org.id, c.id, args, MCP_ACTOR);
        const view = await customerDefaultsFor(org.id, c.id);
        return ctx.ok(`Kundenvorgaben gespeichert: ${JSON.stringify(view)}`);
      } catch (e) {
        if (e instanceof z.ZodError) return ctx.fail(`Validierung fehlgeschlagen: ${e.issues.map((i) => i.message).join("; ")}`);
        if (e instanceof NotFoundError) return ctx.fail(e.message);
        if (e instanceof ToolError) return ctx.fail(e.message);
        return ctx.failUnknown(e);
      }
    },
  );

  // ── list_custom_fields ─────────────────────────────────────────────────────────
  server.registerTool(
    "list_custom_fields",
    {
      title: "Kundenfeld-Definitionen auflisten",
      description: "Listet alle benutzerdefinierten Kundenfeld-Definitionen der Organisation, aufsteigend nach Reihenfolge (§31).",
      inputSchema: {},
    },
    async (): Promise<Result> => {
      try {
        const org = await ctx.requireOrg();
        const definitions = await listCustomFieldDefinitions(org.id);
        return ctx.ok(JSON.stringify(definitions, null, 2));
      } catch (e) {
        if (e instanceof ToolError) return ctx.fail(e.message);
        return ctx.failUnknown(e);
      }
    },
  );

  // ── upsert_custom_field ────────────────────────────────────────────────────────
  server.registerTool(
    "upsert_custom_field",
    {
      title: "Kundenfeld-Definition anlegen/aktualisieren",
      description:
        "Legt eine Kundenfeld-Definition an (ohne id) oder ändert eine bestehende (mit id, §31: nicht angegebene Felder bleiben unverändert). Pflicht bei der Anlage: key, label, type. key ist je Organisation eindeutig; options nur bei type SELECT.",
      inputSchema: {
        id: z.string().optional().describe("Definitions-ID für ein Update; ohne id wird eine neue Definition angelegt"),
        ...patchShape(customFieldDefinitionInputSchema),
      },
    },
    async ({ id, ...args }): Promise<Result> => {
      try {
        const org = await ctx.requireOrg();
        const definition = await upsertCustomFieldDefinition(org.id, args, id);
        return ctx.ok(`Kundenfeld gespeichert: ${JSON.stringify(definition)}`);
      } catch (e) {
        if (e instanceof z.ZodError) return ctx.fail(`Validierung fehlgeschlagen: ${e.issues.map((i) => i.message).join("; ")}`);
        if (e instanceof NotFoundError) return ctx.fail(e.message);
        if (e instanceof InvalidOperationError) return ctx.fail(e.message);
        if (e instanceof ToolError) return ctx.fail(e.message);
        return ctx.failUnknown(e);
      }
    },
  );

  // ── delete_custom_field ────────────────────────────────────────────────────────
  // Nit (Fix-Welle): fehlte bisher als eigenes MCP-Tool (§55, keine Bypass-Pfade).
  server.registerTool(
    "delete_custom_field",
    {
      title: "Kundenfeld-Definition löschen",
      description:
        "Löscht eine Kundenfeld-Definition der Organisation (§31). Bereits gespeicherte Werte bleiben im JSON der betroffenen Kunden stehen (kein Cleanup), werden aber beim Lesen still ignoriert.",
      inputSchema: { id: z.string().describe("Definitions-ID") },
    },
    async ({ id }): Promise<Result> => {
      try {
        const org = await ctx.requireOrg();
        await deleteCustomFieldDefinition(org.id, id);
        return ctx.ok(`Kundenfeld ${id} gelöscht.`);
      } catch (e) {
        if (e instanceof NotFoundError) return ctx.fail(e.message);
        if (e instanceof ToolError) return ctx.fail(e.message);
        return ctx.failUnknown(e);
      }
    },
  );

  // ── reorder_custom_fields ──────────────────────────────────────────────────────
  // Nit (Fix-Welle): fehlte bisher als eigenes MCP-Tool (§55, keine Bypass-Pfade).
  server.registerTool(
    "reorder_custom_fields",
    {
      title: "Kundenfeld-Definitionen neu sortieren",
      description:
        "Setzt die Reihenfolge (sortOrder) aller Kundenfeld-Definitionen der Organisation neu (§31). ids muss genau die vorhandene Menge der Definitions-IDs enthalten.",
      inputSchema: { ...customFieldsReorderSchema.shape },
    },
    async (args): Promise<Result> => {
      try {
        const org = await ctx.requireOrg();
        await reorderCustomFields(org.id, args);
        const definitions = await listCustomFieldDefinitions(org.id);
        return ctx.ok(`Reihenfolge gespeichert: ${JSON.stringify(definitions)}`);
      } catch (e) {
        if (e instanceof z.ZodError) return ctx.fail(`Validierung fehlgeschlagen: ${e.issues.map((i) => i.message).join("; ")}`);
        if (e instanceof InvalidOperationError) return ctx.fail(e.message);
        if (e instanceof ToolError) return ctx.fail(e.message);
        return ctx.failUnknown(e);
      }
    },
  );

  // ── set_customer_custom_fields ─────────────────────────────────────────────────
  server.registerTool(
    "set_customer_custom_fields",
    {
      title: "Kundenfeld-Werte setzen",
      description:
        "Setzt die Kundenfeld-Werte eines Kunden (§31). Strikte Validierung gegen die aktiven Definitionen der Organisation: unbekannte Keys/Tippfehler werden abgelehnt. NUMBER-Werte als Dezimal-String (max. 4 Nachkommastellen, kein Float), DATE als YYYY-MM-DD.",
      inputSchema: {
        customer: z.string().describe("Kundenname oder -ID"),
        values: z.record(z.string(), z.unknown()).describe("Kundenfeld-Werte als { key: value }, gemäß den aktiven Definitionen"),
      },
    },
    async ({ customer, values }): Promise<Result> => {
      try {
        const org = await ctx.requireOrg();
        const c = await ctx.resolveCustomer(org.id, customer);
        const saved = await setCustomerCustomFields(org.id, c.id, values, MCP_ACTOR);
        const view = await parseCustomerCustomFields(org.id, saved.customFieldsJson);
        return ctx.ok(`Kundenfelder gespeichert: ${JSON.stringify(view)}`);
      } catch (e) {
        if (e instanceof z.ZodError) return ctx.fail(`Validierung fehlgeschlagen: ${e.issues.map((i) => i.message).join("; ")}`);
        if (e instanceof NotFoundError) return ctx.fail(e.message);
        if (e instanceof ToolError) return ctx.fail(e.message);
        return ctx.failUnknown(e);
      }
    },
  );

  // ── check_vat_id / list_vat_id_checks (Phase 17a) ──────────────────────────────
  const vatCheckInput = { customerId: z.string().min(1).describe("Kunden-ID") };
  server.registerTool(
    "check_vat_id",
    {
      title: "USt-IdNr. prüfen (VIES)",
      description:
        "Prüft die USt-IdNr. eines Kunden qualifiziert über VIES (EU-Kommission) und protokolliert das Ergebnis samt Konsultationsnummer. Es werden die Kunden-USt-IdNr. und die eigene USt-IdNr. übermittelt. Dienstfehler liefern Status ERROR statt eines Fehlers. In den Einstellungen abschaltbar (viesCheckEnabled).",
      inputSchema: vatCheckInput,
    },
    async ({ customerId }): Promise<Result> => {
      try {
        const org = await ctx.requireOrg();
        const row = await checkVatId(org.id, customerId, { trigger: "MANUAL" });
        return ctx.ok(JSON.stringify(serializeVatIdCheck(row), null, 2));
      } catch (e) {
        if (e instanceof NotFoundError || e instanceof CustomerValidationError || e instanceof VatCheckDisabledError || e instanceof VatCheckRateLimitError) {
          return ctx.fail(e.message);
        }
        if (e instanceof ToolError) return ctx.fail(e.message);
        return ctx.failUnknown(e);
      }
    },
  );

  server.registerTool(
    "list_vat_id_checks",
    {
      title: "USt-IdNr.-Pruefprotokoll",
      description: "Listet das Prüfprotokoll der USt-IdNr. eines Kunden (neueste zuerst, maximal 50).",
      inputSchema: vatCheckInput,
    },
    async ({ customerId }): Promise<Result> => {
      try {
        const org = await ctx.requireOrg();
        const rows = await listVatIdChecks(org.id, customerId, 50);
        return ctx.ok(JSON.stringify(rows.map(serializeVatIdCheck), null, 2));
      } catch (e) {
        if (e instanceof NotFoundError) return ctx.fail(e.message);
        if (e instanceof ToolError) return ctx.fail(e.message);
        return ctx.failUnknown(e);
      }
    },
  );
}
