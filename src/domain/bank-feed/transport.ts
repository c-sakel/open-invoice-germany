/**
 * Netzzugang der Dienste: nur https, nur der feste Rechnername des Dienstes, keine Weiterleitung, Groesse und Laufzeit
 * begrenzt (`createPluginTransport`). Fehler nur als fester Code. Unter Vitest, NODE_ENV=test, PLUGIN_NETWORK=0 oder
 * FINTS_NETWORK=0 geht nichts hinaus.
 */
import { createPluginTransport } from "@/lib/plugin/transport";
import { PluginError } from "@/lib/plugin/types";
import { fintsNetworkBlocked } from "@/lib/fints/url-guard";
import { FeedError } from "./provider";

const MAX_BYTES = 12 * 1024 * 1024;

export interface FeedRequest {
  method: "GET" | "POST";
  url: string;
  headers?: Record<string, string>;
  body?: string;
}

export interface FeedReply {
  status: number;
  json: unknown;
}

export type FeedTransport = (req: FeedRequest) => Promise<FeedReply>;

export function createFeedTransport(host: string, fetchImpl?: typeof fetch): FeedTransport {
  const send = createPluginTransport(new Set([host]), fetchImpl);
  return async (req) => {
    if (!fetchImpl && fintsNetworkBlocked()) throw new FeedError("NETWORK_BLOCKED");
    let res;
    try {
      res = await send({ ...req, maxBytes: MAX_BYTES });
    } catch (e) {
      if (!(e instanceof PluginError)) throw e;
      throw new FeedError(e.code === "NETWORK_BLOCKED" ? "NETWORK_BLOCKED" : e.code === "TOO_LARGE" ? "TOO_LARGE" : "SERVICE_UNREACHABLE");
    }
    let json: unknown = null;
    try {
      json = JSON.parse(Buffer.from(res.bytes).toString("utf8"));
    } catch {
      // Fehlerseiten sind kein JSON; der Aufrufer entscheidet nach dem Status.
      if (res.status >= 200 && res.status < 300) throw new FeedError("SERVICE_ANSWER");
    }
    return { status: res.status, json };
  };
}
