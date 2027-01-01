/** Jedes MCP-Werkzeug ist eingeordnet, und was ueber HTTP angeboten wird, folgt genau daraus. */
import { describe, expect, it } from "vitest";
import { rightsOf } from "@/lib/auth/areas";
import { catalogNames, toolEntry, type ToolKind } from "@/mcp/http/catalog";
import { listTools, mayUseTool, registeredToolNames } from "@/mcp/http/tools";
import { server } from "@/mcp/server";

const access = (kinds: ToolKind[], rights: Parameters<typeof mayUseTool>[0]["rights"] = null) => ({ kinds: new Set(kinds), rights });
const names = (...a: Parameters<typeof access>) => listTools(access(...a)).map((t) => t.name);

describe("Katalog der MCP-Werkzeuge", () => {
  it("kennt genau die registrierten Werkzeuge, im lokalen Server wie ueber HTTP", () => {
    const local = Object.keys((server as unknown as { _registeredTools: Record<string, unknown> })._registeredTools).sort();
    expect(registeredToolNames().sort()).toEqual(local);
    expect({ fehlt: local.filter((n) => !toolEntry(n)), zuViel: catalogNames().filter((n) => !local.includes(n)) }).toEqual({ fehlt: [], zuViel: [] });
  });

  it("nennt Lesen, was liest: kein Werkzeug mit aenderndem Namen steht unter read", () => {
    const verbs = /^(create|update|upsert|delete|set|send|finalize|cancel|book|reverse|record|import|archive|revoke|rotate|run|apply|convert|accept|discard|close|confirm|undo|assign|add|remove|receive|retry|replay)_/;
    expect(names(["read"]).filter((n) => verbs.test(n))).toEqual([]);
  });

  it("bietet beim Lesen nichts Aenderndes und nie lokale Werkzeuge an", () => {
    const read = listTools(access(["read"]));
    expect(read.length).toBeGreaterThan(60);
    expect(read.every((t) => t.annotations.readOnlyHint && !t.annotations.destructiveHint)).toBe(true);
    const all = names(["read", "write", "final", "admin", "local"]);
    for (const n of ["export_invoice", "create_audit_export", "export_datev", "export_datev_journal", "export_incoming_invoices", "preview_layout_design"]) expect(all).not.toContain(n);
  });

  it("kennzeichnet Unwiderrufliches und haelt Einstellungen und Schluessel heraus", () => {
    const write = listTools(access(["read", "write"]));
    for (const n of ["finalize_invoice", "cancel_invoice", "send_email", "send_dunning", "send_by_post", "create_recurring", "close_accounting_period", "create_api_key", "upsert_webhook", "setup_company"]) {
      expect(write.map((t) => t.name)).not.toContain(n);
    }
    const final = listTools(access(["read", "write", "final"])).find((t) => t.name === "finalize_invoice")!;
    expect(final.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true });
    expect(final.description).toContain("nachfragen");
  });

  it("zeigt das sofortige Festschreiben beim Anlegen nur mit der Erlaubnis dafuer", () => {
    const props = (kinds: ToolKind[]) => Object.keys((listTools(access(kinds)).find((t) => t.name === "create_invoice")!.inputSchema.properties ?? {}) as object);
    expect(props(["read", "write"])).not.toContain("finalize");
    expect(props(["read", "write"])).toContain("customer");
    expect(props(["read", "write", "final"])).toContain("finalize");
  });

  it("begrenzt auf die Bereiche eines Schluessels", () => {
    const only = names(["read", "write"], rightsOf("NONE", { KUNDEN: "READ" }));
    expect(only).toContain("list_customers");
    expect(only).not.toContain("upsert_customer");
    expect(only).not.toContain("list_invoices");
    expect(only).not.toContain("get_status");
  });

  it("liefert gueltige Schemata in fester Reihenfolge", () => {
    const list = listTools(access(["read", "write", "final"]));
    expect(list.every((t) => t.inputSchema.type === "object")).toBe(true);
    expect(JSON.stringify(listTools(access(["read", "write", "final"])))).toBe(JSON.stringify(list));
  });
});
