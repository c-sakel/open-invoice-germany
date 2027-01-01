// ── System / Dashboard / Benachrichtigungen ──────────────────────────────────
// Reiner Move aus src/mcp/server.ts (Phase 9, Task 1) — Verhalten unveraendert.
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

import { dbInternal } from "@/lib/db";
import type { Organization } from "@/generated/prisma/client";
import { syncSmallBusiness } from "@/lib/small-business";
import { ensureOrgMasterdata } from "@/domain/masterdata/ensure";
import { createOrganization, updateOrganization } from "@/domain/masterdata/organization";
import { dashboardSummary } from "@/domain/dashboard/summary";
import { runReport, reportQueryFieldsSchema } from "@/domain/reporting/query";
import { reportToCsv } from "@/domain/reporting/csv";
import { buildTimeline, type TimelineKind } from "@/domain/timeline/build";
import { listNotifications, markRead } from "@/domain/notifications/create";
import { listApiRequestLogs } from "@/domain/api-log/list";
import { apiRequestLogFilterSchema } from "@/schemas/api-log";
import { organizationSchema, organizationFieldsSchema, TaxScheme } from "@/schemas";
import { MCP_ACTOR } from "../actor";
import { ToolError, type McpToolsContext, type Result } from "./context";

/** Gespeichertes Land und Steuerangaben als Grundlage einer Aenderung. Nennt der Aufruf nur eine von beiden
 *  Steuerangaben, folgt die andere ihr (sonst liesse sich die Kleinunternehmerregelung nicht abschalten). */
function storedCompany(org: Organization, given: { smallBusiness?: boolean; defaultTaxScheme?: string }) {
  return {
    country: org.country,
    smallBusiness: given.defaultTaxScheme === "REGULAR" ? false : org.smallBusiness,
    defaultTaxScheme: given.smallBusiness === false && org.defaultTaxScheme === "KLEINUNTERNEHMER" ? "REGULAR" : org.defaultTaxScheme,
  };
}

export function registerSystemTools(server: McpServer, ctx: McpToolsContext): void {
  // ── get_status ──────────────────────────────────────────────────────────────
  server.registerTool(
    "get_status",
    {
      title: "Status / Orientierung",
      description:
        "Zeigt, ob das eigene Unternehmen eingerichtet ist, und Zähler (Kunden, Produkte, Rechnungen). Immer ZUERST aufrufen, um den Zustand zu verstehen.",
      inputSchema: {},
    },
    async (): Promise<Result> => {
      // Testbarkeit-Fix (Task 2): dbInternal.organization.findFirst() (ohne orderBy/Scope)
      // fand in der geteilten Test-DB die frueheste je angelegte Organisation ueber ALLE
      // Testdateien hinweg, nicht die per getActiveOrg (in Tests gemockte) aktive Org —
      // dadurch waren companyConfigured/Zaehler in Tests nicht deterministisch pruefbar.
      // ctx.requireOrg() nutzt dieselbe Query wie getActiveOrg (findFirst orderBy createdAt
      // asc) — Produktivverhalten identisch (Single-Tenant, § getActiveOrg-Kommentar) —,
      // wirft aber, wenn (noch) kein Unternehmen existiert; das faengt get_status ab, um
      // wie bisher graceful companyConfigured=false statt eines Fehlers zu liefern. Die
      // Zaehler waren zudem NIE nach orgId gefiltert (globaler Count ueber alle Organisationen) —
      // ebenfalls behoben. ctx.requireOrg() (getActiveOrg) liefert in Tests nur { id } (Mock-
      // Rueckgabe) — vollen Datensatz separat laden statt auf Company-Felder aus dem Mock zu
      // vertrauen.
      let org: Awaited<ReturnType<typeof dbInternal.organization.findUnique>> | null = null;
      try {
        const active = await ctx.requireOrg();
        org = await dbInternal.organization.findUnique({ where: { id: active.id } });
      } catch {
        org = null;
      }
      const [customers, products, invoices, drafts] = org
        ? await Promise.all([
            dbInternal.customer.count({ where: { orgId: org.id, isArchived: false } }),
            dbInternal.product.count({ where: { orgId: org.id, isArchived: false } }),
            dbInternal.invoice.count({ where: { orgId: org.id } }),
            dbInternal.invoice.count({ where: { orgId: org.id, status: "DRAFT" } }),
          ])
        : [0, 0, 0, 0];
      return ctx.ok(
        JSON.stringify(
          {
            companyConfigured: Boolean(org),
            company: org ? { legalName: org.legalName, taxId: org.vatId ?? org.taxNumber, scheme: org.defaultTaxScheme } : null,
            counts: { customers, products, invoices, drafts },
            hint: org ? "Bereit. Kunden/Produkte mit upsert_* anlegen, dann create_invoice." : "Zuerst setup_company aufrufen.",
          },
          null,
          2,
        ),
      );
    },
  );

  // ── list_api_requests ────────────────────────────────────────────────────────
  server.registerTool(
    "list_api_requests",
    {
      title: "API-Anfrageprotokoll",
      description:
        "Listet protokollierte REST-API-Anfragen (Phase 12d) und Aufrufe des KI-Assistenten zur Fehlersuche: Zeit, Methode, Pfad, Status, Dauer, Schlüssel. Filter: Schlüssel, Methode, Status (404 oder 4xx), Pfad, Kennung, Mindestdauer, Zeitraum. Das Protokoll der REST-API ist standardmäßig AUS (Einstellungen -> API & Verbindungen -> Protokoll); ohne Einschaltung ist die Liste leer. Bodies erscheinen nur, wenn zusätzlich 'Auch Inhalte mitschreiben' aktiv ist — gekürzt auf 2 KB und mit geschwärzten Geheimnissen.",
      inputSchema: { ...apiRequestLogFilterSchema.shape },
    },
    async (args): Promise<Result> => {
      try {
        const org = await ctx.requireOrg();
        const result = await listApiRequestLogs(org.id, args);
        return ctx.ok(JSON.stringify(result, null, 2));
      } catch (e) {
        if (e instanceof ToolError) return ctx.fail(e.message);
        return ctx.failUnknown(e);
      }
    },
  );

  // ── setup_company ────────────────────────────────────────────────────────────
  server.registerTool(
    "setup_company",
    {
      title: "Eigenes Unternehmen einrichten/ändern",
      description:
        "Legt die Absender-Stammdaten an oder aktualisiert sie (erscheinen als Pflichtangaben auf jeder Rechnung, § 14 UStG). Steuernummer ODER USt-IdNr. ist Pflicht. Bei einem bestehenden Unternehmen bleiben nicht angegebene Felder unverändert, eine leere Angabe leert E-Mail, Telefon, Steuernummer, USt-IdNr. und Bankangaben.",
      inputSchema: {
        legalName: z.string().describe("Firmenname"),
        addressLine1: z.string().describe("Straße und Hausnummer"),
        postalCode: z.string(),
        city: z.string(),
        // Ohne Defaults: die SDK setzte sie sonst auch bei einer Aenderung ein. Bei der Einrichtung gelten die aus organizationSchema.
        country: z.string().length(2).optional().describe("Ländercode, ohne Angabe bei der Einrichtung DE"),
        taxNumber: z.string().optional().describe("Steuernummer (alternativ zur USt-IdNr.)"),
        vatId: z.string().optional().describe("USt-IdNr., z. B. DE123456789"),
        email: z.string().optional(),
        phone: z.string().optional(),
        iban: z.string().optional(),
        bic: z.string().optional(),
        bankName: z.string().optional(),
        accountHolder: z.string().optional().describe("Kontoinhaber/-in für GiroCode/Fusszeile/E-Rechnung (leer = Firmenname)"),
        sepaCreditorId: organizationFieldsSchema.shape.sepaCreditorId.describe("SEPA-Gläubiger-ID für Lastschriften (BT-90); ohne Angabe bleibt der Bestand, Leeren nur in der Oberfläche"),
        smallBusiness: z.boolean().optional().describe("Kleinunternehmer nach § 19 UStG; true setzt das Standardschema auf KLEINUNTERNEHMER, falls es REGULAR ist, false setzt es von KLEINUNTERNEHMER auf REGULAR"),
        defaultTaxScheme: TaxScheme.optional().describe("Standard-Steuerschema, ohne Angabe bei der Einrichtung REGULAR"),
        electronicAddress: z.string().optional().describe("E-Rechnung-Adresse (BT-34); ohne Angabe bleibt der Bestand erhalten, bei Neuanlage gilt die E-Mail"),
        electronicAddressScheme: z.string().optional().describe("EAS-Code zu electronicAddress, z. B. EM, 9930, 0204; nur zusammen mit electronicAddress"),
      },
    },
    async (args): Promise<Result> => {
      try {
        // Fix-Welle Punkt 7: dieselbe Org-Aufloesung wie ctx.requireOrg() (getActiveOrg,
        // findFirst orderBy createdAt asc) statt eines eigenen ungescopten/ungeordneten
        // dbInternal.organization.findFirst() — sonst kann (in der geteilten Test-DB, aber
        // im Multi-Org-Fall grundsaetzlich) eine ANDERE Organisation "gefunden" und
        // ueberschrieben werden statt der aktiven. Ohne Org (noch keine eingerichtet):
        // weiterhin anlegen (bestehendes Verhalten).
        let existing: Awaited<ReturnType<typeof dbInternal.organization.findUnique>> | null = null;
        try {
          const active = await ctx.requireOrg();
          existing = await dbInternal.organization.findUnique({ where: { id: active.id } });
        } catch {
          existing = null;
        }
        const given = Object.fromEntries(Object.entries(args).filter(([, value]) => value !== undefined)) as typeof args;
        const v = syncSmallBusiness(organizationSchema.parse({ ...(existing ? storedCompany(existing, given) : {}), ...given }));
        // Bestand: nur genannte Felder schreiben; Einrichtung: alles, Fehlendes als null.
        const text = (key: "email" | "phone" | "taxNumber" | "vatId" | "iban" | "bic" | "bankName" | "accountHolder") =>
          existing && !(key in given) ? {} : { [key]: v[key] || null };
        // BT-34: ausdrueckliche Angabe setzt, sonst bleibt der Bestand; Neuanlage: E-Mail/EM.
        const endpoint = v.electronicAddress
          ? { electronicAddress: v.electronicAddress, electronicAddressScheme: v.electronicAddressScheme ?? "EM" }
          : existing
            ? {}
            : { electronicAddress: v.email || null, electronicAddressScheme: v.email ? "EM" : null };
        const data = {
          legalName: v.legalName,
          addressLine1: v.addressLine1,
          postalCode: v.postalCode,
          city: v.city,
          country: v.country,
          smallBusiness: v.smallBusiness,
          defaultTaxScheme: v.defaultTaxScheme,
          ...text("email"),
          ...text("phone"),
          ...text("taxNumber"),
          ...text("vatId"),
          ...text("iban"),
          ...text("bic"),
          ...text("bankName"),
          ...text("accountHolder"),
          // Gläubiger-ID: ausdrueckliche Angabe setzt, ohne Schluessel bleibt der Bestand (Neuanlage: leer).
          ...(v.sepaCreditorId ? { sepaCreditorId: v.sepaCreditorId } : existing ? {} : { sepaCreditorId: null }),
          ...endpoint,
        };
        const org = existing
          ? await updateOrganization(existing.id, data, MCP_ACTOR)
          : await createOrganization(data, MCP_ACTOR);
        // idempotent, deshalb unabhaengig von Create/Update sicher aufrufbar
        await ensureOrgMasterdata(dbInternal, org.id);
        return ctx.ok(`Unternehmen ${existing ? "aktualisiert" : "angelegt"}: ${org.legalName} (${org.id}).`);
      } catch (e) {
        if (e instanceof ToolError) return ctx.fail(e.message);
        if (e instanceof z.ZodError) return ctx.fail(`Validierung fehlgeschlagen: ${e.issues.map((i) => i.message).join("; ")}`);
        return ctx.failUnknown(e);
      }
    },
  );

  // ── get_dashboard ────────────────────────────────────────────────────────────
  server.registerTool(
    "get_dashboard",
    {
      title: "Dashboard-Kennzahlen abrufen",
      description:
        "Liefert die Dashboard-Kennzahlen der Organisation (offene/faellige/ueberfaellige Rechnungen, Aging, Nettoumsatz laufender Monat, letzte Belege, offene Angebote).",
      inputSchema: {},
    },
    async (): Promise<Result> => {
      try {
        const org = await ctx.requireOrg();
        const summary = await dashboardSummary(org.id);
        return ctx.ok(JSON.stringify(summary, null, 2));
      } catch (e) {
        if (e instanceof ToolError) return ctx.fail(e.message);
        return ctx.failUnknown(e);
      }
    },
  );

  // ── get_report ───────────────────────────────────────────────────────────────
  server.registerTool(
    "get_report",
    {
      title: "Auswertung abrufen",
      description:
        "Liefert eine Auswertung (Phase 12e): revenue (Netto-Umsatz je Monat, Gutschriften abgezogen), top-customers (nach Netto, je Währung), status (Rechnungen je effektivem Status und Währung), payment-behaviour (Ø Tage bis zur Zahlung, Pünktlichkeitsanteil), cash-in (Zahlungseingang je Monat/Waehrung), quote-outcome (Angebotsquote), top-products (Nettoumsatz je Produkt) oder recurring-run-rate (monatlich wiederkehrender Netto-Umsatz aktiver Abos). Optional je Kunde (customer) und über n Monate (months, Default 12; nicht bei status/payment-behaviour/recurring-run-rate) und Zeilenzahl (limit, nur bei top-customers und top-products). Mit format=csv kommt statt JSON eine CSV-Tabelle (Semikolon, Dezimalkomma).",
      // Fix M7 (Abschluss-Review): `reportQueryFieldsSchema.shape` als einzige Quelle fuer
      // type/months/limit (kein zweites, redundant getipptes Feld-Set mehr) — nur
      // `customerId` wird durch `customer` ersetzt: jedes andere Tool nimmt eine Kunden-ID
      // ODER einen -namen entgegen und loest ueber `ctx.resolveCustomer` auf (siehe
      // src/mcp/tools/customers.ts), `get_report` tat das bisher nicht.
      // Fix M8 (Fix 2): `reportQueryFieldsSchema` ist bewusst das UNREFINIERTE Basisschema
      // (nicht `reportQuerySchema`) — ein Zod-Objektschema mit `.superRefine()` (die
      // eigentliche Validierung passiert unveraendert in `runReport`) erlaubt kein
      // `.omit()` mehr.
      inputSchema: {
        ...reportQueryFieldsSchema.omit({ customerId: true }).shape,
        customer: z.string().min(1).optional().describe("Kunden-ID oder -Name (nur bei revenue, payment-behaviour zulässig)."),
      },
    },
    async ({ customer, ...rest }): Promise<Result> => {
      try {
        const org = await ctx.requireOrg();
        const customerId = customer ? (await ctx.resolveCustomer(org.id, customer)).id : undefined;
        const result = await runReport(org.id, { ...rest, customerId });
        return ctx.ok(rest.format === "csv" ? reportToCsv(result) : JSON.stringify(result, null, 2));
      } catch (e) {
        if (e instanceof ToolError) return ctx.fail(e.message);
        // Fix M8 (Fix 2): reportQuerySchema.parse() in runReport wirft bei unbekanntem
        // type, months/limit ausserhalb der Grenzen ODER einem beim gewaehlten type nicht
        // anwendbaren Parameter einen ZodError — derselbe Umgang wie in jedem anderen
        // MCP-Tool (z. B. src/mcp/tools/customers.ts), NICHT der generische failUnknown-
        // Fallback (der wuerde die konkrete, fuer den Aufrufer harmlose Validierungs-
        // meldung verschlucken).
        if (e instanceof z.ZodError) return ctx.fail(`Validierung fehlgeschlagen: ${e.issues.map((i) => i.message).join("; ")}`);
        return ctx.failUnknown(e);
      }
    },
  );

  // ── get_timeline ─────────────────────────────────────────────────────────────
  server.registerTool(
    "get_timeline",
    {
      title: "Beleg-Zeitstrahl abrufen",
      description: "Liefert den Zeitstrahl (ActivityLog + E-Mail + Zahlungen + Mahnungen + Meilensteine) einer Rechnung, eines Angebots/AB/Proforma oder eines Lieferscheins.",
      inputSchema: {
        kind: z.enum(["INVOICE", "QUOTE", "DELIVERY_NOTE"]),
        doc: z.string().describe("Belegnummer oder -ID"),
      },
    },
    async ({ kind, doc }): Promise<Result> => {
      try {
        const org = await ctx.requireOrg();
        let id: string;
        if (kind === "INVOICE") id = (await ctx.resolveInvoice(org.id, doc)).id;
        else if (kind === "QUOTE") id = (await ctx.resolveDocument(org.id, doc)).id;
        else id = (await ctx.resolveDeliveryNote(org.id, doc)).id;
        const entries = await buildTimeline(org.id, { kind: kind as TimelineKind, id });
        return ctx.ok(
          JSON.stringify(
            entries.map((e) => ({ at: e.at.toISOString(), kind: e.kind, label: e.label, detail: e.detail, actor: e.actor })),
            null,
            2,
          ),
        );
      } catch (e) {
        if (e instanceof ToolError) return ctx.fail(e.message);
        return ctx.failUnknown(e);
      }
    },
  );

  // ── list_notifications ───────────────────────────────────────────────────────
  server.registerTool(
    "list_notifications",
    {
      title: "Benachrichtigungen auflisten",
      description: "Listet In-App-Benachrichtigungen der Organisation, neueste zuerst.",
      inputSchema: {
        unreadOnly: z.boolean().default(false),
        limit: z.number().int().min(1).max(200).default(50),
      },
    },
    async ({ unreadOnly, limit }): Promise<Result> => {
      try {
        const org = await ctx.requireOrg();
        const notifications = await listNotifications(org.id, { unreadOnly, limit });
        return ctx.ok(
          JSON.stringify(
            notifications.map((n) => ({
              id: n.id,
              type: n.type,
              title: n.title,
              body: n.body,
              link: n.link,
              createdAt: n.createdAt.toISOString(),
              read: n.readAt !== null,
            })),
            null,
            2,
          ),
        );
      } catch (e) {
        if (e instanceof ToolError) return ctx.fail(e.message);
        return ctx.failUnknown(e);
      }
    },
  );

  // ── mark_notifications_read ──────────────────────────────────────────────────
  server.registerTool(
    "mark_notifications_read",
    {
      title: "Benachrichtigungen als gelesen markieren",
      description: "Markiert einzelne (ids) oder alle (all=true) Benachrichtigungen der Organisation als gelesen.",
      inputSchema: {
        ids: z.array(z.string().min(1)).optional(),
        all: z.boolean().optional(),
      },
    },
    async (args): Promise<Result> => {
      try {
        const org = await ctx.requireOrg();
        const count = await markRead(org.id, args);
        return ctx.ok(`${count} Benachrichtigung(en) als gelesen markiert.`);
      } catch (e) {
        if (e instanceof ToolError) return ctx.fail(e.message);
        return ctx.failUnknown(e);
      }
    },
  );
}
