/**
 * Einziger Netzpunkt der KI-Auslesung. Gesperrt unter Vitest, NODE_ENV=test und EXTRACTION_NETWORK=0.
 * Host einmal aufgeloest und geprueft, Verbindung auf die geprueften Adresse gepinnt, keine Weiterleitungen,
 * Frist, Anfrage- und Antwortgroesse begrenzt. Fehler nur als `ExtractionError`; Antwortinhalte erscheinen nirgends.
 */
import http from "node:http";
import https from "node:https";
import { ExtractionError } from "@/domain/incoming/errors";
import { resolveExtractionEndpoint, type LookupFn } from "./hosts";
import type { ExtractionTransport } from "./types";

type Env = Readonly<Record<string, string | undefined>>;

export function extractionNetworkBlocked(env: Env = process.env): boolean {
  return Boolean(env.VITEST) || env.NODE_ENV === "test" || env.EXTRACTION_NETWORK === "0";
}

export function defaultExtractionTransport(opts: { env?: Env; lookup?: LookupFn } = {}): ExtractionTransport {
  return async (req) => {
    const env = opts.env ?? process.env;
    if (extractionNetworkBlocked(env)) throw new ExtractionError("NETWORK_BLOCKED");
    const payload = Buffer.from(req.body, "utf8");
    if (payload.length > req.maxRequestBytes) throw new ExtractionError("TOO_LARGE");
    let target: Awaited<ReturnType<typeof resolveExtractionEndpoint>>;
    try {
      target = await resolveExtractionEndpoint(req.url, { env, ...(opts.lookup ? { lookup: opts.lookup } : {}) });
    } catch (e) {
      if (e instanceof ExtractionError) throw e;
      throw new ExtractionError("HOST_NOT_ALLOWED");
    }
    const path = new URL(req.url).pathname;
    return new Promise((resolve, reject) => {
      let settled = false;
      let request: http.ClientRequest | null = null;
      const finish = (err: ExtractionError | null, value?: { status: number; body: string }): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (err) {
          request?.destroy();
          reject(err);
        } else {
          resolve(value ?? { status: 0, body: "" });
        }
      };
      const timer = setTimeout(() => finish(new ExtractionError("TIMEOUT")), req.timeoutMs);
      const isIp = /^[\d.]+$/.test(target.hostname) || target.hostname.includes(":");
      const options: https.RequestOptions = {
        host: target.hostname,
        port: target.port,
        path,
        method: "POST",
        headers: { ...req.headers, "Content-Length": String(payload.length) },
        // Feste, vorher geprueften Adresse; kein erneutes DNS.
        lookup: (_host, o, callback) => {
          if (o.all) callback(null, [{ address: target.address, family: target.family }]);
          else callback(null, target.address, target.family);
        },
        agent: false,
        ...(target.protocol === "https" ? { minVersion: "TLSv1.2", rejectUnauthorized: true, ...(isIp ? {} : { servername: target.hostname }) } : {}),
      };
      const onResponse = (res: http.IncomingMessage): void => {
        const status = res.statusCode ?? 0;
        const declared = Number(res.headers["content-length"]);
        if (Number.isFinite(declared) && declared > req.maxResponseBytes) {
          res.destroy();
          return finish(new ExtractionError("TOO_LARGE"));
        }
        const chunks: Buffer[] = [];
        let size = 0;
        res.on("data", (chunk: Buffer) => {
          size += chunk.length;
          if (size > req.maxResponseBytes) {
            res.destroy();
            return finish(new ExtractionError("TOO_LARGE"));
          }
          chunks.push(chunk);
        });
        res.on("end", () => finish(null, { status, body: Buffer.concat(chunks).toString("utf8") }));
        res.on("error", () => finish(new ExtractionError("SERVER")));
        res.on("aborted", () => finish(new ExtractionError("SERVER")));
      };
      try {
        request = target.protocol === "https" ? https.request(options, onResponse) : http.request(options, onResponse);
      } catch {
        return finish(new ExtractionError("SERVER"));
      }
      request.on("error", (err: NodeJS.ErrnoException) => finish(new ExtractionError(err.code === "ETIMEDOUT" ? "TIMEOUT" : "SERVER")));
      request.end(payload);
    });
  };
}
