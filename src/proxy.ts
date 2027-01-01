import { NextResponse, type NextRequest } from "next/server";
import { SESSION_COOKIE } from "@/lib/auth/session";
import { touchSession } from "@/domain/auth/sessions";
import { accessViewerFromToken } from "@/lib/auth/viewer-access";
import { ACTION_HEADER } from "@/lib/auth/action-names";
import { FORBIDDEN_MESSAGE, TOTP_MESSAGE, judge, requiredAccess, type Verdict } from "@/lib/auth/gate";
import { settingsHome } from "@/lib/auth/access-routes";
import { AUDITOR_HOME } from "@/lib/auth/auditor";
import { checkAuditorPeriod } from "@/domain/audit/auditor-period";
import { logAuditorView } from "@/domain/audit/auditor-log";
import { portalSecurityHeaders } from "@/domain/portal/http";
import { isSameOriginHeaders } from "@/lib/http/same-origin";
import { applyCsp } from "@/lib/http/csp";
import { CONNECT_PATH } from "@/domain/mcp/urls";

// Herkunftspruefung: Jede aendernde Anfrage (nicht GET/HEAD/OPTIONS) an eine interne
// Cookie-API-Route (/api/*) muss same-origin sein. SameSite=Lax allein genuegt nicht: Es
// schuetzt nur vor anderen *Sites*, nicht vor anderen Subdomains derselben Site (same-site,
// aber cross-origin) — eine fremde Subdomain koennte sonst mit `credentials: "include"`
// Festschreibungen oder Stornos ausloesen. Ausgenommen sind Pfade mit eigener Authentifizierung
// ohne Cookie (Bearer-API, Webhooks, Cron, Statuspfade).
const ORIGIN_CHECK_EXEMPT = ["/api/v1/", "/api/public/", "/api/cron", "/api/health", "/api/live", "/api/mcp"];
const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

export function requiresOriginCheck(method: string, pathname: string): boolean {
  if (SAFE_METHODS.has(method.toUpperCase())) return false;
  if (!pathname.startsWith("/api/")) return false;
  return !ORIGIN_CHECK_EXEMPT.some((p) => matchesPublicPrefix(pathname, p));
}

// Öffentlich erreichbar (ohne Anmeldung):
// "/api/health" (Phase 16a, Task 8): Erreichbarkeitspruefung fuer Monitoring/Docker, liefert nur
// {"status"} ohne Daten; bewusst EXAKT (kein Praefix) — /api/health/x und /api/healthz bleiben geschuetzt.
// "/api/live" (Liveness ohne Datenbank) ebenfalls exakt.
// Oeffentlicher Schluessel zur Registrierung der Belegquelle Tesla (nur der oeffentliche Teil, sonst 404): exakt dieser Pfad.
// Web-App-Manifest: Der Browser holt es ohne Cookie; es nennt nur Name und Symbol der Instanz (wie die Anmeldeseite).
// /api/mcp und die Angaben darunter: KI-Zugang mit eigener Anmeldung (Token oder API-Schluessel, src/mcp/http/endpoint.ts), nie per Cookie;
// einzeln aufgefuehrt, damit unter /api/mcp nichts Neues von selbst oeffentlich wird.
const PUBLIC_EXACT = new Set([
  "/",
  "/manifest.webmanifest",
  "/api/health",
  "/api/live",
  "/.well-known/appspecific/com.tesla.3p.public-key.pem",
  "/api/mcp",
  "/api/mcp/token",
  "/api/mcp/revoke",
  "/.well-known/oauth-protected-resource",
  "/.well-known/oauth-protected-resource/api/mcp",
  "/.well-known/oauth-authorization-server",
]);
// /api/cron ist nicht sessiongeschützt, sondern via CRON_SECRET in der Route.
// /angebot/ (öffentliche Angebotsseite) und /api/public/ (öffentliche PDF-/Entscheidungs-
// Aktionen, Phase 3b) sind bewusst die einzigen ohne-Login-Präfixe für Kundenzugriff —
// keine weiteren hier ergänzen, ohne die Sicherheitsfolgen zu prüfen.
// /api/v1/ (Phase 10): oeffentlich versionierte REST-API, Auth ausschliesslich per
// Bearer-Token im withApi-Wrapper (src/api/auth.ts) — KEIN Cookie-Fallback.
// /api/docs (Phase 10, Task 4): Swagger UI + ihre Assets (/api/docs/assets/*) sollen
// SOWOHL per Session (Browser) ALS AUCH per Bearer-API-Schluessel (externe Werkzeuge)
// erreichbar sein ("Session ODER Key") — die uebliche Proxy-Session-Pruefung kennt nur
// Cookies und wuerde einen reinen Bearer-Client aussperren, bevor die Route ueberhaupt
// laeuft. Die eigentliche Pruefung passiert deshalb in den Routen selbst
// (src/api/docs-auth.ts), nicht hier.
// Fix-Welle (Nit 11): "/api/docs" steht bewusst OHNE trailing slash in dieser Liste (die
// exakte Route selbst hat keinen) — `isPublic` unten prueft dafuer EXAKTE Gleichheit ODER
// "/api/docs/"-Praefix, nicht mehr ein blosses `startsWith("/api/docs")`, das faelschlich
// auch einen hypothetischen Pfad wie "/api/docsomething" mit durchgelassen haette.
// /api/branding (Phase 12c, Task 2): liefert nur Favicon/Logo der Instanz — keine
// personenbezogenen Daten, wird aber vor der Session gebraucht (Login-/Setup-Seite).
const PUBLIC_PREFIXES = ["/login", "/setup", "/api/auth", "/api/cron", "/angebot/", "/portal/", "/zahlen/", "/api/public/", "/api/v1/", "/api/docs", "/api/branding"];

/** true, wenn `pathname` GENAU `prefix` ist ODER mit `prefix + "/"` beginnt — verhindert,
 *  dass ein Praefix ohne trailing slash (z. B. "/api/docs") auch einen unverwandten
 *  Pfad mit demselben Textanfang durchlaesst (z. B. "/api/docsomething"). Praefixe, die
 *  bereits selbst mit "/" enden (z. B. "/angebot/"), verhalten sich unveraendert wie ein
 *  gewoehnliches startsWith. */
function matchesPublicPrefix(pathname: string, prefix: string): boolean {
  return pathname === prefix || pathname.startsWith(prefix.endsWith("/") ? prefix : `${prefix}/`);
}

// Präfixe, deren Seiten ohne interne Navigation/Layout ausgeliefert werden (Root-Layout
// liest diesen Request-Header und rendert dann nur eine schlanke Hülle — kein Route-Group-
// Umbau nötig, siehe Task-3-Addendum).
const NO_NAV_PREFIXES = ["/angebot/", "/portal/", "/zahlen/", "/api/public/"];
export const PUBLIC_NO_NAV_HEADER = "x-oig-public";

// Task 9 (R12): das Root-Layout (`src/app/layout.tsx`) braucht den Pfad, um eine
// Passwortwechsel-entwertete Sitzung (strukturell gueltiges, nicht abgelaufenes Token,
// aber `pwc` != `User.passwordChangedAt` — siehe `src/lib/auth/server.ts#userIdFromToken`)
// auf geschuetzten Seiten aktiv auf /login umzuleiten, OHNE dabei "/", "/login" oder
// "/setup" (die bewusst auch OHNE gueltige Sitzung rendern) mit umzuleiten. Immer
// server-seitig ueberschrieben (wie PUBLIC_NO_NAV_HEADER) — ein Client kann ihn nicht faelschen.
export const PATHNAME_HEADER = "x-oig-pathname";

function originHost(origin: string | null): string | null {
  if (!origin) return null;
  try {
    return new URL(origin).host;
  } catch {
    return "ungueltig";
  }
}

/** Bilder aus public/ (icons, layouts) braucht auch die Anmeldeseite; alles andere mit Dateiendung laeuft durch die Rechtepruefung. */
const PUBLIC_FILES = /^\/(?:icons|layouts)\/[^/]+\.(?:svg|png)$/;

/** Kann die Anfrage eine Server-Aktion ausloesen? Mit Kopfzeile (Browser mit JavaScript) oder als Formular auf einem Seitenpfad. */
function mayRunAction(req: NextRequest): boolean {
  if (req.method !== "POST") return false;
  if (req.headers.has(ACTION_HEADER)) return true;
  return !req.nextUrl.pathname.startsWith("/api/") && (req.headers.get("content-type") ?? "").toLowerCase().startsWith("multipart/form-data");
}

/** Antwort auf eine verbotene Anfrage: Text fuer Aktionen (Next.js zeigt ihn als Fehler), JSON fuer Routen, sonst eine Seite. */
function denied(req: NextRequest, verdict: Exclude<Verdict, "ok">): NextResponse {
  const { pathname } = req.nextUrl;
  const message = verdict === "totp" ? TOTP_MESSAGE : FORBIDDEN_MESSAGE;
  const noStore = { "cache-control": "private, no-store" };
  if (mayRunAction(req)) return new NextResponse(message, { status: 403, headers: { ...noStore, "content-type": "text/plain" } });
  if (pathname.startsWith("/api/") || !SAFE_METHODS.has(req.method)) return NextResponse.json({ error: message }, { status: 403, headers: noStore });
  const url = req.nextUrl.clone();
  url.search = "";
  if (verdict === "totp") {
    url.pathname = "/einstellungen/konto";
    url.searchParams.set("pflicht", "2fa");
  } else {
    url.pathname = "/kein-zugriff";
  }
  return NextResponse.redirect(url);
}

function redirectTo(req: NextRequest, path: string): NextResponse {
  const url = req.nextUrl.clone();
  url.pathname = path;
  url.search = "";
  return NextResponse.redirect(url);
}

/** Setzt die CSP auf jede Antwort (Seiten, Redirects, Fehler) — Details in src/lib/http/csp.ts. */
export async function proxy(req: NextRequest) {
  const res = await proxyInner(req);
  applyCsp(res, req.nextUrl.pathname);
  return res;
}

async function proxyInner(req: NextRequest) {
  const { pathname } = req.nextUrl;

  // G1: der Client-Header wird bei JEDER Anfrage zuerst entfernt — ohne diesen Schritt
  // koennte ein Client ihn selbst setzen und sich damit als "oeffentliche, navigationslose"
  // Anfrage ausgeben (z. B. um das schlanke Layout ohne interne Navigation zu erzwingen).
  // Erst danach wird er fuer NO_NAV_PREFIXES wieder gesetzt.
  const headers = new Headers(req.headers);
  headers.delete(PUBLIC_NO_NAV_HEADER);
  headers.set(PATHNAME_HEADER, pathname);

  if (requiresOriginCheck(req.method, pathname) && !isSameOriginHeaders(req.headers, req.nextUrl.host)) {
    // Nur Pfad, Methode und Herkunftsmerkmale; keine Cookies, Header-Werte darueber hinaus, keine Bodies.
    console.warn(
      "Herkunft nicht erlaubt",
      JSON.stringify({
        path: pathname,
        method: req.method,
        secFetchSite: req.headers.get("sec-fetch-site"),
        originHost: originHost(req.headers.get("origin")),
      }),
    );
    return NextResponse.json({ error: "Herkunft nicht erlaubt" }, { status: 403 });
  }

  if (SAFE_METHODS.has(req.method) && PUBLIC_FILES.test(pathname)) return NextResponse.next({ request: { headers } });

  // Rechte (src/lib/auth/gate.ts): Rolle, Rechte je Bereich und Sperre stehen in der Datenbank und werden bei jeder Anfrage neu gelesen.
  const access = requiredAccess({ method: req.method, pathname, actionId: req.headers.get(ACTION_HEADER), forwarded: req.headers.has("x-action-forwarded") });
  const loadViewer = () => accessViewerFromToken(req.cookies.get(SESSION_COOKIE)?.value);

  const isPublic = PUBLIC_EXACT.has(pathname) || PUBLIC_PREFIXES.some((p) => matchesPublicPrefix(pathname, p));

  if (isPublic) {
    // Auch ueber oeffentliche Pfade lassen sich Server-Aktionen aufrufen; "/" zeigt Angemeldeten die Startseite.
    if (access.some((a) => a.access !== "public") && (mayRunAction(req) || pathname === "/")) {
      const viewer = await loadViewer();
      if (viewer) {
        const verdict = judge(viewer, access);
        if (viewer.role === "PRUEFUNG" && pathname === "/" && verdict !== "totp" && SAFE_METHODS.has(req.method)) return redirectTo(req, AUDITOR_HOME);
        if (verdict !== "ok") return denied(req, verdict);
      } else if (req.headers.has(ACTION_HEADER)) {
        return new NextResponse("Nicht angemeldet.", { status: 401, headers: { "cache-control": "private, no-store", "content-type": "text/plain" } });
      }
    }
    if (NO_NAV_PREFIXES.some((p) => pathname.startsWith(p))) {
      headers.set(PUBLIC_NO_NAV_HEADER, "1");
      const res = NextResponse.next({ request: { headers } });
      // G3: /angebot/ und /api/public/ liefern personenbezogene Angebotsdaten ohne Login
      // — CDN/Browser duerfen sie nicht zwischenspeichern.
      res.headers.set("cache-control", "private, no-store");
      // Kundenportal: zusaetzlich kein Referer (Token in der URL) und keine Indexierung.
      // Bezahlseite und Angebotsseite (ebenfalls Token in der URL): dieselben Header.
      if (pathname.startsWith("/portal/") || pathname.startsWith("/api/public/portal/") || pathname.startsWith("/zahlen/") || pathname.startsWith("/api/public/payments/") || pathname.startsWith("/angebot/") || pathname.startsWith("/api/public/angebot/")) {
        for (const [k, v] of Object.entries(portalSecurityHeaders())) res.headers.set(k, v);
      }
      return res;
    }
    const res = NextResponse.next({ request: { headers } });
    // Fix-Welle (Nit): "/" ist der einzige PUBLIC_EXACT-Pfad, rendert aber fuer
    // angemeldete Nutzer das Dashboard (Umsatz, Kundennamen) statt der Marketing-Seite.
    // `force-dynamic` liefert dafuer zwar bereits regulaer "private, no-store", aber mit
    // Cloudflare vor der Produktivinstanz wird der Header hier explizit gesetzt statt sich
    // auf Next.js' implizites Verhalten zu verlassen (analog /angebot/ oben, G3).
    // Fix-Welle (Should-fix 9): /api/v1/ (Rechnungs-/Kundendaten per Bearer-Token) und
    // /api/docs (Swagger UI, zeigt u. a. Beispieldaten) reichten bisher OHNE eigenen
    // cache-control-Header bis zu Cloudflare durch — Verteidigung in der Tiefe fuer eine
    // Produktivinstanz mit echten Kundendaten, analog /angebot//api/public/ oben (G3).
    if (pathname === "/" || pathname === "/api/health" || pathname === "/api/live" || matchesPublicPrefix(pathname, "/api/v1/") || matchesPublicPrefix(pathname, "/api/docs")) {
      res.headers.set("cache-control", "private, no-store");
    }
    // Phase 17d: Anmelde-, Zweitfaktor- und Reset-Seiten nie zwischenspeichern; die Seite mit dem
    // Reset-Token in der URL sendet zusaetzlich keinen Referer an Dritte.
    if (matchesPublicPrefix(pathname, "/login")) {
      res.headers.set("cache-control", "private, no-store");
      if (pathname.startsWith("/login/passwort-zuruecksetzen/")) res.headers.set("referrer-policy", "no-referrer");
    }
    return res;
  }

  // Fix-Welle 4 (must 2): `accessViewerFromToken` (oben) statt `verifySessionToken` — prueft neben
  // Signatur/Ablauf zusaetzlich, ob das Token-`pwc` noch zum AKTUELLEN
  // `User.passwordChangedAt` passt (DB-Zugriff). Next.js 16 fuehrt Proxy-Dateien
  // grundsaetzlich in der Node.js-Laufzeit aus (nicht mehr optional Edge wie beim alten
  // `middleware.ts`) — ein Datenbankzugriff ist hier also moeglich, die vorherige Annahme
  // "Edge, daher ohne DB" (siehe Kommentare in session.ts/layout.tsx) galt fuer die
  // Middleware-Aera, nicht mehr fuer diesen Next-Stand. Damit greift die
  // Sitzungsentwertung nach einem Passwortwechsel jetzt an DIESER einen Stelle fuer JEDEN
  // nicht-oeffentlichen Pfad — Seiten (inkl. der darauf laufenden Server-Actions, die als
  // POST auf denselben Pfad ankommen) UND interne `/api/*`-Routen — statt nur beim
  // Seiten-Rendering (`getCurrentUserId()` im Root-Layout, das denselben Helfer nutzt).
  const viewer = await loadViewer();
  if (viewer) {
    await touchSession(viewer.sessionId, viewer.lastSeenAt);
    const verdict = judge(viewer, access);
    if (verdict === "ok" && viewer.auditYears) {
      const period = await checkAuditorPeriod(req.method, pathname, req.nextUrl.searchParams, viewer.auditYears);
      if (period.kind === "redirect") {
        const url = req.nextUrl.clone();
        url.search = period.query.toString();
        return NextResponse.redirect(url);
      }
      if (period.kind === "outside") return denied(req, "forbidden");
      await logAuditorView(viewer.id, req.method, pathname, req.nextUrl.searchParams, req.headers);
    }
    if (verdict === "ok") return NextResponse.next({ request: { headers } });
    // "Einstellungen" im Menue fuehrt alle, die keine Firmeneinstellungen sehen, zum eigenen Konto.
    if (verdict === "forbidden" && pathname === "/einstellungen" && SAFE_METHODS.has(req.method)) {
      const home = req.nextUrl.clone();
      home.pathname = settingsHome(viewer);
      home.search = "";
      return NextResponse.redirect(home);
    }
    return denied(req, verdict);
  }

  if (pathname.startsWith("/api/")) {
    return NextResponse.json({ error: "Nicht angemeldet" }, { status: 401 });
  }

  const url = req.nextUrl.clone();
  url.pathname = "/login";
  // Kurzbefehl „Beleg scannen“: Der Scanner soll auch nach der Anmeldung noch aufgehen.
  const scan = pathname === "/eingang" && req.nextUrl.searchParams.get("scan") === "1";
  // KI-Assistent verbinden: Die Anfrage des Assistenten steht in der Adresse und muss die Anmeldung ueberstehen.
  const connect = pathname === CONNECT_PATH;
  if (connect) url.search = "";
  url.searchParams.set("from", scan ? "/eingang?scan=1" : connect ? pathname + req.nextUrl.search : pathname);
  return NextResponse.redirect(url);
}

// Fuer Unit-Tests exportiert (Test in test/unit/proxy-public.test.ts).
export { PUBLIC_PREFIXES };

export const config = {
  // Alles außer Next-Interna. Dateiendungen sind bewusst NICHT ausgenommen: `/kunden/x.png` ist eine Seite, und Server-Aktionen
  // laufen auf jedem Pfad. Aus demselben Grund greifen die beiden letzten Regeln auch auf den Next-Internas.
  matcher: [
    "/((?!_next/static|_next/image|favicon.ico$).*)",
    { source: "/(.*)", has: [{ type: "header", key: "next-action" }] },
    { source: "/(.*)", has: [{ type: "header", key: "content-type", value: "[mM][uU][lL][tT][iI][pP][aA][rR][tT]/.*" }] },
  ],
};
