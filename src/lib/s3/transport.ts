/**
 * Einziger Netzpunkt zum S3-Speicher. Die Adresse stammt vom Nutzer, deshalb: nur https, einmal aufgeloest, jede Adresse gegen die
 * Sperrliste, Verbindung auf die gepruefte Adresse, keine Weiterleitungen, Frist und Antwortgroesse begrenzt. Ein Speicher im
 * eigenen Netz (z. B. MinIO) braucht `S3_ARCHIVE_ALLOW_PRIVATE=1`.
 */
import dns from "node:dns";
import https from "node:https";
import net from "node:net";
import { isBlockedAddress } from "@/lib/net/address-guard";
import { S3Error, type S3ErrorCode, type S3Transport } from "./types";

type Env = Readonly<Record<string, string | undefined>>;
export type S3Lookup = (host: string) => Promise<{ address: string; family: number }[]>;

const TIMEOUT_MS = 60_000;
const DNS_TIMEOUT_MS = 5_000;
const defaultLookup: S3Lookup = (host) => dns.promises.lookup(host, { all: true, verbatim: true });

/** Netzsperre unter Vitest, NODE_ENV=test oder S3_ARCHIVE_NETWORK=0. */
export const s3NetworkBlocked = (env: Env = process.env): boolean => Boolean(env.VITEST) || env.NODE_ENV === "test" || env.S3_ARCHIVE_NETWORK === "0";

/** Adresse des Speichers, mit oder ohne https://. Liefert sie in einheitlicher Form. */
export function parseS3Endpoint(raw: string): string {
  const t = raw.trim();
  let u: URL;
  try {
    u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(t) ? t : `https://${t}`);
  } catch {
    throw new S3Error("ADDRESS_INVALID");
  }
  const host = u.hostname.toLowerCase();
  const name = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{1,62}$/.test(host);
  if (u.protocol !== "https:" || u.username !== "" || u.password !== "" || u.search !== "" || u.hash !== "" || (u.pathname !== "/" && u.pathname !== "")) throw new S3Error("ADDRESS_INVALID");
  if (host.length > 253 || (!name && net.isIP(host) !== 4)) throw new S3Error("ADDRESS_INVALID");
  return `https://${host}${u.port === "" ? "" : `:${u.port}`}`;
}

async function resolveTarget(host: string, lookup: S3Lookup, allowPrivate: boolean): Promise<{ address: string; family: 4 | 6 }> {
  let timer: NodeJS.Timeout | undefined;
  let list: { address: string; family: number }[];
  try {
    list = await Promise.race([lookup(host), new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error("dns")), DNS_TIMEOUT_MS)))]);
  } catch {
    throw new S3Error("NETWORK_FAILED");
  } finally {
    clearTimeout(timer);
  }
  // Eine gesperrte Adresse verbietet den Rechner (gemischte Antworten).
  if (list.some((a) => isBlockedAddress(a.address, { allowPrivate }))) throw new S3Error("NETWORK_BLOCKED");
  const first = list.find((a) => a.family === 4) ?? list[0];
  if (!first) throw new S3Error("NETWORK_FAILED");
  return { address: first.address, family: first.family === 6 ? 6 : 4 };
}

export function createS3Transport(endpoint: string, opts: { env?: Env; lookup?: S3Lookup } = {}): S3Transport {
  const env = opts.env ?? process.env;
  const u = new URL(parseS3Endpoint(endpoint));
  return async (req) => {
    if (s3NetworkBlocked(env)) throw new S3Error("NETWORK_BLOCKED");
    const target = await resolveTarget(u.hostname, opts.lookup ?? defaultLookup, env.S3_ARCHIVE_ALLOW_PRIVATE === "1");
    return new Promise((resolve, reject) => {
      let settled = false;
      let request: ReturnType<typeof https.request> | null = null;
      const fail = (code: S3ErrorCode): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        request?.destroy();
        reject(new S3Error(code));
      };
      const timer = setTimeout(() => fail("TIMEOUT"), TIMEOUT_MS);
      request = https.request(
        {
          host: u.hostname,
          ...(net.isIP(u.hostname) ? {} : { servername: u.hostname }),
          port: u.port === "" ? 443 : Number(u.port),
          path: `${req.path}${req.search}`,
          method: req.method,
          agent: false,
          minVersion: "TLSv1.2",
          rejectUnauthorized: true,
          headers: { "User-Agent": "Open-Invoice-Germany", ...req.headers, ...(req.body ? { "Content-Length": String(req.body.length) } : {}) },
          lookup: (_h, o, callback) => {
            if (o.all) callback(null, [{ address: target.address, family: target.family }]);
            else callback(null, target.address, target.family);
          },
        },
        (res) => {
          const chunks: Buffer[] = [];
          let size = 0;
          res.on("data", (c: Buffer) => {
            size += c.length;
            if (size > req.maxBytes) return fail("TOO_LARGE");
            chunks.push(c);
          });
          res.on("end", () => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            resolve({ status: res.statusCode ?? 0, headers: Object.fromEntries(Object.entries(res.headers).map(([k, v]) => [k, Array.isArray(v) ? v.join(", ") : (v ?? "")])), body: Buffer.concat(chunks) });
          });
          res.on("error", () => fail("NETWORK_FAILED"));
          res.on("aborted", () => fail("NETWORK_FAILED"));
        },
      );
      request.on("error", () => fail("NETWORK_FAILED"));
      request.end(req.body ?? undefined);
    });
  };
}
