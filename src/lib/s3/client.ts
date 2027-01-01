/**
 * Die wenigen S3-Aufrufe, die das zweite Archiv braucht: ablegen (mit Sperre), ansehen, lesen, Sperre verlaengern, Einstellung des
 * Buckets lesen. Loeschen gibt es nur fuer den Verbindungstest, der zeigt, dass der Speicher es ablehnt.
 */
import { createHash } from "node:crypto";
import { signS3Request, canonicalQuery, encodeS3, encodeS3Path, type S3Credentials } from "./sign";
import { S3Error, type LockMode, type ObjectInfo, type ObjectLock, type S3ErrorCode, type S3Response, type S3Target, type S3Transport } from "./types";

const SMALL = 64 * 1024;
const sha256Hex = (b: Buffer | string): string => createHash("sha256").update(b).digest("hex");
const md5 = (b: Buffer): string => createHash("md5").update(b).digest("base64");

const BY_CODE: Readonly<Record<string, S3ErrorCode>> = {
  InvalidAccessKeyId: "LOGIN_FAILED",
  SignatureDoesNotMatch: "LOGIN_FAILED",
  InvalidToken: "LOGIN_FAILED",
  RequestTimeTooSkewed: "CLOCK_SKEW",
  AccessDenied: "RIGHTS_MISSING",
  NoSuchBucket: "BUCKET_MISSING",
  NoSuchKey: "NOT_FOUND",
  NoSuchVersion: "NOT_FOUND",
  AuthorizationHeaderMalformed: "REGION_WRONG",
  PermanentRedirect: "REDIRECT",
  ObjectLockConfigurationNotFoundError: "LOCK_MISSING",
  SlowDown: "BUSY",
  ServiceUnavailable: "BUSY",
  InternalError: "BUSY",
};

/** Kurzes, von S3 vorgegebenes Kennwort des Fehlers; der Text der Antwort wird nie weitergereicht. */
function s3Code(res: S3Response): string {
  return /<Code>([A-Za-z]{1,60})<\/Code>/.exec(res.body.toString("utf8", 0, 4000))?.[1] ?? "";
}

function errorOf(res: S3Response): S3Error {
  const code = s3Code(res);
  const known = BY_CODE[code];
  if (known) return new S3Error(known);
  if (code === "InvalidRequest" && /object.?lock/i.test(res.body.toString("utf8", 0, 4000))) return new S3Error("LOCK_MISSING");
  if (res.status >= 300 && res.status < 400) return new S3Error("REDIRECT");
  if (res.status === 401) return new S3Error("LOGIN_FAILED");
  if (res.status === 403) return new S3Error("RIGHTS_MISSING");
  if (res.status === 404) return new S3Error("NOT_FOUND");
  if (res.status === 429 || res.status >= 500) return new S3Error("BUSY");
  return new S3Error("ANSWER_INVALID");
}

/** Ohne Millisekunden, wie es auch die Werkzeuge der Anbieter senden. */
const isoSeconds = (d: Date): string => d.toISOString().replace(/\.\d{3}Z$/, "Z");

const isMode = (v: string | undefined): v is LockMode => v === "COMPLIANCE" || v === "GOVERNANCE";

function lockOf(h: Readonly<Record<string, string>>): ObjectLock | null {
  const mode = h["x-amz-object-lock-mode"];
  const until = new Date(h["x-amz-object-lock-retain-until-date"] ?? "");
  return isMode(mode) && !Number.isNaN(until.getTime()) ? { mode, until } : null;
}

const versionOf = (h: Readonly<Record<string, string>>): string | null => (h["x-amz-version-id"] && h["x-amz-version-id"] !== "null" ? h["x-amz-version-id"] : null);

export interface S3Client {
  /** true = Object Lock ist fuer den Bucket eingeschaltet, false = nicht, null = der Zugang darf es nicht sehen. */
  lockEnabled(): Promise<boolean | null>;
  put(key: string, body: Buffer, o: { contentType: string; lock: ObjectLock | null; meta?: Readonly<Record<string, string>> }): Promise<{ versionId: string | null }>;
  head(key: string, versionId: string | null): Promise<ObjectInfo>;
  get(key: string, versionId: string | null, maxBytes: number): Promise<Buffer>;
  extend(key: string, versionId: string | null, lock: ObjectLock): Promise<void>;
  /** Nur fuer den Verbindungstest: liefert false, wenn der Speicher das Loeschen dieser Fassung ablehnt. */
  tryDelete(key: string, versionId: string | null): Promise<boolean>;
}

export function createS3Client(target: S3Target, credentials: S3Credentials, http: S3Transport, clock: () => Date = () => new Date()): S3Client {
  const host = new URL(target.endpoint).host;
  const send = async (method: "GET" | "PUT" | "HEAD" | "DELETE", key: string, o: { query?: [string, string][]; headers?: Record<string, string>; body?: Buffer; maxBytes?: number } = {}): Promise<S3Response> => {
    const path = `/${encodeS3(target.bucket)}${key === "" ? "" : `/${encodeS3Path(key)}`}`;
    const query = o.query ?? [];
    const headers = signS3Request({ ...credentials, method, host, path, query, region: target.region, headers: o.headers ?? {}, payloadSha256: sha256Hex(o.body ?? ""), now: clock() });
    return http({ method, path, search: query.length === 0 ? "" : `?${canonicalQuery(query)}`, headers, body: o.body ?? null, maxBytes: o.maxBytes ?? SMALL });
  };
  const ok = (res: S3Response): S3Response => {
    if (res.status < 200 || res.status >= 300) throw errorOf(res);
    return res;
  };
  const version = (versionId: string | null): [string, string][] => (versionId === null ? [] : [["versionId", versionId]]);

  return {
    async lockEnabled() {
      const res = await send("GET", "", { query: [["object-lock", ""]] });
      if (res.status >= 200 && res.status < 300) return /<ObjectLockEnabled>\s*Enabled\s*<\/ObjectLockEnabled>/.test(res.body.toString("utf8"));
      const e = errorOf(res);
      if (e.code === "LOCK_MISSING" || e.code === "NOT_FOUND") return false;
      // Manche Zugaenge duerfen ablegen, aber die Einstellung nicht lesen; manche Anbieter kennen den Aufruf nicht.
      if (e.code === "RIGHTS_MISSING" || e.code === "ANSWER_INVALID" || res.status === 501) return null;
      throw e;
    },
    async put(key, body, o) {
      const meta = Object.fromEntries(Object.entries(o.meta ?? {}).map(([k, v]) => [`x-amz-meta-${k}`, v]));
      const lock: Record<string, string> = o.lock ? { "x-amz-object-lock-mode": o.lock.mode, "x-amz-object-lock-retain-until-date": isoSeconds(o.lock.until) } : {};
      const res = ok(await send("PUT", key, { body, headers: { "content-type": o.contentType, "content-md5": md5(body), ...lock, ...meta } }));
      return { versionId: versionOf(res.headers) };
    },
    async head(key, versionId) {
      const res = ok(await send("HEAD", key, { query: version(versionId) }));
      return { size: Number(res.headers["content-length"] ?? "-1"), versionId: versionOf(res.headers), lock: lockOf(res.headers) };
    },
    async get(key, versionId, maxBytes) {
      return ok(await send("GET", key, { query: version(versionId), maxBytes })).body;
    },
    async extend(key, versionId, lock) {
      const body = Buffer.from(`<Retention xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><Mode>${lock.mode}</Mode><RetainUntilDate>${isoSeconds(lock.until)}</RetainUntilDate></Retention>`, "utf8");
      ok(await send("PUT", key, { query: [["retention", ""], ...version(versionId)], body, headers: { "content-type": "application/xml", "content-md5": md5(body) } }));
    },
    async tryDelete(key, versionId) {
      const res = await send("DELETE", key, { query: version(versionId) });
      if (res.status >= 200 && res.status < 300) return true;
      const e = errorOf(res);
      if (e.code === "RIGHTS_MISSING" || e.code === "ANSWER_INVALID" || e.code === "LOCK_MISSING") return false;
      throw e;
    },
  };
}
