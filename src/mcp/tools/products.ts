// ── Produkte/Leistungen ───────────────────────────────────────────────────────
// Task 1 (Phase 9): Move aus server.ts + Paritaets-Fix (upsert_product nutzt jetzt
// productSchema wie saveProduct/createProductInline, statt eines eigenen inline-Zod-
// Objekts ohne "differential"/§25a-Unterstuetzung — sonst Drift, Lastenheft §55) +
// neue Tools update_product/archive_product (Domain: archiveProduct aus
// src/domain/product/archive.ts, analog zu Kunden).
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

import { dbInternal } from "@/lib/db";
import { fromMilli, toMilli } from "@/lib/editor/parse";
import { formatCents } from "@/lib/money";
import { unitLabel } from "@/lib/units";
import { NotFoundError, ValidationError } from "@/domain/errors";
import { bookStock } from "@/domain/stock/book";
import { trackedTotals } from "@/domain/stock/levels";
import type { Product } from "@/generated/prisma/client";
import { archiveProduct } from "@/domain/product/archive";
import { listProductsApi } from "@/domain/product/list";
import { syncToolShape } from "./sync-shape";
import { categoryForRate, createProduct, updateProduct } from "@/domain/product/save";
import { TaxRateNotAllowedError } from "@/domain/settings/tax-rates";
import { productSchema, TaxRate } from "@/schemas";
import { partialInputShape } from "@/schemas/partial-input";
import { ToolError, type McpToolsContext, type Result } from "./context";
import { MCP_ACTOR } from "../actor";

async function resolveProduct(orgId: string, ref: string) {
  const byId = await dbInternal.product.findFirst({ where: { id: ref, orgId } });
  if (byId) return byId;
  const all = await dbInternal.product.findMany({ where: { orgId, isArchived: false } });
  const lower = ref.trim().toLowerCase();
  const exact = all.filter((p) => p.name.toLowerCase() === lower);
  if (exact.length === 1) return exact[0];
  const contains = all.filter((p) => p.name.toLowerCase().includes(lower));
  if (contains.length === 1) return contains[0];
  if (contains.length > 1)
    throw new ToolError(`Mehrere Produkte passen zu "${ref}": ${contains.map((p) => p.name).join(", ")}. Bitte präzisieren.`);
  throw new ToolError(`Kein Produkt "${ref}" gefunden.`);
}

/** Listenzeilen; `stock` (Menge in der Einheit des Artikels) nur bei Artikeln mit Bestandsfuehrung. */
async function toRows(orgId: string, rows: Product[]) {
  const totals = await trackedTotals(orgId, rows);
  return rows.map((p) => ({
    id: p.id,
    name: p.name,
    unit: p.unit,
    netPrice: formatCents(p.netPriceCents),
    priceIncludesTax: p.priceIncludesTax,
    taxRate: p.taxRate,
    differential: p.differential,
    ...(totals.has(p.id) ? { stock: fromMilli(totals.get(p.id) ?? 0) } : {}),
  }));
}

export function registerProductTools(server: McpServer, ctx: McpToolsContext): void {
  // ── list_products ────────────────────────────────────────────────────────────
  server.registerTool(
    "list_products",
    {
      title: "Produkte/Leistungen auflisten",
      description:
        "Listet den Katalog der gespeicherten Produkte/Leistungen. Abgleich: mit updatedSince (ISO 8601 mit Zone) kommen geänderte Produkte aufsteigend nach updatedAt; nextCursor als cursor für die Folgeseite (limit 1-200, includeArchived).",
      inputSchema: { query: z.string().optional(), ...syncToolShape, includeArchived: z.boolean().optional() },
    },
    async ({ query, updatedSince, cursor, limit, includeArchived }): Promise<Result> => {
      // Testbarkeit-/Korrektheits-Fix (Task 2): fehlte bisher orgId im where — listete
      // Produkte ueber ALLE Organisationen hinweg statt nur der aktiven (anders als jedes
      // andere Produkt-Tool in dieser Datei, die alle ueber ctx.requireOrg()+orgId scopen).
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
          const result = await listProductsApi(org.id, { updatedSince, cursor, limit, includeArchived, ...(query ? { search: query } : {}) });
          return ctx.ok(
            JSON.stringify(
              {
                total: result.total,
                nextCursor: result.nextCursor ?? null,
                rows: await toRows(org.id, result.rows),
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
      const all = await dbInternal.product.findMany({ where: { orgId: org.id, isArchived: false }, orderBy: { name: "asc" } });
      const filtered = query ? all.filter((p) => p.name.toLowerCase().includes(query.toLowerCase())) : all;
      return ctx.ok(
        JSON.stringify(
          await toRows(org.id, filtered),
          null,
          2,
        ),
      );
    },
  );

  // ── upsert_product ───────────────────────────────────────────────────────────
  server.registerTool(
    "upsert_product",
    {
      title: "Produkt/Leistung speichern",
      description: "Speichert eine wiederkehrende Leistung/ein Produkt im Katalog (Match per exaktem Namen; dabei bleiben nicht angegebene Felder unverändert). Ohne Angabe gilt bei der Anlage: 19 %, Einheit C62, keine Differenzbesteuerung. ossCategory (NONE | GOODS_DISTANCE | ELECTRONIC_SERVICE) steuert die Zählung in der OSS-Schwelle (Modus BY_PRODUCT).",
      // Fix-Welle Punkt 8: Feldliste aus productSchema komponiert statt handgepflegtem
      // inline-Zod (analog update_product) — sonst driften upsert_product und productSchema
      // auseinander. netPriceCents/taxRate/taxCategory bleiben ausgenommen: der MCP-
      // Aufrufer uebergibt netPriceEuro (Euro statt Cent) und taxRatePercent (leitet
      // taxCategory ab). Lookup-Feld "name" bleibt ueber productSchema (min(1)) Pflicht.
      inputSchema: {
        // Ohne Defaults, sonst setzte jede Aktualisierung Einheit und Differenzbesteuerung zurueck.
        ...partialInputShape(productSchema.omit({ netPriceCents: true, taxRate: true, taxCategory: true })),
        name: productSchema.shape.name,
        netPriceEuro: z.number().describe("Preis in Euro, z. B. 95 oder 95.50: netto, mit priceIncludesTax der Endpreis. Ohne priceIncludesTax gilt bei der Anlage die Voreinstellung (Kleinunternehmer: Endpreis), beim Aktualisieren die gespeicherte Preisart"),
        taxRatePercent: TaxRate.optional(),
      },
    },
    async (args): Promise<Result> => {
      try {
        const org = await ctx.requireOrg();
        const { netPriceEuro, taxRatePercent, ...rest } = args;
        // taxRatePercent separat gegen dieselbe TaxRate-Union geprueft, mit der auch
        // productSchema.taxRate validiert (die Tools rufen den Handler in Tests direkt
        // auf, ohne die SDK-Dispatch-Validierung des inputSchema — die Laufzeitpruefung
        // muss also im Handler selbst stattfinden, nicht nur in der inputSchema-
        // Deklaration). Anlage/Aenderung selbst laeuft ueber
        // src/domain/product/save.ts (Fix-Runde 1, Koordinator-Ruling a, 2026-09-04) —
        // kein eigenes Feld-Mapping/Prisma-Write mehr hier.
        const taxRate = TaxRate.optional().parse(taxRatePercent);
        const existing = (await dbInternal.product.findMany({ where: { orgId: org.id, isArchived: false } })).find(
          (p) => p.name.toLowerCase() === (rest.name ?? "").toLowerCase(),
        );
        const payload = {
          ...rest,
          netPriceCents: ctx.euroToCents(netPriceEuro),
          ...(taxRate === undefined ? {} : { taxRate, taxCategory: categoryForRate(taxRate, existing?.taxCategory) }),
        };
        const product = existing ? await updateProduct(org.id, existing.id, payload, MCP_ACTOR) : await createProduct(org.id, payload, MCP_ACTOR);
        return ctx.ok(`Produkt ${existing ? "aktualisiert" : "gespeichert"}: ${product.name} — ${formatCents(product.netPriceCents)} / ${product.unit}.`);
      } catch (e) {
        if (e instanceof z.ZodError) return ctx.fail(`Validierung fehlgeschlagen: ${e.issues.map((i) => i.message).join("; ")}`);
        // Fix 2 (Re-Review Phase 12c): sonst unter failUnknown ("Unerwarteter Fehler")
        // gefallen — dieselbe lesbare Meldung wie im Editor/UI (assertAllowedTaxRates,
        // domain/settings/tax-rates.ts).
        if (e instanceof TaxRateNotAllowedError) return ctx.fail(e.message);
        return ctx.failUnknown(e);
      }
    },
  );

  // ── update_product ───────────────────────────────────────────────────────────
  // Fix-Runde 1 (Koordinator, Task 1): Feldliste jetzt aus productSchema
  // komponiert statt handgepflegtem inline-Zod (analog update_customer) — sonst driften
  // die Felder auseinander. netPriceCents/taxRate/taxCategory bleiben ausgenommen: der
  // MCP-Aufrufer uebergibt netPriceEuro (Euro statt Cent) und taxRatePercent (leitet
  // taxCategory ab), wie bei upsert_product.
  server.registerTool(
    "update_product",
    {
      title: "Produkt/Leistung bearbeiten (per ID/Name)",
      description:
        "Aktualisiert ein bestehendes Produkt gezielt per ID oder Name (anders als upsert_product KEIN Anlegen). Nicht angegebene Felder bleiben unverändert.",
      inputSchema: {
        product: z.string().describe("Produkt-ID oder -Name"),
        ...partialInputShape(productSchema.omit({ netPriceCents: true, taxRate: true, taxCategory: true })),
        netPriceEuro: z.number().optional().describe("Preis in Euro; ohne priceIncludesTax bleibt die gespeicherte Preisart (netto oder Endpreis)"),
        taxRatePercent: TaxRate.optional(),
      },
    },
    async (args): Promise<Result> => {
      try {
        const org = await ctx.requireOrg();
        const existing = await resolveProduct(org.id, args.product);
        const { product: _productRef, netPriceEuro, taxRatePercent, ...rest } = args;
        void _productRef;
        // Fix-Runde 1 (Koordinator-Ruling a, 2026-09-04): PATCH-Anwendung laeuft jetzt
        // ueber src/domain/product/save.ts#updateProduct (nur die im Payload
        // vorhandenen Schluessel werden geschrieben) statt eines eigenen Patch-Baus hier.
        const payload: Record<string, unknown> = { ...rest };
        if (netPriceEuro !== undefined) payload.netPriceCents = ctx.euroToCents(netPriceEuro);
        if (taxRatePercent !== undefined) {
          payload.taxRate = taxRatePercent;
          payload.taxCategory = categoryForRate(taxRatePercent, existing.taxCategory);
        }
        const product = await updateProduct(org.id, existing.id, payload, MCP_ACTOR);
        return ctx.ok(`Produkt aktualisiert: ${product.name} — ${formatCents(product.netPriceCents)} / ${product.unit}.`);
      } catch (e) {
        if (e instanceof z.ZodError) return ctx.fail(`Validierung fehlgeschlagen: ${e.issues.map((i) => i.message).join("; ")}`);
        if (e instanceof TaxRateNotAllowedError) return ctx.fail(e.message);
        if (e instanceof ToolError) return ctx.fail(e.message);
        return ctx.failUnknown(e);
      }
    },
  );

  // ── book_stock ───────────────────────────────────────────────────────────────
  server.registerTool(
    "book_stock",
    {
      title: "Lagerbestand buchen",
      description:
        "Bucht für einen Artikel mit Lagerbestand (trackStock) einen Zugang, einen Abgang oder das Ergebnis einer Zählung am Standard-Lagerort. Verkäufe bucht das Festschreiben der Rechnung von selbst, sie gehören nicht hierher.",
      inputSchema: {
        product: z.string().describe("Produkt-ID oder -Name"),
        type: z.enum(["RECEIPT", "ISSUE", "COUNT"]).describe("RECEIPT = Zugang, ISSUE = Abgang, COUNT = gezählter Bestand"),
        quantity: z.number().describe("Menge in der Einheit des Artikels, höchstens 3 Nachkommastellen, z. B. 12 oder 2.5"),
        note: z.string().optional(),
        requestKey: z.string().optional().describe("Eigener Schlüssel (mindestens 8 Zeichen): derselbe Schlüssel bucht nur einmal"),
      },
    },
    async ({ product, quantity, ...rest }): Promise<Result> => {
      try {
        const org = await ctx.requireOrg();
        const existing = await resolveProduct(org.id, product);
        const quantityMilli = toMilli(String(quantity));
        if (quantityMilli === null || Math.abs(quantity * 1000 - quantityMilli) > 1e-6) return ctx.fail("Validierung fehlgeschlagen: quantity hat höchstens 3 Nachkommastellen.");
        const res = await bookStock(org.id, existing.id, { ...rest, quantityMilli }, { actor: "mcp" });
        return ctx.ok(`${res.booked ? "Gebucht" : "Nichts zu buchen"}: ${existing.name}, Bestand ${fromMilli(res.totalMilli)} ${unitLabel(existing.unit)}.`);
      } catch (e) {
        if (e instanceof z.ZodError) return ctx.fail(`Validierung fehlgeschlagen: ${e.issues.map((i) => i.message).join("; ")}`);
        if (e instanceof ToolError || e instanceof ValidationError || e instanceof NotFoundError) return ctx.fail(e.message);
        return ctx.failUnknown(e);
      }
    },
  );

  // ── archive_product ──────────────────────────────────────────────────────────
  server.registerTool(
    "archive_product",
    {
      title: "Produkt archivieren",
      description: "Archiviert ein Produkt (verschwindet aus list_products/dem Katalog-Picker, bleibt aber in bestehenden Belegen als Snapshot erhalten).",
      inputSchema: { product: z.string().describe("Produkt-ID oder -Name") },
    },
    async ({ product }): Promise<Result> => {
      try {
        const org = await ctx.requireOrg();
        const existing = await resolveProduct(org.id, product);
        await archiveProduct(org.id, existing.id, MCP_ACTOR);
        return ctx.ok(`Produkt archiviert: ${existing.name}.`);
      } catch (e) {
        if (e instanceof ToolError) return ctx.fail(e.message);
        return ctx.failUnknown(e);
      }
    },
  );
}
