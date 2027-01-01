/** Anmeldung an S3-Speichern nach AWS Signature Version 4 (nur Kopfzeilen, Nutzlast immer mit Pruefsumme). */
import { createHash, createHmac } from "node:crypto";

export interface S3Credentials {
  accessKey: string;
  secretKey: string;
}

export interface SignInput extends S3Credentials {
  method: string;
  /** Rechnername, mit Port, wenn er nicht 443 ist. */
  host: string;
  /** Schon kodierter Pfad. */
  path: string;
  query: readonly (readonly [string, string])[];
  region: string;
  headers: Readonly<Record<string, string>>;
  payloadSha256: string;
  now: Date;
}

const sha256 = (v: string): string => createHash("sha256").update(v, "utf8").digest("hex");
const hmac = (key: Buffer | string, v: string): Buffer => createHmac("sha256", key).update(v, "utf8").digest();

/** RFC 3986, wie S3 es verlangt: auch ! ' ( ) * werden kodiert. */
export const encodeS3 = (v: string): string => encodeURIComponent(v).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

export const encodeS3Path = (path: string): string => path.split("/").map(encodeS3).join("/");

export function canonicalQuery(query: SignInput["query"]): string {
  return query
    .map(([k, v]) => [encodeS3(k), encodeS3(v)] as const)
    .sort(([a, x], [b, y]) => (a < b ? -1 : a > b ? 1 : x < y ? -1 : x > y ? 1 : 0))
    .map(([k, v]) => `${k}=${v}`)
    .join("&");
}

/** Kopfzeilen samt `Authorization`; `host` setzt die Verbindung selbst. */
export function signS3Request(i: SignInput): Record<string, string> {
  const stamp = i.now.toISOString().replace(/[-:]|\.\d{3}/g, "");
  const day = stamp.slice(0, 8);
  const headers: Record<string, string> = { "x-amz-content-sha256": i.payloadSha256, "x-amz-date": stamp };
  for (const [k, v] of Object.entries(i.headers)) headers[k.toLowerCase()] = v.trim().replace(/ +/g, " ");
  const all = Object.entries({ ...headers, host: i.host }).sort(([a], [b]) => (a < b ? -1 : 1));
  const signed = all.map(([k]) => k).join(";");
  const canonical = [i.method, i.path, canonicalQuery(i.query), ...all.map(([k, v]) => `${k}:${v}`), "", signed, i.payloadSha256].join("\n");
  const scope = `${day}/${i.region}/s3/aws4_request`;
  const key = hmac(hmac(hmac(hmac(`AWS4${i.secretKey}`, day), i.region), "s3"), "aws4_request");
  const signature = createHmac("sha256", key).update(["AWS4-HMAC-SHA256", stamp, scope, sha256(canonical)].join("\n"), "utf8").digest("hex");
  return { ...headers, authorization: `AWS4-HMAC-SHA256 Credential=${i.accessKey}/${scope}, SignedHeaders=${signed}, Signature=${signature}` };
}
