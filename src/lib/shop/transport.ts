/**
 * Einziger Netzpunkt der Shop-Anbindung. Die Adresse stammt vom Nutzer, deshalb: nur https auf Port 443, nur der Rechnername der
 * Verbindung, einmal aufgeloest, jede Adresse gegen die Sperrliste, Verbindung auf die gepruefte Adresse (kein zweites DNS),
 * keine Weiterleitungen, Frist und Antwortgroesse begrenzt. Fehler nur als Code, nie mit Inhalt der Antwort.
 */
import dns from "node:dns";
import https from "node:https";
import net from "node:net";
import { isBlockedAddress } from "@/lib/net/address-guard";
import { ShopError, type ShopTransport } from "./types";

type Env = Readonly<Record<string, string | undefined>>;
export type ShopLookup = (host: string) => Promise<{ address: string; family: number }[]>;

const TIMEOUT_MS = 30_000;
const DNS_TIMEOUT_MS = 5_000;
const DEFAULT_MAX_BYTES = 12 * 1024 * 1024;
const defaultLookup: ShopLookup = (host) => dns.promises.lookup(host, { all: true, verbatim: true });

/** Netzsperre unter Vitest, NODE_ENV=test oder SHOP_NETWORK=0. */
export function shopNetworkBlocked(env: Env = process.env): boolean {
  return Boolean(env.VITEST) || env.NODE_ENV === "test" || env.SHOP_NETWORK === "0";
}

export interface ShopAddressParts {
  host: string;
  /** "" oder "/shop", ohne Schraegstrich am Ende. */
  basePath: string;
}

/** Eingabe wie aus der Adresszeile: mit oder ohne https, mit Pfad. IP-Adressen, Ports und lokale Namen sind nicht erlaubt. */
export function parseShopAddress(raw: string): ShopAddressParts {
  const t = raw.trim();
  let u: URL;
  try {
    u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(t) ? t : `https://${t}`);
  } catch {
    throw new ShopError("ADDRESS_INVALID");
  }
  const host = u.hostname.toLowerCase().replace(/\.+$/, "");
  if (!/^https?:$/.test(u.protocol) || u.port !== "" || u.username !== "" || u.password !== "") throw new ShopError("ADDRESS_INVALID");
  if (host.length > 253 || net.isIP(host.replace(/^\[|\]$/g, "")) !== 0 || !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{1,62}$/.test(host)) throw new ShopError("ADDRESS_INVALID");
  // Wer die Adresse aus der Verwaltung kopiert, meint den Shop davor.
  const basePath = u.pathname.replace(/\/(?:wp-admin|wp-json|wp-login\.php|admin|api)(?:\/.*)?$/i, "").replace(/\/+$/, "");
  if (basePath.length > 120 || !/^(?:\/[A-Za-z0-9._~-]+)*$/.test(basePath) || /(?:^|\/)\.\.?(?:\/|$)/.test(basePath)) throw new ShopError("ADDRESS_INVALID");
  return { host, basePath };
}

/** Shopify: nur der feste Rechnername des Shops, kein eigener Domainname. Erlaubt auch nur den Kurznamen. */
export function parseShopifyAddress(raw: string): ShopAddressParts {
  const t = raw.trim().toLowerCase();
  const admin = /^(?:https?:\/\/)?admin\.shopify\.com\/store\/([a-z0-9][a-z0-9-]{0,59})(?:\/|$|\?)/.exec(t);
  const m = admin ?? /^(?:https?:\/\/)?([a-z0-9][a-z0-9-]{0,59})(?:\.myshopify\.com)?(?:\/.*)?$/.exec(t);
  if (!m?.[1]) throw new ShopError("ADDRESS_INVALID");
  return { host: `${m[1]}.myshopify.com`, basePath: "" };
}

async function resolvePublic(host: string, lookup: ShopLookup): Promise<{ address: string; family: 4 | 6 }> {
  let timer: NodeJS.Timeout | undefined;
  let list: { address: string; family: number }[];
  try {
    list = await Promise.race([lookup(host), new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error("dns")), DNS_TIMEOUT_MS)))]);
  } catch {
    throw new ShopError("NETWORK_FAILED");
  } finally {
    clearTimeout(timer);
  }
  // Eine gesperrte Adresse verbietet den Rechner (gemischte Antworten).
  if (list.some((a) => isBlockedAddress(a.address))) throw new ShopError("ADDRESS_INVALID");
  const first = list.find((a) => a.family === 4) ?? list[0];
  if (!first) throw new ShopError("NETWORK_FAILED");
  return { address: first.address, family: first.family === 6 ? 6 : 4 };
}

/** Ziel einer Anfrage pruefen: https, Rechnername der Verbindung, kein Port und keine Anmeldedaten in der Adresse. */
export function assertShopUrl(url: string, host: string): URL {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    throw new ShopError("NETWORK_BLOCKED");
  }
  if (u.protocol !== "https:" || u.hostname !== host || u.port !== "" || u.username !== "" || u.password !== "") throw new ShopError("NETWORK_BLOCKED");
  return u;
}

export function createShopTransport(host: string, opts: { env?: Env; lookup?: ShopLookup } = {}): ShopTransport {
  return async (req) => {
    if (shopNetworkBlocked(opts.env)) throw new ShopError("NETWORK_BLOCKED");
    const u = assertShopUrl(req.url, host);
    const target = await resolvePublic(host, opts.lookup ?? defaultLookup);
    const payload = req.body === undefined ? null : Buffer.from(req.body, "utf8");
    const maxBytes = req.maxBytes ?? DEFAULT_MAX_BYTES;
    return new Promise((resolve, reject) => {
      let settled = false;
      let request: ReturnType<typeof https.request> | null = null;
      const fail = (code: ShopError["code"]): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        request?.destroy();
        reject(new ShopError(code));
      };
      const timer = setTimeout(() => fail("TIMEOUT"), TIMEOUT_MS);
      request = https.request(
        {
          host, servername: host, port: 443, path: `${u.pathname}${u.search}`, method: req.method, agent: false, minVersion: "TLSv1.2", rejectUnauthorized: true,
          headers: { Accept: "application/json", "User-Agent": "Open-Invoice-Germany", ...req.headers, ...(payload ? { "Content-Length": String(payload.length) } : {}) },
          lookup: (_h, o, callback) => {
            if (o.all) callback(null, [{ address: target.address, family: target.family }]);
            else callback(null, target.address, target.family);
          },
        },
        (res) => {
          const status = res.statusCode ?? 0;
          if (status >= 300 && status < 400) return fail("REDIRECT");
          const chunks: Buffer[] = [];
          let size = 0;
          res.on("data", (c: Buffer) => {
            size += c.length;
            if (size > maxBytes) return fail("TOO_LARGE");
            chunks.push(c);
          });
          res.on("end", () => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            const headers = Object.fromEntries(Object.entries(res.headers).map(([k, v]) => [k, Array.isArray(v) ? v.join(", ") : (v ?? "")]));
            resolve({ status, headers, body: Buffer.concat(chunks).toString("utf8") });
          });
          res.on("error", () => fail("NETWORK_FAILED"));
          res.on("aborted", () => fail("NETWORK_FAILED"));
        },
      );
      request.on("error", () => fail("NETWORK_FAILED"));
      request.end(payload ?? undefined);
    });
  };
}

/** Antwort als JSON; HTTP-Fehler werden zu festen Codes. `notFound` = es gibt dort keinen solchen Shop. */
export async function shopJson(http: ShopTransport, req: Parameters<ShopTransport>[0]): Promise<{ data: unknown; headers: Readonly<Record<string, string>> }> {
  const res = await http(req);
  if (res.status === 401) throw new ShopError("LOGIN_FAILED");
  if (res.status === 403) throw new ShopError("RIGHTS_MISSING");
  if (res.status === 404 || res.status === 405) throw new ShopError("NOT_A_SHOP");
  if (res.status === 429) throw new ShopError("RATE_LIMIT");
  if (res.status >= 500) throw new ShopError("SHOP_DOWN");
  if (res.status < 200 || res.status >= 300) throw new ShopError("ANSWER_INVALID");
  try {
    // Manche Shops stellen Warnungen oder ein Byte-Order-Zeichen vor die Antwort.
    return { data: JSON.parse(res.body.replace(/^\uFEFF/, "")), headers: res.headers };
  } catch {
    throw new ShopError("NOT_A_SHOP");
  }
}
