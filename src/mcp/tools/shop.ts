// ── Onlineshops (nur lesend) ─────────────────────────────────────────────────────
// Dieselben Domainfunktionen und Ergebnisobjekte wie /api/v1/Shop und /api/v1/ShopOrder. Verbinden, Einstellen, Abrufen
// und Entscheiden gibt es nur in der Oberfläche.
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

import { readShopDetail, serializeShop, serializeShopOrder } from "@/api/serializers/shop";
import { NotFoundError } from "@/domain/errors";
import { getShopOrder, listShopOrders, listShops, shopOrderQuerySchema } from "@/domain/shop/read";
import type { McpToolsContext, Result } from "./context";

export function registerShopTools(server: McpServer, ctx: McpToolsContext): void {
  const answer = async (run: (orgId: string) => Promise<unknown>): Promise<Result> => {
    try {
      const org = await ctx.requireOrg();
      return ctx.ok(JSON.stringify(await run(org.id), null, 2));
    } catch (e) {
      if (e instanceof z.ZodError) return ctx.fail(`Ungültige Eingabe: ${e.issues.map((i) => i.message).join("; ")}`);
      if (e instanceof NotFoundError) return ctx.fail(e.message);
      return ctx.failUnknown(e);
    }
  };
  const idShape = { id: z.string().min(1).max(64) };

  server.registerTool(
    "list_shops",
    { title: "Onlineshops auflisten", description: "Listet die verbundenen Onlineshops (WooCommerce, Shopify, Shopware 6, Amazon per Datei) mit Einstellungen und Stand des letzten Abrufs. Zugangsdaten werden nie ausgegeben. Nur lesend.", inputSchema: {} },
    () => answer(async (orgId) => (await listShops(orgId)).map(serializeShop)),
  );

  server.registerTool(
    "get_shop",
    { title: "Onlineshop lesen", description: "Liefert einen Onlineshop mit den letzten 10 Abrufen (runs, Fehler im Klartext) und den Gebühren der Zahlungsdienste laut Shop je Monat (fees; nur Hinweis, nicht gebucht). Nur lesend.", inputSchema: idShape },
    (args) => answer((orgId) => readShopDetail(orgId, args.id)),
  );

  server.registerTool(
    "list_shop_orders",
    {
      title: "Bestellungen aus Onlineshops auflisten",
      description:
        "Listet Bestellungen, neueste zuerst, mit Stand (state), Grund (problem), Rechnung oder Einnahme und Erstattungen. status: all | review (wartet auf eine Entscheidung) | open | done | ignored. q sucht in Bestellnummer, Käufer, Kennung der Zahlung und Betrag. shopId grenzt auf einen Shop ein. Nur lesend; entschieden wird in der Oberfläche unter /shops.",
      inputSchema: shopOrderQuerySchema.shape,
    },
    (args) =>
      answer(async (orgId) => {
        const r = await listShopOrders(orgId, args);
        return { data: r.rows.map(serializeShopOrder), total: r.total, limit: r.limit, offset: r.offset };
      }),
  );

  server.registerTool(
    "get_shop_order",
    { title: "Bestellung aus einem Onlineshop lesen", description: "Liefert eine Bestellung mit Beträgen, Zahlungsart, Stand, Grund, Rechnung oder Einnahme und Erstattungen. Nur lesend.", inputSchema: idShape },
    (args) => answer(async (orgId) => serializeShopOrder(await getShopOrder(orgId, args.id))),
  );
}
