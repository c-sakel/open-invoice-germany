/** Echter Transport nur gegen einen lokalen Testserver auf Loopback (kein fremdes Netz). */
import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { defaultExtractionTransport } from "@/lib/extraction/transport";
import { ExtractionError } from "@/domain/incoming/errors";

let server: http.Server;
let port = 0;
let seen: { method?: string; url?: string; auth?: string; body: string } = { body: "" };
let mode: "ok" | "redirect" | "big" | "slow" = "ok";

beforeAll(async () => {
  server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      seen = { method: req.method, url: req.url, auth: req.headers.authorization, body: Buffer.concat(chunks).toString("utf8") };
      if (mode === "redirect") {
        res.writeHead(302, { location: "http://127.0.0.1:1/x" });
        return res.end();
      }
      if (mode === "big") return res.end("x".repeat(5_000));
      if (mode === "slow") return; // nie antworten
      res.writeHead(200, { "content-type": "application/json" });
      res.end('{"ok":true}');
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  port = (server.address() as AddressInfo).port;
});
afterAll(() => {
  server.closeAllConnections();
  server.close();
});

const env = () => ({ EXTRACTION_LOCAL_HOSTS: `127.0.0.1:${port}` });
const req = (over: Record<string, unknown> = {}) => ({
  url: `http://127.0.0.1:${port}/v1/chat/completions`,
  headers: { "Content-Type": "application/json", Authorization: "Bearer k" },
  body: '{"a":1}',
  timeoutMs: 2_000,
  maxRequestBytes: 1_000,
  maxResponseBytes: 1_000,
  ...over,
});
const codeOf = async (fn: () => Promise<unknown>): Promise<string | null> => {
  try {
    await fn();
    return null;
  } catch (e) {
    return e instanceof ExtractionError ? e.code : "OTHER";
  }
};

describe("Auslese-Transport (lokal)", () => {
  it("sendet POST mit Pfad, Schluessel und Koerper und liefert Status und Antwort", async () => {
    mode = "ok";
    const r = await defaultExtractionTransport({ env: env() })(req());
    expect(r).toEqual({ status: 200, body: '{"ok":true}' });
    expect(seen).toEqual({ method: "POST", url: "/v1/chat/completions", auth: "Bearer k", body: '{"a":1}' });
  });

  it("folgt keiner Weiterleitung", async () => {
    mode = "redirect";
    const r = await defaultExtractionTransport({ env: env() })(req());
    expect(r.status).toBe(302);
  });

  it("uebergrosse Antwort -> TOO_LARGE, Zeitueberschreitung -> TIMEOUT", async () => {
    mode = "big";
    expect(await codeOf(() => defaultExtractionTransport({ env: env() })(req({ maxResponseBytes: 100 })))).toBe("TOO_LARGE");
    mode = "slow";
    expect(await codeOf(() => defaultExtractionTransport({ env: env() })(req({ timeoutMs: 150 })))).toBe("TIMEOUT");
  });

  it("Host nicht in der Liste -> HOST_NOT_ALLOWED, Netzsperre -> NETWORK_BLOCKED", async () => {
    expect(await codeOf(() => defaultExtractionTransport({ env: { EXTRACTION_LOCAL_HOSTS: "127.0.0.1:1" } })(req()))).toBe("HOST_NOT_ALLOWED");
    expect(await codeOf(() => defaultExtractionTransport({ env: { ...env(), EXTRACTION_NETWORK: "0" } })(req()))).toBe("NETWORK_BLOCKED");
  });
});
