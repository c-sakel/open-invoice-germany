/** Einziger Ort, an dem Belegquellen das Netz erreichen: nur https, nur die Rechnernamen des Plugins, keine Weiterleitung. */
import { externalBytes, ExternalHttpError } from "@/lib/http/external";
import { PluginError, type PluginTransport } from "./types";

const DEFAULT_MAX_BYTES = 2 * 1024 * 1024;

/** Netzsperre: unter Vitest, NODE_ENV=test oder PLUGIN_NETWORK=0. */
export function pluginNetworkBlocked(): boolean {
  return Boolean(process.env.VITEST) || process.env.NODE_ENV === "test" || process.env.PLUGIN_NETWORK === "0";
}

export function assertAllowedPluginUrl(url: string, hosts: ReadonlySet<string>): void {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    throw new PluginError("NETWORK_BLOCKED");
  }
  if (u.protocol !== "https:" || u.username || u.password || u.port || !hosts.has(u.hostname)) throw new PluginError("NETWORK_BLOCKED");
}

/** `fetchImpl` nur fuer Tests; ohne ihn gilt die Netzsperre. */
export function createPluginTransport(hosts: ReadonlySet<string>, fetchImpl?: typeof fetch): PluginTransport {
  return async (req) => {
    if (!fetchImpl && pluginNetworkBlocked()) throw new PluginError("NETWORK_BLOCKED");
    assertAllowedPluginUrl(req.url, hosts);
    try {
      return await externalBytes(req.url, {
        method: req.method,
        ...(req.headers ? { headers: req.headers } : {}),
        ...(req.body !== undefined ? { body: req.body } : {}),
        timeoutMs: 30_000,
        maxBytes: req.maxBytes ?? DEFAULT_MAX_BYTES,
        ...(fetchImpl ? { fetchImpl } : {}),
      });
    } catch (e) {
      if (e instanceof ExternalHttpError) throw new PluginError(e.message.startsWith("Antwort zu gross") ? "TOO_LARGE" : "NETWORK_FAILED");
      throw e;
    }
  };
}
