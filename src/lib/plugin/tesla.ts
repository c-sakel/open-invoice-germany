/**
 * Belegquelle Tesla: Rechnungen fuer das Laden am Supercharger ueber die offizielle Tesla Fleet API.
 *
 * Quellen: developer.tesla.com/docs/fleet-api (Charging Endpoints: `dx/charging/history`, `dx/charging/invoice/{id}`;
 * Third-Party Tokens; Partner Tokens; Partner Endpoints; Base URLs; Conventions). Das Antwortschema der Ladehistorie ist
 * dort nicht veroeffentlicht; die Feldnamen stammen aus oeffentlichem Beispielcode und werden deshalb tolerant gelesen.
 *
 * Angefordert wird nur `vehicle_charging_cmds` (Ladehistorie). Der private Schluessel zur Registrierung wird nie
 * gespeichert; signierte Fahrzeugbefehle kann die Anwendung damit nicht erzeugen.
 */
import { z } from "zod";
import { PluginError, type PluginConfig, type PluginContext, type PluginResponse, type PluginSession, type PluginTokens, type ReceiptOAuthSourcePlugin, type SourceDocument } from "./types";

const AUTHORIZE_URL = "https://auth.tesla.com/oauth2/v3/authorize";
const TOKEN_URL = "https://fleet-auth.prd.vn.cloud.tesla.com/oauth2/v3/token";
const API: Record<string, string> = {
  EU: "https://fleet-api.prd.eu.vn.cloud.tesla.com",
  NA: "https://fleet-api.prd.na.vn.cloud.tesla.com",
};
const SCOPES = "openid offline_access vehicle_charging_cmds";
const PAGE_SIZE = 50;
const MAX_INVOICE_BYTES = 15 * 1024 * 1024;
const INVOICE_ID = /^(?=.*[A-Za-z0-9])[A-Za-z0-9._~-]{1,200}$/;

function apiBase(config: PluginConfig): string {
  const base = API[config.region ?? "EU"];
  if (!base) throw new PluginError("NOT_CONFIGURED");
  return base;
}

function json(res: PluginResponse): unknown {
  try {
    return JSON.parse(Buffer.from(res.bytes).toString("utf8")) as unknown;
  } catch {
    throw new PluginError("UNEXPECTED_RESPONSE");
  }
}

function assertApiOk(res: PluginResponse): void {
  if (res.status === 200) return;
  if (res.status === 401) throw new PluginError("AUTH_EXPIRED");
  if (res.status === 403) throw new PluginError("SCOPE_MISSING");
  if (res.status === 412) throw new PluginError("NOT_REGISTERED");
  if (res.status === 421) throw new PluginError("WRONG_REGION");
  if (res.status === 429) throw new PluginError("RATE_LIMITED");
  throw new PluginError("PROVIDER_ERROR");
}

const tokenSchema = z.object({ access_token: z.string().min(1).max(20_000), refresh_token: z.string().min(1).max(20_000), expires_in: z.number().positive().max(31_536_000) });

async function requestToken(ctx: PluginContext, form: Record<string, string>): Promise<PluginResponse> {
  return ctx.transport({
    method: "POST",
    url: TOKEN_URL,
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    body: new URLSearchParams(form).toString(),
  });
}

async function userTokens(ctx: PluginContext, form: Record<string, string>, onRejected: "AUTH_EXPIRED" | "AUTH_REJECTED"): Promise<PluginTokens> {
  const res = await requestToken(ctx, form);
  if (res.status === 429) throw new PluginError("RATE_LIMITED");
  if (res.status >= 400 && res.status < 500) throw new PluginError(onRejected);
  if (res.status !== 200) throw new PluginError("PROVIDER_ERROR");
  const parsed = tokenSchema.safeParse(json(res));
  if (!parsed.success) throw new PluginError("UNEXPECTED_RESPONSE");
  return { accessToken: parsed.data.access_token, refreshToken: parsed.data.refresh_token, expiresAt: new Date(ctx.now.getTime() + parsed.data.expires_in * 1000) };
}

const invoiceSchema = z.object({ contentId: z.string(), fileName: z.string().nullish(), invoiceType: z.string().nullish() });
const sessionSchema = z.object({
  siteLocationName: z.string().nullish(),
  chargeStartDateTime: z.string().nullish(),
  vin: z.string().nullish(),
  invoices: z.array(z.unknown()).nullish(),
});

/** Die Liste steht je nach Version direkt in der Antwort oder unter `response`/`data`, daneben ggf. die Gesamtzahl. */
function sessionsOf(body: unknown): { sessions: unknown[]; total: number | null } {
  let cur: unknown = body;
  let total: number | null = null;
  for (let depth = 0; depth < 4; depth += 1) {
    if (Array.isArray(cur)) return { sessions: cur, total };
    if (typeof cur !== "object" || cur === null) break;
    const o = cur as Record<string, unknown>;
    if (typeof o.totalResults === "number" && Number.isSafeInteger(o.totalResults)) total = o.totalResults;
    cur = o.data ?? o.response ?? o.results;
  }
  throw new PluginError("UNEXPECTED_RESPONSE");
}

export function parseChargingHistory(body: unknown): { documents: SourceDocument[]; count: number; total: number | null } {
  const { sessions, total } = sessionsOf(body);
  const documents: SourceDocument[] = [];
  for (const raw of sessions) {
    const s = sessionSchema.safeParse(raw);
    if (!s.success) throw new PluginError("UNEXPECTED_RESPONSE");
    const started = s.data.chargeStartDateTime ? new Date(s.data.chargeStartDateTime) : null;
    const date = started !== null && !Number.isNaN(started.getTime()) ? started : null;
    for (const rawInvoice of s.data.invoices ?? []) {
      const inv = invoiceSchema.safeParse(rawInvoice);
      // Eine Rechnung ohne brauchbare Kennung darf nicht still fehlen.
      if (!inv.success || !INVOICE_ID.test(inv.data.contentId)) throw new PluginError("UNEXPECTED_RESPONSE");
      documents.push({
        externalId: inv.data.contentId,
        label: s.data.siteLocationName?.slice(0, 200) ?? null,
        documentDate: date,
        fileName: inv.data.fileName?.slice(0, 200) || `tesla-${inv.data.contentId}.pdf`,
        kind: /credit|refund/i.test(inv.data.invoiceType ?? "") ? "CREDIT_NOTE" : "INVOICE",
      });
    }
  }
  return { documents, count: sessions.length, total };
}

const authHeader = (session: PluginSession) => ({ authorization: `Bearer ${session.accessToken}` });

export const teslaPlugin: ReceiptOAuthSourcePlugin = {
  kind: "SOURCE",
  id: "tesla-supercharger",
  name: "Tesla Supercharger",
  summary: "Holt die Rechnungen für das Laden am Supercharger aus deinem Tesla-Konto. Abos (Premium-Konnektivität, FSD) sind nicht enthalten.",
  docsUrl: "https://developer.tesla.com/docs/fleet-api",
  fields: [
    { key: "clientId", label: "Client-ID", type: "text", required: true, maxLength: 200, pattern: /^[A-Za-z0-9._-]+$/ },
    { key: "clientSecret", label: "Client-Secret", type: "secret", required: true, maxLength: 500, pattern: /^[\x21-\x7e]+$/ },
    { key: "region", label: "Region", type: "select", required: true, maxLength: 2, defaultValue: "EU", options: [{ value: "EU", label: "Europa, Naher Osten, Afrika" }, { value: "NA", label: "Nordamerika, Asien-Pazifik" }] },
    { key: "vin", label: "Fahrgestellnummer (optional)", type: "text", required: false, maxLength: 17, pattern: /^[A-HJ-NPR-Z0-9]{17}$/, help: "Nur Ladevorgänge dieses Fahrzeugs. Leer: alle Fahrzeuge des Kontos." },
  ],
  credentialKeys: ["clientId", "clientSecret", "region"],
  sinceLabel: "Belege ab",
  sinceHelp: "Leer: ab dem Tag des Einschaltens. Bei einem früheren Datum können Belege kommen, die du schon anderswo gebucht oder weitergeleitet hast.",
  setupSteps: [
    "Unter developer.tesla.com mit deinem Tesla-Konto anmelden und eine Anwendung anlegen.",
    "Als „Allowed Origin“ {origin} und als „Allowed Redirect URI“ {redirectUri} eintragen.",
    "Als Berechtigung „Vehicle Charging Management“ wählen. Tesla fasst darunter auch Start und Stopp des Ladens zusammen; diese Anwendung liest nur Ladehistorie und Rechnungen.",
    "Client-ID und Client-Secret hier eintragen und speichern, dann „Bei Tesla registrieren“ und danach „Mit Konto verbinden“.",
  ],
  allowedHosts: new Set([new URL(TOKEN_URL).hostname, ...Object.values(API).map((u) => new URL(u).hostname)]),
  pollHours: 6,
  oauth: {
    authorizeUrl(config, redirectUri, state) {
      const q = new URLSearchParams({ response_type: "code", client_id: config.clientId ?? "", redirect_uri: redirectUri, scope: SCOPES, state, prompt_missing_scopes: "true", require_requested_scopes: "true" });
      return `${AUTHORIZE_URL}?${q.toString()}`;
    },
    exchangeCode: (ctx, code, redirectUri) =>
      userTokens(ctx, { grant_type: "authorization_code", client_id: ctx.config.clientId ?? "", client_secret: ctx.config.clientSecret ?? "", code, audience: apiBase(ctx.config), redirect_uri: redirectUri }, "AUTH_REJECTED"),
    refresh: (ctx, refreshToken) => userTokens(ctx, { grant_type: "refresh_token", client_id: ctx.config.clientId ?? "", refresh_token: refreshToken }, "AUTH_EXPIRED"),
  },
  register: {
    label: "Bei Tesla registrieren",
    async run(ctx, domain) {
      const tokenRes = await requestToken(ctx, { grant_type: "client_credentials", client_id: ctx.config.clientId ?? "", client_secret: ctx.config.clientSecret ?? "", audience: apiBase(ctx.config), scope: "openid vehicle_charging_cmds" });
      if (tokenRes.status >= 400 && tokenRes.status < 500) throw new PluginError("AUTH_REJECTED");
      if (tokenRes.status !== 200) throw new PluginError("PROVIDER_ERROR");
      const token = z.object({ access_token: z.string().min(1) }).safeParse(json(tokenRes));
      if (!token.success) throw new PluginError("UNEXPECTED_RESPONSE");
      const res = await ctx.transport({
        method: "POST",
        url: `${apiBase(ctx.config)}/api/1/partner_accounts`,
        headers: { authorization: `Bearer ${token.data.access_token}`, "content-type": "application/json" },
        body: JSON.stringify({ domain }),
      });
      if (res.status !== 200 && res.status !== 201) throw new PluginError(res.status === 429 ? "RATE_LIMITED" : "PROVIDER_ERROR");
    },
  },
  async list(session, since, page) {
    const q = new URLSearchParams({ pageNo: String(page), pageSize: String(PAGE_SIZE), startTime: since.toISOString() });
    if (session.config.vin) q.set("vin", session.config.vin);
    const res = await session.transport({ method: "GET", url: `${apiBase(session.config)}/api/1/dx/charging/history?${q.toString()}`, headers: { ...authHeader(session), accept: "application/json" } });
    assertApiOk(res);
    const { documents, count, total } = parseChargingHistory(json(res));
    return { documents, hasMore: count > 0 && (total !== null ? page * PAGE_SIZE < total : count >= PAGE_SIZE) };
  },
  async download(session, doc) {
    if (!INVOICE_ID.test(doc.externalId)) throw new PluginError("UNEXPECTED_RESPONSE");
    const res = await session.transport({ method: "GET", url: `${apiBase(session.config)}/api/1/dx/charging/invoice/${encodeURIComponent(doc.externalId)}`, headers: authHeader(session), maxBytes: MAX_INVOICE_BYTES });
    assertApiOk(res);
    if (Buffer.from(res.bytes.subarray(0, 5)).toString("latin1") !== "%PDF-") throw new PluginError("NOT_A_PDF");
    return res.bytes;
  },
};
