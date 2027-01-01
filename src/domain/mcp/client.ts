/**
 * Wer sich verbinden will, weist sich mit einer https-Adresse aus, unter der seine Angaben stehen (Client ID Metadata
 * Document, der heute empfohlene Nachfolger der dynamischen Registrierung). Gespeichert wird davon nichts ausser Adresse und
 * Name der spaeteren Verbindung. Der Abruf passiert nur, waehrend der Inhaber die Zustimmungsseite offen hat.
 */
import { z } from "zod";
import { externalBytes } from "@/lib/http/external";
import { assertPublicHttpsUrl } from "@/domain/webhook/ssrf";
import { isLoopbackHost } from "./urls";

export class ClientError extends Error {}

export interface McpClient {
  clientId: string;
  /** Rechnername der Kennung: das Einzige, was der Anbieter nicht frei erfinden kann. */
  host: string;
  name: string;
  redirectUris: string[];
}

export interface ClientDeps {
  fetchImpl?: typeof fetch;
  lookupImpl?: NonNullable<Parameters<typeof assertPublicHttpsUrl>[1]>["lookupImpl"];
}

const MAX_ID_LENGTH = 500;
const MAX_BYTES = 16 * 1024;
const CACHE_MS = 10 * 60_000;
const CACHE_MAX = 100;
const cache = new Map<string, { client: McpClient; until: number }>();

const metadataSchema = z.object({
  client_id: z.string(),
  client_name: z.string().trim().min(1).max(200),
  redirect_uris: z.array(z.string().max(1000)).min(1).max(50),
  token_endpoint_auth_method: z.string().optional(),
});

function parseUrl(value: string): URL | null {
  try {
    return new URL(value);
  } catch {
    return null;
  }
}

/** https mit Pfad, ohne Zugangsdaten, Port, Fragment und `..`; die Schreibweise muss schon die endgueltige sein. */
function clientIdUrl(clientId: string): URL {
  const u = clientId.length <= MAX_ID_LENGTH ? parseUrl(clientId) : null;
  if (!u || u.protocol !== "https:" || u.username || u.password || u.port || u.hash || u.pathname === "/" || u.href !== clientId) {
    throw new ClientError("Dieses Programm weist sich nicht mit einer gültigen Adresse aus.");
  }
  return u;
}

/** Zurueck geht es nur zu https-Adressen oder auf den eigenen Rechner. */
export function isAllowedRedirect(uri: string): boolean {
  const u = parseUrl(uri);
  if (!u || u.username || u.password || u.hash || uri.includes("#")) return false;
  return u.protocol === "https:" || (u.protocol === "http:" && isLoopbackHost(u.hostname));
}

/** Zeichengleich mit einer hinterlegten Adresse. Einzige Ausnahme: der Port auf dem eigenen Rechner (RFC 8252, 7.3). */
export function matchesRedirect(registered: readonly string[], uri: string): boolean {
  if (!isAllowedRedirect(uri)) return false;
  if (registered.includes(uri)) return true;
  const u = parseUrl(uri)!;
  if (u.protocol !== "http:") return false;
  return registered.some((r) => {
    const reg = parseUrl(r);
    return reg !== null && reg.protocol === "http:" && reg.hostname === u.hostname && reg.pathname === u.pathname && reg.search === u.search && isLoopbackHost(reg.hostname);
  });
}

export async function loadClient(clientId: string, deps: ClientDeps = {}, now: number = Date.now()): Promise<McpClient> {
  const url = clientIdUrl(clientId);
  const cached = cache.get(clientId);
  if (cached && cached.until > now) return cached.client;

  let raw: unknown;
  try {
    await assertPublicHttpsUrl(clientId, deps.lookupImpl ? { lookupImpl: deps.lookupImpl } : {});
    const res = await externalBytes(clientId, { method: "GET", headers: { accept: "application/json" }, timeoutMs: 5_000, maxBytes: MAX_BYTES, ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}) });
    if (res.status !== 200) throw new Error(`HTTP ${res.status}`);
    raw = JSON.parse(new TextDecoder().decode(res.bytes));
  } catch {
    throw new ClientError(`Die Angaben von ${url.host} ließen sich nicht abrufen. Versuch es in ein paar Minuten noch einmal.`);
  }
  const meta = metadataSchema.safeParse(raw);
  // Nur wer die Adresse selbst nennt, darf sie benutzen; sonst koennte ein fremdes Dokument als Ausweis dienen.
  if (!meta.success || meta.data.client_id !== clientId) throw new ClientError(`Die Angaben von ${url.host} sind nicht vollständig.`);
  if (meta.data.token_endpoint_auth_method?.startsWith("client_secret")) throw new ClientError(`${url.host} verlangt ein gemeinsames Geheimnis. Das wird nicht unterstützt.`);

  const client: McpClient = {
    clientId,
    host: url.host,
    name: meta.data.client_name.replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, "").slice(0, 80) || url.host,
    redirectUris: meta.data.redirect_uris.filter(isAllowedRedirect),
  };
  if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value!);
  cache.set(clientId, { client, until: now + CACHE_MS });
  return client;
}

export const clearClientCache = (): void => cache.clear();
