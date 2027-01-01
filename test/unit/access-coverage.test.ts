/**
 * Jeder Eingang der Anwendung hat eine Rechte-Einstufung: Server-Aktionen, Seiten, Routen. Kommt einer ohne Eintrag dazu,
 * schlaegt dieser Test fehl (zur Laufzeit darf ihn bis dahin nur der Inhaber). Quelle ist der Quelltext selbst, nicht eine Liste.
 */
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { NextRequest } from "next/server";
import { describe, expect, it } from "vitest";
import { ACTION_ACCESS, actionAccess } from "@/lib/auth/access-actions";
import { routeScope, scopeOfAction } from "@/lib/auth/access-areas";
import { PAGE_ACCESS, ROUTE_ACCESS, routeAccess } from "@/lib/auth/access-routes";
import { proxy } from "@/proxy";

const ROOT = path.resolve(__dirname, "../..");
const HINT = "Bitte in src/lib/auth/access-actions.ts bzw. access-routes.ts einstufen (niedrigste passende Stufe).";

function walk(dir: string): string[] {
  return readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap((e) => {
    const rel = `${dir}/${e.name}`;
    if (e.isDirectory()) return rel === "src/generated" ? [] : walk(rel);
    return [rel];
  });
}

const files = walk("src");
const code = files.filter((f) => /\.(ts|tsx|js|jsx|mjs)$/.test(f));
const parse = (f: string) => ts.createSourceFile(f, readFileSync(path.join(ROOT, f), "utf8"), ts.ScriptTarget.Latest, true, f.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);

const directiveOf = (statements: ts.NodeArray<ts.Statement>): string[] => {
  const out: string[] = [];
  for (const s of statements) {
    if (!ts.isExpressionStatement(s) || !ts.isStringLiteral(s.expression)) break;
    out.push(s.expression.text);
  }
  return out;
};

const isExported = (n: ts.Node): boolean => ts.canHaveModifiers(n) && (ts.getModifiers(n) ?? []).some((m) => m.kind === ts.SyntaxKind.ExportKeyword);

/** Alle Laufzeit-Exporte; Weiterreichungen (`export { x } from`, `export *`, `export default`) unter eigenem Namen, damit sie auffallen. */
function runtimeExports(sf: ts.SourceFile): string[] {
  const names: string[] = [];
  for (const s of sf.statements) {
    if (ts.isFunctionDeclaration(s) && isExported(s)) names.push((ts.getModifiers(s) ?? []).some((m) => m.kind === ts.SyntaxKind.DefaultKeyword) ? "default" : s.name!.text);
    else if (ts.isVariableStatement(s) && isExported(s)) for (const d of s.declarationList.declarations) names.push(d.name.getText(sf));
    else if (ts.isExportAssignment(s)) names.push("default");
    else if (ts.isExportDeclaration(s) && !s.isTypeOnly) {
      if (s.exportClause && ts.isNamedExports(s.exportClause)) names.push(...s.exportClause.elements.filter((e) => !e.isTypeOnly).map((e) => e.name.text));
      else names.push("*");
    }
  }
  return names;
}

/** Ruft die Funktion (auch ueber Hilfsfunktionen derselben Datei) die Anmeldepruefung auf? */
function callsGuard(sf: ts.SourceFile, name: string): boolean {
  const bodies = new Map<string, ts.Node>();
  for (const s of sf.statements) {
    if (ts.isFunctionDeclaration(s) && s.name) bodies.set(s.name.text, s);
    if (ts.isVariableStatement(s)) for (const d of s.declarationList.declarations) if (d.initializer) bodies.set(d.name.getText(sf), d.initializer);
  }
  const seen = new Set<string>();
  const visit = (fn: string): boolean => {
    if (fn === "requireActionOrg" || fn === "requireSessionActor") return true;
    const body = bodies.get(fn);
    if (!body || seen.has(fn)) return false;
    seen.add(fn);
    let found = false;
    const scan = (n: ts.Node): void => {
      if (found) return;
      // Auch uebergebene Hilfsfunktionen zaehlen: run(() => ...), context(id).
      if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && visit(n.expression.text)) found = true;
      else ts.forEachChild(n, scan);
    };
    scan(body);
    return found;
  };
  return visit(name);
}

/**
 * Stufen, mit denen die Aktion (auch ueber Hilfsfunktionen derselben Datei) die Anmeldepruefung aufruft. Reicht ein Helfer
 * seinen Parameter weiter, zaehlt das Argument des Aufrufers, sonst der Vorgabewert.
 */
function guardLevels(sf: ts.SourceFile, name: string): Set<string> {
  const fns = new Map<string, ts.FunctionLikeDeclaration>();
  for (const s of sf.statements) {
    if (ts.isFunctionDeclaration(s) && s.name) fns.set(s.name.text, s);
    if (ts.isVariableStatement(s)) for (const d of s.declarationList.declarations) if (d.initializer && (ts.isArrowFunction(d.initializer) || ts.isFunctionExpression(d.initializer))) fns.set(d.name.getText(sf), d.initializer);
  }
  const out = new Set<string>();
  const seen = new Set<string>();
  const visit = (fn: string, args: readonly string[]): void => {
    const node = fns.get(fn);
    const key = `${fn}(${args.join()})`;
    if (!node || seen.has(key)) return;
    seen.add(key);
    const env = new Map(node.parameters.map((p, i) => [p.name.getText(sf), args[i] ?? (p.initializer && ts.isStringLiteral(p.initializer) ? p.initializer.text : "?")]));
    const value = (a: ts.Expression | undefined): string => (!a ? "work" : ts.isStringLiteral(a) ? a.text : ((ts.isIdentifier(a) && env.get(a.text)) || "?"));
    const scan = (n: ts.Node): void => {
      if (ts.isCallExpression(n) && ts.isIdentifier(n.expression)) {
        const callee = n.expression.text;
        if (callee === "requireActionOrg" || callee === "requireSessionActor") out.add(value(n.arguments[0]));
        else visit(callee, n.arguments.map((a) => value(a)));
      }
      ts.forEachChild(n, scan);
    };
    ts.forEachChild(node, scan);
  };
  visit(name, []);
  return out;
}

const serverFiles = code.map((f) => ({ f, sf: parse(f) })).filter(({ sf }) => directiveOf(sf.statements).includes("use server"));

describe("Server-Aktionen", () => {
  it("jede exportierte Aktion ist eingestuft, kein Eintrag ist veraltet", () => {
    const found = serverFiles.flatMap(({ f, sf }) => runtimeExports(sf).map((n) => `${f}#${n}`)).sort();
    const listed = Object.entries(ACTION_ACCESS).flatMap(([f, names]) => Object.keys(names).map((n) => `${f}#${n}`)).sort();
    expect(found.length).toBeGreaterThan(150);
    expect(found.filter((x) => !listed.includes(x)), HINT).toEqual([]);
    expect(listed.filter((x) => !found.includes(x)), "Eintrag ohne Aktion").toEqual([]);
  });

  it('es gibt keine Aktionen im Funktionsrumpf (inline "use server"): sie haetten keinen festen Namen', () => {
    const inline: string[] = [];
    for (const f of code) {
      const text = readFileSync(path.join(ROOT, f), "utf8");
      if (!/["']use server["']/.test(text)) continue;
      const scan = (n: ts.Node): void => {
        if (ts.isBlock(n) && directiveOf(n.statements).includes("use server")) inline.push(f);
        ts.forEachChild(n, scan);
      };
      ts.forEachChild(parse(f), scan);
    }
    expect(inline).toEqual([]);
  });

  it("jede nicht oeffentliche Aktion prueft Anmeldung und Rolle auch selbst", () => {
    const missing = serverFiles.flatMap(({ f, sf }) => runtimeExports(sf).filter((n) => actionAccess({ file: f, name: n }) !== "public" && !callsGuard(sf, n)).map((n) => `${f}#${n}`));
    expect(missing, "requireActionOrg() oder requireSessionActor() fehlt").toEqual([]);
  });

  it("jede Aktion nennt der Anmeldepruefung ihre eigene Stufe", () => {
    const wrong = serverFiles.flatMap(({ f, sf }) =>
      runtimeExports(sf).flatMap((n) => {
        const access = actionAccess({ file: f, name: n });
        const levels = [...guardLevels(sf, n)];
        return access === "public" || (levels.length > 0 && levels.every((l) => l === access)) ? [] : [`${f}#${n}: Liste ${access}, Aktion ${levels.join("+") || "keine"}`];
      }),
    );
    expect(wrong, 'Inhaber-Aktionen: requireActionOrg("owner") bzw. requireSessionActor("owner")').toEqual([]);
  });

  it("ohne Anmeldung laufen nur die Entscheidung zum Angebot und die Postleitzahl im Kundenportal", () => {
    const open = Object.entries(ACTION_ACCESS).flatMap(([f, names]) => Object.entries(names).filter(([, a]) => a === "public").map(([n]) => `${f}#${n}`));
    expect(open.sort()).toEqual([
      "src/app/angebot/[token]/actions.ts#decideOfferAction",
      "src/app/portal/[token]/actions.ts#decidePortalOfferAction",
      "src/app/portal/[token]/actions.ts#enterPostalCodeAction",
    ]);
  });

  it("reine Leser duerfen nur die beiden Zaehler im Menue abrufen", () => {
    const readable = Object.values(ACTION_ACCESS).flatMap((names) => Object.entries(names).filter(([, a]) => a === "read" || a === "self").map(([n]) => n));
    expect(readable.sort()).toEqual(["loadClarifyCountAction", "loadMissingReceiptsCountAction"]);
  });

  it("unbekannt heisst nur Inhaber", () => {
    expect(actionAccess(null)).toBe("owner");
    expect(actionAccess({ file: "src/app/actions/neu.ts", name: "neuAction" })).toBe("owner");
    expect(actionAccess({ file: "src/app/actions/invoices.ts", name: "neuAction" })).toBe("owner");
    expect(actionAccess({ file: "constructor", name: "name" })).toBe("owner");
    expect(actionAccess({ file: "src/app/actions/invoices.ts", name: "toString" })).toBe("owner");
  });
});

const toPath = (file: string): string => "/" + path.posix.dirname(file.slice("src/app/".length)).split("/").filter((s) => s !== "." && !/^\(.*\)$/.test(s) && !s.startsWith("@")).join("/");
const appFiles = files.filter((f) => f.startsWith("src/app/"));
const pages = appFiles.filter((f) => /\/page\.(tsx|ts|jsx|js|mdx)$/.test(f));
const routes = appFiles.filter((f) => /\/route\.(ts|js|tsx|jsx)$/.test(f));
const METHODS = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"];

describe("Seiten und Routen", () => {
  it("jede Seite ist eingestuft, kein Eintrag ist veraltet", () => {
    expect(pages.length).toBeGreaterThan(90);
    expect(pages.map(toPath).filter((p) => !(p in PAGE_ACCESS)), HINT).toEqual([]);
    expect(Object.keys(PAGE_ACCESS).filter((p) => !pages.map(toPath).includes(p)), "Eintrag ohne Seite").toEqual([]);
  });

  it("jede Methode jeder Route ist eingestuft (ausser /api/v1), kein Eintrag ist veraltet", () => {
    const found = routes
      .filter((f) => !f.startsWith("src/app/api/v1/"))
      .flatMap((f) => runtimeExports(parse(f)).filter((n) => METHODS.includes(n) || n === "*").map((m) => `${m} ${toPath(f)}`))
      .sort();
    const listed = Object.entries(ROUTE_ACCESS).flatMap(([p, m]) => Object.keys(m).map((k) => `${k} ${p}`));
    expect(found.length).toBeGreaterThan(150);
    expect(found.filter((x) => !listed.includes(x)), HINT).toEqual([]);
    expect(listed.filter((x) => !found.includes(x) && x !== "GET /manifest.webmanifest"), "Eintrag ohne Route").toEqual([]);
  });

  it("es gibt keine weiteren Eingaenge: kein pages-Ordner, keine neuen Metadaten-Routen", () => {
    expect(files.filter((f) => f.startsWith("src/pages/"))).toEqual([]);
    const meta = appFiles.filter((f) => /\/(sitemap|robots|manifest|icon\d*|apple-icon\d*|opengraph-image|twitter-image|favicon)\.\w+$/.test(f)).sort();
    expect(meta).toEqual(["src/app/favicon.ico", "src/app/manifest.ts"]);
  });

  it("oeffentlich eingestuft = ohne Sitzung vom Proxy durchgelassen, und umgekehrt", async () => {
    const fill = (p: string) => p.replace(/\[\.\.\.\w+\]/g, "x").replace(/\[\w+\]/g, "x");
    const all = [...Object.entries(PAGE_ACCESS).map(([p, a]) => ({ p, m: "GET", a })), ...Object.entries(ROUTE_ACCESS).flatMap(([p, ms]) => Object.entries(ms).map(([m, a]) => ({ p, m, a })))];
    const wrong: string[] = [];
    for (const { p, m, a } of all) {
      const res = await proxy(new NextRequest(`http://localhost${fill(p)}`, { method: m, headers: { "sec-fetch-site": "same-origin", host: "localhost" } }));
      const passed = res.headers.get("x-middleware-next") === "1";
      // "/" ist fuer alle da und zeigt nur Angemeldeten Daten.
      if (p !== "/" && passed !== (a === "public")) wrong.push(`${m} ${p}: ${a}, durchgelassen ${passed}`);
    }
    expect(wrong).toEqual([]);
  });

  it("Lesestufe nur fuer GET; schreibende GET-Routen und Zugangsdaten sind hoeher eingestuft", () => {
    const readWrites = Object.entries(ROUTE_ACCESS).flatMap(([p, ms]) => Object.entries(ms).filter(([m, a]) => m !== "GET" && a === "read").map(([m]) => `${m} ${p}`));
    expect(readWrites).toEqual([]);
    expect(routeAccess("GET", "/api/plugins/oauth/callback")).toBe("owner");
    expect(routeAccess("GET", "/einstellungen/plugins/tesla/erweiterung")).toBe("owner");
    expect(routeAccess("GET", "/api/documents/x/share-links/y/token")).toBe("work");
    expect(routeAccess("GET", "/api/emails/x")).toBe("work");
  });

  it("unbekannter Pfad, unbekannte Methode und kodierte Pfade", () => {
    expect(routeAccess("GET", "/gibt/es/nicht")).toBe("owner");
    expect(routeAccess("DELETE", "/api/invoices")).toBe("owner");
    expect(routeAccess("POST", "/rechnungen")).toBe("owner");
    expect(routeAccess("GET", "/rechnungen/neu")).toBe("work");
    expect(routeAccess("GET", "/rechnungen/%6Eeu")).toBe("work");
    expect(routeAccess("GET", "/rechnungen/cabc")).toBe("read");
    expect(routeAccess("HEAD", "/rechnungen/cabc")).toBe("read");
    expect(routeAccess("GET", "/rechnungen/%zz")).toBe("read");
    expect(routeAccess("GET", "/einstellungen/benutzer/")).toBe("owner");
  });
});

describe("Arbeitsbereiche", () => {
  const split = (p: string) => p.split("/").filter(Boolean);
  const inArea = (a: string) => a === "read" || a === "work";

  it("jede Seite, Route und Aktion zum Ansehen oder Bearbeiten gehoert zu einem Bereich", () => {
    const hint = "Bitte in src/lib/auth/access-areas.ts einem Bereich zuordnen. Ohne Bereich darf es nur der Inhaber.";
    expect(Object.entries(PAGE_ACCESS).filter(([p, a]) => inArea(a) && !routeScope("GET", split(p))).map(([p]) => p), hint).toEqual([]);
    expect(Object.entries(ROUTE_ACCESS).flatMap(([p, ms]) => Object.entries(ms).filter(([m, a]) => inArea(a) && !routeScope(m, split(p))).map(([m]) => `${m} ${p}`)), hint).toEqual([]);
    expect(Object.entries(ACTION_ACCESS).flatMap(([f, names]) => Object.entries(names).filter(([n, a]) => inArea(a) && !scopeOfAction(f, n)).map(([n]) => `${f}#${n}`)), hint).toEqual([]);
  });

  it("Benutzer, Zugangsdaten und API bleiben beim Inhaber, egal welche Rechte jemand hat", () => {
    const owner = Object.entries(PAGE_ACCESS).filter(([, a]) => a === "owner").map(([p]) => p);
    for (const p of ["/einstellungen/benutzer", "/einstellungen/benutzer/[id]", "/einstellungen/api", "/einstellungen/webhooks", "/einstellungen/plugins", "/einstellungen/email", "/einstellungen/kontoabruf", "/einstellungen/online-zahlung"]) expect(owner, p).toContain(p);
  });
});

describe("API v1", () => {
  it("schreibende Methoden verlangen nie nur den Lese-Scope", () => {
    const wrong: string[] = [];
    for (const f of routes.filter((r) => r.startsWith("src/app/api/v1/"))) {
      const sf = parse(f);
      for (const s of sf.statements) {
        if (!ts.isVariableStatement(s) || !isExported(s)) continue;
        for (const d of s.declarationList.declarations) {
          const m = d.name.getText(sf);
          if (["POST", "PUT", "PATCH", "DELETE"].includes(m) && /scope:\s*"read"/.test(d.initializer?.getText(sf) ?? "")) wrong.push(`${m} ${toPath(f)}`);
        }
      }
    }
    // Rechnet nur eine Vorschau aus dem gesendeten Entwurf, speichert nichts.
    expect(wrong.sort()).toEqual(["POST /api/v1/Layout/[id]/preview"]);
  });
});
