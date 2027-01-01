/** S3-Speicher im Arbeitsspeicher: Fassungen, Object Lock und die Fehler, die echte Anbieter melden. */
import { createHash } from "node:crypto";
import type { S3Request, S3Response, S3Transport } from "@/lib/s3/types";

interface Version {
  id: string;
  body: Buffer;
  mode: string | null;
  until: Date | null;
}

const answer = (status: number, body = "", headers: Record<string, string> = {}): S3Response => ({ status, headers, body: Buffer.from(body) });
const fault = (status: number, code: string): S3Response => answer(status, `<?xml version="1.0"?><Error><Code>${code}</Code><Message>x</Message></Error>`);

export class FakeS3 {
  readonly objects = new Map<string, Version[]>();
  requests: S3Request[] = [];
  /** Bucket ohne Object Lock. */
  lockable = true;
  /** Speicher, der die Sperre annimmt, aber nicht beachtet. */
  ignoresLock = false;
  /** Antwort statt der normalen, z. B. 503. */
  intercept: ((req: S3Request) => S3Response | null) | null = null;
  private seq = 0;

  readonly http = (): S3Transport => (req) => {
    this.requests.push(req);
    return Promise.resolve(this.intercept?.(req) ?? this.handle(req));
  };

  keys(part = ""): string[] {
    return [...this.objects.keys()].filter((k) => k.includes(part)).sort();
  }
  text(key: string): string {
    return this.latest(key).body.toString("utf8");
  }
  latest(key: string): Version {
    return this.objects.get(key)!.at(-1)!;
  }

  private handle(req: S3Request): S3Response {
    if (!/^AWS4-HMAC-SHA256 Credential=AKID\//.test(req.headers.authorization ?? "")) return fault(403, "InvalidAccessKeyId");
    const q = new URLSearchParams(req.search);
    const [, bucket, ...rest] = req.path.split("/").map(decodeURIComponent);
    if (bucket !== "archiv") return fault(404, "NoSuchBucket");
    const key = rest.join("/");
    if (q.has("object-lock")) return this.lockable ? answer(200, "<ObjectLockConfiguration><ObjectLockEnabled>Enabled</ObjectLockEnabled></ObjectLockConfiguration>") : fault(404, "ObjectLockConfigurationNotFoundError");
    if (req.method === "PUT" && !q.has("retention")) {
      const mode = req.headers["x-amz-object-lock-mode"] ?? null;
      if (mode !== null && !this.lockable) return fault(400, "InvalidRequest");
      if (req.headers["content-md5"] !== createHash("md5").update(req.body!).digest("base64")) return fault(400, "BadDigest");
      const v: Version = { id: `v${++this.seq}`, body: req.body!, mode, until: mode === null ? null : new Date(req.headers["x-amz-object-lock-retain-until-date"]!) };
      this.objects.set(key, this.lockable ? [...(this.objects.get(key) ?? []), v] : [v]);
      return answer(200, "", this.lockable ? { "x-amz-version-id": v.id } : {});
    }
    const all = this.objects.get(key) ?? [];
    const v = q.get("versionId") ? all.find((x) => x.id === q.get("versionId")) : all.at(-1);
    if (!v) return req.method === "HEAD" ? answer(404) : fault(404, "NoSuchKey");
    if (req.method === "PUT") {
      const until = new Date(/<RetainUntilDate>([^<]+)</.exec(req.body!.toString())![1]!);
      if (v.until !== null && until < v.until) return fault(403, "AccessDenied");
      v.until = until;
      return answer(200);
    }
    if (req.method === "DELETE") {
      if (v.until !== null && !this.ignoresLock) return fault(403, "AccessDenied");
      this.objects.set(key, all.filter((x) => x !== v));
      return answer(204);
    }
    const headers: Record<string, string> = { "content-length": String(v.body.length), "x-amz-version-id": v.id, ...(v.mode && v.until ? { "x-amz-object-lock-mode": v.mode, "x-amz-object-lock-retain-until-date": v.until.toISOString() } : {}) };
    return { status: 200, headers, body: req.method === "HEAD" ? Buffer.alloc(0) : v.body };
  }
}
