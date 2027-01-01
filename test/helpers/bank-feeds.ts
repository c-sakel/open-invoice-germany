/** Attrappen der Dienste hinter dem Kontoabruf: erfundene Konten und Umsaetze, nie ein Netz. */
import { createCipheriv, createPublicKey, diffieHellman, generateKeyPairSync, hkdfSync, randomBytes, type KeyObject } from "node:crypto";
import type { FeedReply, FeedRequest, FeedTransport } from "@/domain/bank-feed/transport";

export const FEED_IBAN = "DE02120300000000202051";
export const FEED_IBAN_2 = "DE02500105170137075030";

/** Umschlag wie ihn der Dienst liefert (Gegenstueck zu `openEnvelope`). */
export function seal(publicKey: KeyObject, value: unknown): string {
  const eph = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const jwk = eph.publicKey.export({ format: "jwk" });
  const point = Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x!, "base64url"), Buffer.from(jwk.y!, "base64url")]);
  const key = Buffer.from(hkdfSync("sha256", diffieHellman({ privateKey: eph.privateKey, publicKey }), Buffer.alloc(32), "bank.core.ci/zk/v1", 32));
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  const body = Buffer.concat([cipher.update(JSON.stringify(value), "utf8"), cipher.final()]);
  return Buffer.concat([Buffer.from([1]), point, nonce, cipher.getAuthTag(), body]).toString("base64");
}

export function keyFile(over: { apiBaseUrl?: string; scheme?: string } = {}): { text: string; publicKey: KeyObject } {
  const pair = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const privateKey = pair.privateKey.export({ type: "pkcs8", format: "der" }).toString("base64");
  const text = JSON.stringify({
    service: "open-banking.io",
    apiBaseUrl: over.apiBaseUrl ?? "https://open-banking.io",
    apiKey: "test-schluessel-0001",
    encryptionKey: { scheme: over.scheme ?? "ecdh-p256-hkdf-aes-256-gcm", curve: "P-256", privateKeyFormat: "pkcs8", privateKey },
  });
  return { text, publicKey: createPublicKey(pair.privateKey) };
}

/** Transport, der je Pfad (ohne Abfrageteil) eine Antwort gibt und die Anfragen festhaelt. */
export function fakeTransport(answer: (path: string, req: FeedRequest, url: URL) => FeedReply | unknown): { transport: FeedTransport; requests: FeedRequest[] } {
  const requests: FeedRequest[] = [];
  const transport: FeedTransport = async (req) => {
    requests.push(req);
    const url = new URL(req.url);
    const a = answer(url.pathname, req, url);
    return typeof a === "object" && a !== null && "status" in a && "json" in a ? (a as FeedReply) : { status: 200, json: a };
  };
  return { transport, requests };
}
