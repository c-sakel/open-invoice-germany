/**
 * Freigabe des Auslesedienstes. `EXTRACTION_HOSTS` (nur https, oeffentliche Adressen) und
 * `EXTRACTION_LOCAL_HOSTS` (http oder https, private Adressen und Loopback erlaubt; Link-Local/Metadaten nie).
 * Eintraege: `host` (Standardport des Schemas: https 443, http 80) oder `host:port`, IPv6 als `[::1]` / `[::1]:11434`.
 * Leere oder fehlende Listen erlauben nichts. Der Host wird einmal aufgeloest, alle Adressen werden geprueft, die
 * Verbindung geht danach auf die geprueften Adresse (kein zweites DNS).
 */
import dns from "node:dns";
import net from "node:net";
import { ExtractionError } from "@/domain/incoming/errors";
import { isBlockedAddress } from "@/lib/net/address-guard";

type Env = Readonly<Record<string, string | undefined>>;

export type LookupFn = (host: string) => Promise<{ address: string; family: number }[]>;

export interface ParsedEndpoint {
  protocol: "http" | "https";
  /** Kleingeschrieben, ohne Klammern und ohne Punkt am Ende. */
  hostname: string;
  port: number;
  /** Treffer in der LOCAL-Liste (und nicht in der oeffentlichen). */
  local: boolean;
  /** Pfad ohne Endschraegstrich, "" fuer die Wurzel. */
  basePath: string;
}

export interface ResolvedEndpoint extends ParsedEndpoint {
  address: string;
  family: 4 | 6;
}

const MAX_URL = 300;
const MAX_HOST = 253;
const DNS_TIMEOUT_MS = 5_000;

function normalizeHost(h: string): string {
  let v = h.trim().toLowerCase();
  if (v.startsWith("[") && v.endsWith("]")) v = v.slice(1, -1);
  while (v.endsWith(".")) v = v.slice(0, -1);
  return v;
}

/** Eintrag `host`, `host:port`, `[v6]`, `[v6]:port` -> Host + Port (null = Standardport). */
function parseEntry(raw: string): { host: string; port: number | null } | null {
  const e = raw.trim().toLowerCase();
  if (e === "") return null;
  let host: string;
  let portText: string | null = null;
  if (e.startsWith("[")) {
    const end = e.indexOf("]");
    if (end < 0) return null;
    host = e.slice(1, end);
    const rest = e.slice(end + 1);
    if (rest !== "") {
      if (!rest.startsWith(":")) return null;
      portText = rest.slice(1);
    }
  } else {
    const parts = e.split(":");
    if (parts.length > 2) return null;
    host = parts[0] ?? "";
    portText = parts[1] ?? null;
  }
  host = normalizeHost(host);
  if (host === "") return null;
  let port: number | null = null;
  if (portText !== null) {
    if (!/^\d{1,5}$/.test(portText)) return null;
    port = Number(portText);
    if (port < 1 || port > 65_535) return null;
  }
  return { host, port };
}

function listMatches(list: string | undefined, hostname: string, port: number, defaultPort: number): boolean {
  if (!list) return false;
  for (const raw of list.split(",")) {
    const entry = parseEntry(raw);
    if (!entry) continue;
    if (entry.host === hostname && (entry.port ?? defaultPort) === port) return true;
  }
  return false;
}

/**
 * Zerlegt und prueft die Adresse des Dienstes ohne Netz. Alles Unzulaessige ist `HOST_NOT_ALLOWED`:
 * Benutzerinfo, Query, Fragment, Steuerzeichen, unbekanntes Schema, Host+Port nicht in einer Liste.
 */
export function parseExtractionEndpoint(raw: string, env: Env = process.env): ParsedEndpoint {
  const deny = (): never => {
    throw new ExtractionError("HOST_NOT_ALLOWED");
  };
  if (typeof raw !== "string" || raw.length === 0 || raw.length > MAX_URL) return deny();
  if (/[\u0000- \u007f-\u009f\\%]/.test(raw)) return deny();
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return deny();
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return deny();
  if (url.username !== "" || url.password !== "" || url.search !== "" || url.hash !== "" || raw.includes("?") || raw.includes("#")) return deny();
  const protocol = url.protocol === "https:" ? "https" : "http";
  const defaultPort = protocol === "https" ? 443 : 80;
  const port = url.port === "" ? defaultPort : Number(url.port);
  const hostname = normalizeHost(url.hostname);
  if (hostname === "" || hostname.length > MAX_HOST) return deny();
  const publicHit = protocol === "https" && listMatches(env.EXTRACTION_HOSTS, hostname, port, defaultPort);
  const localHit = listMatches(env.EXTRACTION_LOCAL_HOSTS, hostname, port, defaultPort);
  if (!publicHit && !localHit) return deny();
  const basePath = url.pathname.replace(/\/+$/, "");
  return { protocol, hostname, port, local: !publicHit, basePath };
}

const LOOPBACK = (() => {
  const l = new net.BlockList();
  l.addSubnet("127.0.0.0", 8, "ipv4");
  l.addAddress("::1", "ipv6");
  return l;
})();

function isLoopback(address: string): boolean {
  const kind = net.isIP(address);
  if (kind === 0) return false;
  return LOOPBACK.check(address, kind === 4 ? "ipv4" : "ipv6");
}

/** Oeffentlicher Eintrag: nur oeffentliche Adressen. LOCAL: zusaetzlich private Bereiche und Loopback. */
function addressAllowed(address: string, local: boolean): boolean {
  if (net.isIP(address) === 0) return false;
  if (!isBlockedAddress(address, { allowPrivate: local })) return true;
  return local && isLoopback(address);
}

const defaultLookup: LookupFn = (host) => dns.promises.lookup(host, { all: true, verbatim: true });

function lookupWithTimeout(lookup: LookupFn, host: string, timeoutMs: number): Promise<{ address: string; family: number }[]> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new ExtractionError("HOST_NOT_ALLOWED")), timeoutMs);
    lookup(host).then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      () => {
        clearTimeout(timer);
        reject(new ExtractionError("HOST_NOT_ALLOWED"));
      },
    );
  });
}

/** Einmal aufloesen, alle Adressen pruefen (eine gesperrte Adresse verbietet den Host), erste geprueften Adresse liefern. */
export async function resolveExtractionEndpoint(
  raw: string,
  opts: { env?: Env; lookup?: LookupFn; dnsTimeoutMs?: number } = {},
): Promise<ResolvedEndpoint> {
  const parsed = parseExtractionEndpoint(raw, opts.env ?? process.env);
  let addresses: { address: string; family: number }[];
  if (net.isIP(parsed.hostname) !== 0) {
    addresses = [{ address: parsed.hostname, family: net.isIP(parsed.hostname) }];
  } else {
    addresses = await lookupWithTimeout(opts.lookup ?? defaultLookup, parsed.hostname, opts.dnsTimeoutMs ?? DNS_TIMEOUT_MS);
  }
  if (addresses.length === 0 || addresses.some((a) => !addressAllowed(a.address, parsed.local))) {
    throw new ExtractionError("HOST_NOT_ALLOWED");
  }
  // Unverschluesseltes http nur zu privaten Adressen oder Loopback: Schluessel und Beleg gehen nie im Klartext ins Internet.
  if (parsed.protocol === "http" && addresses.some((a) => !isBlockedAddress(a.address))) {
    throw new ExtractionError("HOST_NOT_ALLOWED");
  }
  const first = addresses.find((a) => a.family === 4) ?? addresses[0];
  if (!first) throw new ExtractionError("HOST_NOT_ALLOWED");
  return { ...parsed, address: first.address, family: first.family === 6 ? 6 : 4 };
}

/** Anzeige und Protokoll: Host (mit Port, falls nicht Standard). */
export function endpointHostLabel(p: Pick<ParsedEndpoint, "protocol" | "hostname" | "port">): string {
  const host = p.hostname.includes(":") ? `[${p.hostname}]` : p.hostname;
  const std = p.protocol === "https" ? 443 : 80;
  return p.port === std ? host : `${host}:${p.port}`;
}
