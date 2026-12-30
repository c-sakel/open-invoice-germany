// ── Angebote / Auftragsbestaetigungen / Proforma / Lieferscheine / Annahme-Links ─
// Task 1 (Phase 9): reiner Move aus server.ts + neue Tools get_quote, get_delivery_note,
// get_document_file (Base64-Export ueber alle vier Belegarten hinweg, ohne Datei-I/O —
// Facts Task 1: kind INVOICE|QUOTE|DELIVERY_NOTE|DUNNING, format pdf|xrechnung|zugferd
// (xrechnung/zugferd nur INVOICE), Antwort <= 10 MB sonst fail).
import { z } from "zod";
import { MCP_ACTOR } from "../actor";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

import { dbInternal } from "@/lib/db";
import { deliveryNoteScheme, effectiveTaxScheme } from "@/lib/small-business";
import { resolveDocLanguage } from "@/lib/i18n/doc";
import { withSchemeNotice } from "@/domain/invoice/mandatory";
import { formatCents } from "@/lib/money";
import { listQuotes } from "@/domain/document/list";
import { syncToolShape } from "./sync-shape";
import { createBusinessDocument } from "@/domain/document/create";
import { convertDocument, ConvertError } from "@/domain/document/convert";
import { createDeliveryNote, DeliveryNoteError } from "@/domain/delivery-note/create";
import { updateDraftDeliveryNote } from "@/domain/delivery-note/update";
import { OverDeliveryError } from "@/domain/delivery-note/quantities";
import { setQuoteStatus, setDeliveryNoteStatus, setArchived, StatusTransitionError } from "@/domain/document/status";
import { createShareLink, revokeShareLink, listShareLinks, ShareLinkError } from "@/domain/quote-share/link";
import { SecretsUnavailableError } from "@/lib/crypto/secrets";
import { appBaseUrlFromEnv } from "@/lib/http/base-url";
import { duplicateDocument, type DuplicatableType } from "@/domain/document/duplicate";
import { findLastDocumentForCustomer, buildTakeOverPrefill, type TakeOverDocumentKind } from "@/domain/document/take-over";
import { NotFoundError, InvalidOperationError, EInvoiceInvalidError } from "@/domain/errors";
import { getDocumentFile } from "@/api/files";
import { currencyCodeSchema, DocLanguageSchema, TaxScheme, createDocumentSchema, createDeliveryNoteSchema, documentStatusActionSchema, updateDeliveryNoteSchema, convertDocumentBodySchema } from "@/schemas";
import { docLineSchema, documentDiscountFields, editorLineView, ToolError, describePriceInput, type McpToolsContext, type Result } from "./context";
import { GrossDeviationError, resolvePriceInput } from "@/domain/document/price-input";

const MAX_FILE_BASE64_BYTES = 10 * 1024 * 1024; // 10 MB, Global Constraint (plan-header.md)

export function registerDocumentTools(server: McpServer, ctx: McpToolsContext): void {
  // ── create_document ─────────────────────────────────────────────────────────
  server.registerTool(
    "create_document",
    {
      title: "Angebot / Auftragsbestätigung / Proforma anlegen",
      description:
        "Erstellt ein Geschäftsdokument (KEIN Steuerbeleg): Angebot, Auftragsbestätigung oder Proforma-Rechnung. Kunde per Name, Positionen wie bei create_invoice. Später mit convert_document_to_invoice in eine echte Rechnung umwandelbar.",
      inputSchema: {
        kind: z.enum(["ANGEBOT", "AUFTRAGSBESTAETIGUNG", "PROFORMA"]),
        customer: z.string().describe("Kundenname oder -ID"),
        lines: z.array(docLineSchema).min(1),
        validUntil: z.string().optional().describe("Gültig bis YYYY-MM-DD (für Angebote)"),
        taxScheme: TaxScheme.optional().describe("Steuerschema; ohne Angabe das Schema des Unternehmens (Kleinunternehmer: Endpreise ohne Umsatzsteuer, Pflichthinweis automatisch)"),
        currency: currencyCodeSchema.optional().describe("ISO-4217-Code (3 Grossbuchstaben, z. B. USD); ohne Angabe: Kunde > Einstellung > EUR"),
        notes: z.string().optional(),
        documentDiscountPercent: z.number().min(0).max(100).optional().describe("Belegrabatt in Prozent (auf alle Steuersaetze proportional verteilt); ohne jede Rabattangabe gilt der Standardrabatt des Kunden, 0 schaltet ihn ab"),
        documentDiscountEuro: z.number().min(0).optional().describe("Zusaetzlicher Belegrabatt als Festbetrag in Euro"),
        documentChargePercent: z.number().min(0).max(100).optional().describe("Belegaufschlag in Prozent (nach Rabatt berechnet)"),
        documentChargeEuro: z.number().min(0).optional().describe("Zusaetzlicher Belegaufschlag als Festbetrag in Euro"),
        documentChargeReason: z.string().max(500).optional(),
        language: DocLanguageSchema.optional().describe("Belegsprache de|en (Snapshot am Beleg); ohne Angabe die Sprache des Kunden, sonst de."),
      },
    },
    async (args): Promise<Result> => {
      try {
        const org = await ctx.requireOrg();
        const customer = await ctx.resolveCustomer(org.id, args.customer);
        const taxScheme = args.taxScheme ?? effectiveTaxScheme(org);
        const lines = await ctx.buildSimpleLinesPriced(org.id, args.lines, taxScheme);
        const priced = resolvePriceInput({
          language: args.language,
          kind: args.kind,
          customerId: customer.id,
          taxScheme,
          currency: args.currency,
          validUntil: ctx.parseDateInput(args.validUntil),
          notes: withSchemeNotice(args.notes, taxScheme, args.language ?? resolveDocLanguage(customer.language)),
          ...documentDiscountFields(args),
          documentChargePermille: args.documentChargePercent ? Math.round(args.documentChargePercent * 10) : undefined,
          documentChargeCents: args.documentChargeEuro ? ctx.euroToCents(args.documentChargeEuro) : undefined,
          documentChargeReason: args.documentChargeReason,
          lines,
        });
        const input = createDocumentSchema.parse(priced.body);
        const doc = await createBusinessDocument(org.id, input);
        return ctx.ok(`${args.kind} angelegt: ${doc.number} für ${customer.name} · Brutto ${formatCents(doc.grossTotalCents)}.${describePriceInput(priced, doc.grossTotalCents)}`);
      } catch (e) {
        if (e instanceof GrossDeviationError) return ctx.fail(e.message);
        if (e instanceof z.ZodError) return ctx.fail(`Validierung fehlgeschlagen: ${e.issues.map((i) => i.message).join("; ")}`);
        if (e instanceof ToolError) return ctx.fail(e.message);
        return ctx.failUnknown(e);
      }
    },
  );

  // ── list_documents ───────────────────────────────────────────────────────────
  server.registerTool(
    "list_documents",
    {
      title: "Dokumente auflisten",
      description:
        "Listet Angebote/Auftragsbestätigungen/Proforma (optional nach Art gefiltert). Abgleich: mit updatedSince (ISO 8601 mit Zone) kommen geänderte Belege aufsteigend nach updatedAt; nextCursor als cursor für die Folgeseite (limit 1-200, includeArchived).",
      inputSchema: { kind: z.enum(["ANGEBOT", "AUFTRAGSBESTAETIGUNG", "PROFORMA"]).optional(), ...syncToolShape, includeArchived: z.boolean().optional() },
    },
    async ({ kind, updatedSince, cursor, limit, includeArchived }): Promise<Result> => {
      // Testbarkeit-Fix (Task 2, wie get_status in system.ts): ctx.requireOrg() statt
      // ungescoptem dbInternal.organization.findFirst() — respektiert die in Tests gemockte
      // aktive Org, Produktivverhalten (Single-Tenant) identisch.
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
          const result = await listQuotes(org.id, { updatedSince, cursor, limit, includeArchived, ...(kind ? { kind } : {}) });
          return ctx.ok(
            JSON.stringify(
              {
                total: result.total,
                nextCursor: result.nextCursor ?? null,
                rows: result.rows.map((d) => ({ id: d.id, number: d.number, kind: d.kind, customer: d.customerName, gross: formatCents(d.grossTotalCents), status: d.effectiveStatus })),
              },
              null,
              2,
            ),
          );
        } catch (e) {
          if (e instanceof z.ZodError) return ctx.fail(`Validierung fehlgeschlagen: ${e.issues.map((i) => i.message).join("; ")}`);
          return ctx.failUnknown(e);
        }
      }
      const docs = await dbInternal.quote.findMany({
        where: { orgId: org.id, ...(kind ? { kind } : {}) },
        orderBy: { createdAt: "desc" },
        include: { customer: { select: { name: true } } },
        take: 50,
      });
      return ctx.ok(
        JSON.stringify(
          docs.map((d) => ({ id: d.id, number: d.number, kind: d.kind, customer: d.customer.name, gross: formatCents(d.grossTotalCents), status: d.status })),
          null,
          2,
        ),
      );
    },
  );

  // ── get_quote ────────────────────────────────────────────────────────────────
  server.registerTool(
    "get_quote",
    {
      title: "Angebot/AB/Proforma anzeigen",
      description: "Zeigt Details eines Angebots/einer Auftragsbestaetigung/Proforma (Status, Nummer, Positionen, Summen). lines enthält je Position die id (für create_partial_invoice), Preis, Rabatte, Steuersatz und -kategorie, Artikelnummer und Langtext.",
      inputSchema: { document: z.string().describe("Dokument-Nummer oder -ID") },
    },
    async ({ document }): Promise<Result> => {
      try {
        const org = await ctx.requireOrg();
        const ref = await ctx.resolveDocument(org.id, document);
        const q = await dbInternal.quote.findUnique({
          where: { id: ref.id },
          include: { lines: { orderBy: { position: "asc" } }, customer: true },
        });
        if (!q) return ctx.fail("Nicht gefunden.");
        return ctx.ok(
          JSON.stringify(
            {
              id: q.id,
              number: q.number,
              kind: q.kind,
              status: q.status,
              customer: q.customer.name,
              validUntil: q.validUntil ? q.validUntil.toISOString().slice(0, 10) : null,
              taxScheme: q.taxScheme,
              currency: q.currency,
              // Belegrabatt/-aufschlag: ohne sie ergibt die Summe der Positionen nicht den Nettobetrag.
              ...(q.documentDiscountPermille ? { documentDiscountPercent: q.documentDiscountPermille / 10 } : {}),
              ...(q.documentDiscountCents ? { documentDiscountAmount: q.documentDiscountCents / 100 } : {}),
              ...(q.documentChargePermille ? { documentChargePercent: q.documentChargePermille / 10 } : {}),
              ...(q.documentChargeCents ? { documentChargeAmount: q.documentChargeCents / 100 } : {}),
              net: formatCents(q.netTotalCents),
              tax: formatCents(q.taxTotalCents),
              gross: formatCents(q.grossTotalCents),
              lines: q.lines.map(editorLineView),
            },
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

  // ── get_delivery_note ────────────────────────────────────────────────────────
  server.registerTool(
    "get_delivery_note",
    {
      title: "Lieferschein anzeigen",
      description: "Zeigt Details eines Lieferscheins (Status, Nummer, Positionen, Quelle). lines enthält je Position die Felder, die update_delivery_note annimmt, dazu die id (für create_partial_invoice).",
      inputSchema: { document: z.string().describe("Lieferschein-Nummer oder -ID") },
    },
    async ({ document }): Promise<Result> => {
      try {
        const org = await ctx.requireOrg();
        const ref = await ctx.resolveDeliveryNote(org.id, document);
        const dn = await dbInternal.deliveryNote.findUnique({
          where: { id: ref.id },
          include: { lines: { orderBy: { position: "asc" } }, customer: true },
        });
        if (!dn) return ctx.fail("Nicht gefunden.");
        return ctx.ok(
          JSON.stringify(
            {
              id: dn.id,
              number: dn.number,
              status: dn.status,
              customer: dn.customer.name,
              deliveryDate: dn.deliveryDate ? dn.deliveryDate.toISOString().slice(0, 10) : null,
              sourceType: dn.sourceType,
              sourceId: dn.sourceId,
              lines: dn.lines.map((l) => ({
                id: l.id,
                description: l.description,
                ...(l.articleNumber ? { articleNumber: l.articleNumber } : {}),
                quantity: l.quantityMilli / 1000,
                qty: l.quantityMilli / 1000,
                unit: l.unit,
                ...(l.unitNetPriceCents !== null ? { unitPriceEuro: l.unitNetPriceCents / 100 } : {}),
                ...(l.taxRate !== null ? { taxRatePercent: l.taxRate } : {}),
                ...(l.sourceLineId ? { sourceType: l.sourceType, sourceId: l.sourceId, sourceLineId: l.sourceLineId } : {}),
              })),
            },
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

  // ── get_document_file ────────────────────────────────────────────────────────
  // Task 1 (Facts): Base64-Export ueber alle vier Belegarten, ohne Datei-I/O — Gegenstueck
  // zu export_invoice (das nur Rechnungen kennt und auf die Platte schreibt). xrechnung/
  // zugferd nur fuer INVOICE (§52, E-Rechnung ist nur fuer Rechnungen definiert).
  server.registerTool(
    "get_document_file",
    {
      title: "Beleg als Datei abrufen (Base64)",
      description:
        "Liefert einen Beleg (Rechnung/Angebot-AB-Proforma/Lieferschein/Mahnung) als Base64-kodierte Datei — PDF fuer alle vier Belegarten, XRechnung/ZUGFeRD nur fuer festgeschriebene Rechnungen (kind=INVOICE). Antworten ueber 10 MB werden abgelehnt.",
      inputSchema: {
        kind: z.enum(["INVOICE", "QUOTE", "DELIVERY_NOTE", "DUNNING"]),
        document: z.string().describe("Beleg-Nummer oder -ID"),
        format: z.enum(["pdf", "xrechnung", "zugferd"]).default("pdf"),
      },
    },
    // Task 3 (Phase 10, task-3-facts.md): Aufloesung + Rendering laufen jetzt ueber den
    // gemeinsamen Kern src/api/files.ts#getDocumentFile (auch von /api/v1/Invoice/{id}/
    // {pdf,xrechnung,zugferd} genutzt) — kein zweiter, driftender Renderpfad (§55).
    async ({ kind, document, format }): Promise<Result> => {
      try {
        const org = await ctx.requireOrg();
        const { buffer, mimeType, filenameBase } = await getDocumentFile(org.id, kind, document, format);

        const base64 = buffer.toString("base64");
        if (Buffer.byteLength(base64, "utf8") > MAX_FILE_BASE64_BYTES) {
          return ctx.fail(`Datei zu gross fuer eine MCP-Antwort (> 10 MB). Fuer Rechnungen alternativ export_invoice (schreibt auf die Platte).`);
        }
        const ext = format === "xrechnung" ? "xml" : "pdf";
        return ctx.ok(
          JSON.stringify(
            {
              filename: `${filenameBase}.${ext}`,
              mimeType,
              encoding: "base64",
              data: base64,
            },
            null,
            2,
          ),
        );
      } catch (e) {
        if (e instanceof NotFoundError) return ctx.fail(e.message);
        if (e instanceof InvalidOperationError) return ctx.fail(e.message);
        if (e instanceof EInvoiceInvalidError) return ctx.fail(e.message);
        if (e instanceof ToolError) return ctx.fail(e.message);
        return ctx.failUnknown(e);
      }
    },
  );

  // ── convert_document_to_invoice ──────────────────────────────────────────────
  server.registerTool(
    "convert_document_to_invoice",
    {
      title: "Dokument in Rechnung umwandeln",
      description: "Wandelt ein Angebot/Auftragsbestätigung/Proforma in einen Rechnungs-Entwurf um (danach finalize_invoice).",
      inputSchema: { document: z.string().describe("Dokument-Nummer oder -ID") },
    },
    async ({ document }): Promise<Result> => {
      try {
        const org = await ctx.requireOrg();
        const doc = await ctx.resolveDocument(org.id, document);
        const result = await convertDocument(org.id, { fromType: "QUOTE", fromId: doc.id, toKind: "INVOICE" }, { actor: MCP_ACTOR });
        return ctx.ok(`Umgewandelt: ${doc.number} → Rechnungs-Entwurf ${result.id}. Mit finalize_invoice festschreiben.`);
      } catch (e) {
        if (e instanceof ConvertError) return ctx.fail(e.message);
        if (e instanceof ToolError) return ctx.fail(e.message);
        return ctx.failUnknown(e);
      }
    },
  );

  // ── convert_document (generisch: AB, Rechnung, Lieferschein) ─────────────────
  server.registerTool(
    "convert_document",
    {
      title: "Dokument umwandeln (generisch)",
      description:
        "Wandelt ein Angebot in eine Auftragsbestaetigung um, ein Angebot/AB/Proforma in eine Rechnung, oder ein Angebot/AB/Rechnung in einen Lieferschein (mit optionalen Teilmengen). Fuer Rechnung -> Lieferschein 'fromType' auf INVOICE setzen.",
      inputSchema: {
        fromType: z.enum(["QUOTE", "INVOICE"]).default("QUOTE").describe("QUOTE fuer Angebot/AB/Proforma, INVOICE fuer eine Rechnung"),
        document: z.string().describe("Dokument- oder Rechnungs-Nummer bzw. -ID der Quelle"),
        // toKind/quantities wiederverwenden aus dem Routen-Schema (Fix-Runde 1, Befund 2) —
        // deliveryDate bleibt ein eigener String-Typ, da hier natuerlichsprachliche Eingaben
        // (z. B. "heute") ueber parseDateInput geparst werden, nicht Zod-coerce.
        toKind: convertDocumentBodySchema.shape.toKind,
        quantities: convertDocumentBodySchema.shape.quantities.describe(
          "Nur fuer DELIVERY_NOTE: Mengen je Quellposition (in Milliunits). Ohne Angabe = volle Restmenge.",
        ),
        deliveryDate: z.string().optional().describe("Nur fuer DELIVERY_NOTE, YYYY-MM-DD"),
      },
    },
    async ({ fromType, document, toKind, quantities, deliveryDate }): Promise<Result> => {
      try {
        const org = await ctx.requireOrg();
        const src = fromType === "INVOICE" ? await ctx.resolveInvoice(org.id, document) : await ctx.resolveDocument(org.id, document);
        const result = await convertDocument(org.id, {
          fromType,
          fromId: src.id,
          toKind,
          quantities,
          deliveryDate: ctx.parseDateInput(deliveryDate),
        }, { actor: MCP_ACTOR });
        return ctx.ok(`Umgewandelt zu ${toKind}: ${result.type} ${result.id}.`);
      } catch (e) {
        if (e instanceof ConvertError) return ctx.fail(e.message);
        if (e instanceof ToolError) return ctx.fail(e.message);
        return ctx.failUnknown(e);
      }
    },
  );

  // ── create_delivery_note (manuell) ────────────────────────────────────────────
  server.registerTool(
    "create_delivery_note",
    {
      title: "Lieferschein anlegen (manuell)",
      description:
        "Legt einen Lieferschein ohne Quelldokument an, z. B. fuer eine Direktlieferung ohne vorheriges Angebot. Mit draft=true entsteht ein Entwurf ohne Nummer, den update_delivery_note bearbeitet und set_document_status (MARK_CREATED) erstellt.",
      inputSchema: {
        customer: z.string().describe("Kundenname oder -ID"),
        lines: z.array(docLineSchema).min(1),
        deliveryDate: z.string().optional().describe("YYYY-MM-DD"),
        notes: z.string().optional(),
        language: DocLanguageSchema.optional().describe("Belegsprache de|en (Snapshot am Beleg); ohne Angabe die Sprache des Kunden, sonst de."),
        draft: z.boolean().optional().describe("true = als Entwurf anlegen (ohne Nummer); Standard: direkt erstellen."),
      },
    },
    async (args): Promise<Result> => {
      try {
        const org = await ctx.requireOrg();
        const customer = await ctx.resolveCustomer(org.id, args.customer);
        const lines = await ctx.buildSimpleLines(org.id, args.lines, deliveryNoteScheme(org));
        const input = createDeliveryNoteSchema.parse({
          customerId: customer.id,
          deliveryDate: ctx.parseDateInput(args.deliveryDate),
          notes: args.notes,
          language: args.language,
          draft: args.draft,
          lines: lines.map((l) => ({
            description: l.description,
            articleNumber: l.articleNumber,
            quantityMilli: l.quantityMilli,
            unit: l.unit,
            unitNetPriceCents: l.unitNetPriceCents,
            taxRate: l.taxRate,
          })),
        });
        const note = await createDeliveryNote(org.id, input, { actor: MCP_ACTOR });
        if (note.status === "DRAFT") return ctx.ok(`Lieferschein-Entwurf angelegt (ID ${note.id}) für ${customer.name}.`);
        return ctx.ok(`Lieferschein angelegt: ${note.number} für ${customer.name}.`);
      } catch (e) {
        if (e instanceof z.ZodError) return ctx.fail(`Validierung fehlgeschlagen: ${e.issues.map((i) => i.message).join("; ")}`);
        if (e instanceof DeliveryNoteError || e instanceof OverDeliveryError) return ctx.fail(e.message);
        if (e instanceof ToolError) return ctx.fail(e.message);
        return ctx.failUnknown(e);
      }
    },
  );

  // ── update_delivery_note (Entwurf bearbeiten) ─────────────────────────────────
  server.registerTool(
    "update_delivery_note",
    {
      title: "Lieferschein-Entwurf bearbeiten",
      description:
        "Aendert einen Lieferschein im Status DRAFT (Kunde, Positionen, Lieferdatum, Versanddatum, Notizen, Sprache). Positionen werden ersetzt. Erstellte Lieferscheine sind nicht bearbeitbar.",
      inputSchema: {
        id: z.string().describe("Lieferschein-ID oder -Nummer"),
        customer: z.string().optional().describe("Kundenname oder -ID (Kundenwechsel)"),
        lines: z
          .array(docLineSchema.extend({ articleNumber: z.string().optional().describe("Artikelnummer; ohne Angabe die des Artikels aus productName"), sourceLineId: z.string().optional().describe("Quellposition (Angebot/Rechnung) der Zeile; ohne Angabe bleibt der Bezug einer unveraenderten Zeile an gleicher Stelle erhalten") }))
          .min(1)
          .optional(),
        deliveryDate: z.string().optional().describe("YYYY-MM-DD"),
        shippingDate: z.string().optional().describe("YYYY-MM-DD; leerer String leert es"),
        notes: z.string().optional(),
        language: DocLanguageSchema.optional(),
      },
    },
    async (args): Promise<Result> => {
      try {
        const org = await ctx.requireOrg();
        const ref = await ctx.resolveDeliveryNote(org.id, args.id);
        const customer = args.customer ? await ctx.resolveCustomer(org.id, args.customer) : null;
        const lines = args.lines ? await ctx.buildSimpleLines(org.id, args.lines, deliveryNoteScheme(org)) : undefined;
        // Quellbezug: explizites sourceLineId, sonst die bisherige Zeile gleicher Position mit gleicher Beschreibung.
        // Der Kopf behaelt seine Quelle; ohne Bezug greift die Restmengenpruefung bei MARK_CREATED nicht.
        const head = args.lines
          ? await dbInternal.deliveryNote.findFirst({
              where: { id: ref.id, orgId: org.id },
              select: { sourceType: true, sourceId: true, lines: { orderBy: { position: "asc" }, select: { description: true, sourceLineId: true } } },
            })
          : null;
        const sourceFor = (idx: number, description: string): { sourceType?: "QUOTE" | "INVOICE"; sourceId?: string; sourceLineId?: string } => {
          if (!head?.sourceType || !head.sourceId) return {};
          const explicit = args.lines?.[idx]?.sourceLineId;
          const prev = head.lines[idx];
          const sourceLineId = explicit ?? (prev && prev.description === description ? prev.sourceLineId ?? undefined : undefined);
          if (!sourceLineId) return {};
          return { sourceType: head.sourceType as "QUOTE" | "INVOICE", sourceId: head.sourceId, sourceLineId };
        };
        const input = updateDeliveryNoteSchema.parse({
          customerId: customer?.id,
          // Leerer String leert das Lieferdatum.
          deliveryDate: args.deliveryDate === "" ? null : ctx.parseDateInput(args.deliveryDate),
          // Leerer String leert das Versanddatum.
          shippingDate: args.shippingDate === "" ? null : ctx.parseDateInput(args.shippingDate),
          notes: args.notes,
          language: args.language,
          lines: lines?.map((l, idx) => ({
            description: l.description,
            articleNumber: l.articleNumber,
            quantityMilli: l.quantityMilli,
            unit: l.unit,
            unitNetPriceCents: l.unitNetPriceCents,
            taxRate: l.taxRate,
            ...sourceFor(idx, l.description),
          })),
        });
        const note = await updateDraftDeliveryNote(org.id, ref.id, input, { actor: MCP_ACTOR });
        return ctx.ok(`Lieferschein-Entwurf aktualisiert (ID ${note.id}).`);
      } catch (e) {
        if (e instanceof z.ZodError) return ctx.fail(`Validierung fehlgeschlagen: ${e.issues.map((i) => i.message).join("; ")}`);
        if (e instanceof DeliveryNoteError || e instanceof OverDeliveryError) return ctx.fail(e.message);
        if (e instanceof NotFoundError || e instanceof ToolError) return ctx.fail(e.message);
        return ctx.failUnknown(e);
      }
    },
  );

  // ── set_document_status ───────────────────────────────────────────────────────
  server.registerTool(
    "set_document_status",
    {
      title: "Dokument-/Lieferscheinstatus setzen",
      description:
        "Setzt den Status eines Angebots/einer Auftragsbestaetigung (QUOTE) oder eines Lieferscheins (DELIVERY_NOTE): MARK_SENT, MARK_ACCEPTED, MARK_REJECTED (nur QUOTE), MARK_CREATED, MARK_DELIVERED (nur DELIVERY_NOTE), CANCEL, ARCHIVE, UNARCHIVE. MARK_CREATED vergibt bei einem DRAFT-Lieferschein (z. B. einem Duplikat) die Belegnummer.",
      inputSchema: {
        type: z.enum(["QUOTE", "DELIVERY_NOTE"]),
        document: z.string().describe("Nummer oder ID des Angebots/Lieferscheins"),
        action: documentStatusActionSchema.shape.action,
        note: z.string().optional(),
      },
    },
    async ({ type, document, action, note }): Promise<Result> => {
      try {
        const org = await ctx.requireOrg();
        const doc = type === "QUOTE" ? await ctx.resolveDocument(org.id, document) : await ctx.resolveDeliveryNote(org.id, document);

        if (action === "ARCHIVE" || action === "UNARCHIVE") {
          await setArchived(org.id, type, doc.id, action === "ARCHIVE", MCP_ACTOR);
          return ctx.ok(`Status gesetzt: ${action}.`);
        }

        if (type === "QUOTE") {
          if (action !== "MARK_SENT" && action !== "MARK_ACCEPTED" && action !== "MARK_REJECTED" && action !== "CANCEL") {
            return ctx.fail(`${action} ist fuer QUOTE nicht gueltig.`);
          }
          const target = { MARK_SENT: "SENT", MARK_ACCEPTED: "ACCEPTED", MARK_REJECTED: "REJECTED", CANCEL: "CANCELLED" } as const;
          const updated = await setQuoteStatus(org.id, doc.id, target[action], { actor: MCP_ACTOR, note });
          return ctx.ok(`Status gesetzt: ${updated.status}.`);
        }

        if (action !== "MARK_CREATED" && action !== "MARK_SENT" && action !== "MARK_DELIVERED" && action !== "CANCEL") {
          return ctx.fail(`${action} ist fuer DELIVERY_NOTE nicht gueltig.`);
        }
        const target = { MARK_CREATED: "CREATED", MARK_SENT: "SENT", MARK_DELIVERED: "DELIVERED", CANCEL: "CANCELLED" } as const;
        const updated = await setDeliveryNoteStatus(org.id, doc.id, target[action], { actor: MCP_ACTOR, note });
        return ctx.ok(`Status gesetzt: ${updated.status}${updated.number ? ` (Nummer ${updated.number})` : ""}.`);
      } catch (e) {
        if (e instanceof StatusTransitionError || e instanceof OverDeliveryError) return ctx.fail(e.message);
        if (e instanceof ToolError) return ctx.fail(e.message);
        return ctx.failUnknown(e);
      }
    },
  );

  // ── duplicate_document ────────────────────────────────────────────────────────
  server.registerTool(
    "duplicate_document",
    {
      title: "Beleg duplizieren",
      description: "Dupliziert ein Angebot/AB/Proforma (QUOTE), einen Lieferschein (DELIVERY_NOTE) oder eine Rechnung (INVOICE) als neuen Entwurf.",
      inputSchema: {
        type: z.enum(["QUOTE", "DELIVERY_NOTE", "INVOICE"]),
        document: z.string().describe("Nummer oder ID der Quelle"),
      },
    },
    async ({ type, document }): Promise<Result> => {
      try {
        const org = await ctx.requireOrg();
        const src: DuplicatableType = type;
        const doc =
          type === "QUOTE"
            ? await ctx.resolveDocument(org.id, document)
            : type === "INVOICE"
              ? await ctx.resolveInvoice(org.id, document)
              : await ctx.resolveDeliveryNote(org.id, document);
        const copy = await duplicateDocument(org.id, src, doc.id, MCP_ACTOR);
        return ctx.ok(`Dupliziert als neuer Entwurf: ${copy.type} ${copy.id}.`);
      } catch (e) {
        if (e instanceof ToolError) return ctx.fail(e.message);
        return ctx.failUnknown(e);
      }
    },
  );

  // ── create_share_link ─────────────────────────────────────────────────────────
  server.registerTool(
    "create_share_link",
    {
      title: "Angebots-Annahmelink erzeugen",
      description:
        "Erzeugt einen oeffentlichen Annahme-Link (ohne Login) fuer ein Angebot (kind=ANGEBOT, Status DRAFT/SENT/EXPIRED). Der Kunde kann darueber das Angebot ansehen, als PDF herunterladen und annehmen/ablehnen. expiresInDays ueberschreibt die Standard-Gueltigkeitsdauer aus den Dokument-Einstellungen.",
      inputSchema: {
        documentId: z.string().describe("Nummer oder ID des Angebots"),
        expiresInDays: z.number().int().min(1).max(365).optional(),
      },
    },
    async ({ documentId, expiresInDays }): Promise<Result> => {
      try {
        const org = await ctx.requireOrg();
        const doc = await ctx.resolveDocument(org.id, documentId);
        const { link, token } = await createShareLink(org.id, doc.id, { expiresInDays }, { actor: MCP_ACTOR });
        const baseUrl = appBaseUrlFromEnv();
        const url = baseUrl ? `${baseUrl}/angebot/${token}` : `(APP_BASE_URL nicht gesetzt) /angebot/${token}`;
        return ctx.ok(`Annahme-Link erzeugt fuer ${doc.number ?? doc.id} · gueltig bis ${link.expiresAt.toISOString().slice(0, 10)} · ${url}`);
      } catch (e) {
        if (e instanceof ShareLinkError) return ctx.fail(e.message);
        if (e instanceof SecretsUnavailableError) return ctx.fail(e.message);
        if (e instanceof ToolError) return ctx.fail(e.message);
        return ctx.failUnknown(e);
      }
    },
  );

  // ── revoke_share_link ─────────────────────────────────────────────────────────
  server.registerTool(
    "revoke_share_link",
    {
      title: "Angebots-Annahmelink widerrufen",
      description: "Widerruft einen Angebots-Annahmelink (linkId). Der Link liefert danach 404, eine Entscheidung ist nicht mehr moeglich.",
      inputSchema: {
        linkId: z.string(),
      },
    },
    async ({ linkId }): Promise<Result> => {
      try {
        const org = await ctx.requireOrg();
        await revokeShareLink(org.id, linkId, { actor: MCP_ACTOR });
        return ctx.ok(`Link ${linkId} widerrufen.`);
      } catch (e) {
        if (e instanceof NotFoundError) return ctx.fail(e.message);
        if (e instanceof ToolError) return ctx.fail(e.message);
        return ctx.failUnknown(e);
      }
    },
  );

  // ── list_share_links ──────────────────────────────────────────────────────────
  server.registerTool(
    "list_share_links",
    {
      title: "Angebots-Annahmelinks auflisten",
      description:
        "Listet alle Annahme-Links eines Angebots mit Status/Aufrufen/Entscheidung — NIE den Klartext-Token (der ist ueber diesen Weg nicht abrufbar; siehe Betreiber-UI fuer 'Link anzeigen').",
      inputSchema: {
        documentId: z.string().describe("Nummer oder ID des Angebots"),
      },
    },
    async ({ documentId }): Promise<Result> => {
      try {
        const org = await ctx.requireOrg();
        const doc = await ctx.resolveDocument(org.id, documentId);
        const links = await listShareLinks(org.id, doc.id);
        if (links.length === 0) return ctx.ok(`Keine Annahme-Links fuer ${doc.number ?? doc.id}.`);
        const lines = links.map((l) => {
          const status = l.revokedAt
            ? "widerrufen"
            : l.decidedAt
              ? `entschieden (${l.decision})`
              : l.expiresAt.getTime() < Date.now()
                ? "abgelaufen"
                : "aktiv";
          return `• ${l.id} · ${status} · erzeugt ${l.createdAt.toISOString().slice(0, 10)} · laeuft ab ${l.expiresAt.toISOString().slice(0, 10)} · ${l.viewCount} Aufruf(e)`;
        });
        return ctx.ok(lines.join("\n"));
      } catch (e) {
        if (e instanceof ToolError) return ctx.fail(e.message);
        return ctx.failUnknown(e);
      }
    },
  );

  // ── take_over_last_document ────────────────────────────────────────────────────
  server.registerTool(
    "take_over_last_document",
    {
      title: "Letztes Dokument uebernehmen",
      description:
        "Findet den letzten festgeschriebenen/versendeten Beleg eines Kunden (INVOICE/QUOTE/ORDER_CONFIRMATION, Entwuerfe ignoriert) und liefert ein rein lesendes Vorbelegungs-Objekt (§32) — legt selbst NICHTS an. internalNotes wird nie uebernommen.",
      inputSchema: {
        customer: z.string().describe("Kundenname oder -ID"),
        kind: z.enum(["INVOICE", "QUOTE", "ORDER_CONFIRMATION"]).describe("Belegart des zu suchenden letzten Belegs"),
        lines: z.boolean().default(true).describe("Positionen uebernehmen"),
        texts: z.boolean().default(true).describe("Kopf-/Fusstext uebernehmen"),
        terms: z.boolean().default(true).describe("Zahlungs-/Lieferbedingungen uebernehmen"),
        prices: z.boolean().default(true).describe("Preise/Rabatte uebernehmen (nur zusammen mit Positionen sinnvoll)"),
      },
    },
    async ({ customer, kind, lines, texts, terms, prices }): Promise<Result> => {
      try {
        const org = await ctx.requireOrg();
        const c = await ctx.resolveCustomer(org.id, customer);
        const last = await findLastDocumentForCustomer(org.id, c.id, kind as TakeOverDocumentKind);
        if (!last) return ctx.ok(`Kein festgeschriebener/versendeter Beleg des Typs ${kind} fuer "${c.name}" gefunden.`);
        const prefill = await buildTakeOverPrefill(org.id, last.id, {
          lines: lines ?? true,
          texts: texts ?? true,
          terms: terms ?? true,
          prices: prices ?? true,
        });
        return ctx.ok(JSON.stringify({ source: last, prefill }, null, 2));
      } catch (e) {
        if (e instanceof NotFoundError) return ctx.fail(e.message);
        if (e instanceof ToolError) return ctx.fail(e.message);
        return ctx.failUnknown(e);
      }
    },
  );
}
