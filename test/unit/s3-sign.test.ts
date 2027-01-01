/** Anmeldung an S3: Vergleich mit einer Signatur aus botocore, dem Werkzeug von AWS selbst. */
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { canonicalQuery, encodeS3Path, signS3Request } from "@/lib/s3/sign";
import { parseS3Endpoint } from "@/lib/s3/transport";
import { lockEnd, lockYears, plannedLockEnd } from "@/domain/external-archive/period";

describe("S3-Anmeldung", () => {
  it("rechnet dieselbe Signatur wie botocore", () => {
    const h = signS3Request({
      accessKey: "AKIDTEST", secretKey: "geheimGEHEIM/+=", method: "PUT", host: "fsn1.example.test", path: "/rechnungen/archiv/RE%202027%2F1%20%28a%29.pdf", query: [["retention", ""], ["versionId", "abc+1"]], region: "fsn1",
      headers: { "Content-Type": "application/pdf", "x-amz-object-lock-mode": "GOVERNANCE" }, payloadSha256: createHash("sha256").update("hallo").digest("hex"), now: new Date("2027-01-02T03:04:05Z"),
    });
    expect(h.authorization).toBe("AWS4-HMAC-SHA256 Credential=AKIDTEST/20270102/fsn1/s3/aws4_request, SignedHeaders=content-type;host;x-amz-content-sha256;x-amz-date;x-amz-object-lock-mode, Signature=63ed38246b86095504bbe932990f4ef12b6686f7726b55483654d78a6f5019bf");
  });
  it("kodiert Pfad und Abfrage wie vorgeschrieben", () => {
    expect(encodeS3Path("archiv/RE 1 (a)'ä.pdf")).toBe("archiv/RE%201%20%28a%29%27%C3%A4.pdf");
    expect(canonicalQuery([["versionId", "a/b+c"], ["retention", ""]])).toBe("retention=&versionId=a%2Fb%2Bc");
  });
  it("nimmt nur eine https-Adresse ohne Pfad und Anmeldung", () => {
    expect(parseS3Endpoint("https://fsn1.your-objectstorage.com/")).toBe("https://fsn1.your-objectstorage.com");
    for (const bad of ["http://s3.example.com", "https://a:b@s3.example.com", "https://s3.example.com/bucket", "https://s3.example.com/?x=1", "quatsch"]) expect(() => parseS3Endpoint(bad)).toThrow();
  });
});

describe("Sperrfrist", () => {
  const now = new Date("2027-06-01T10:00:00Z");
  it("laeuft ab Ende des Jahres nach § 147 AO, endet um Mitternacht in Berlin", () => {
    expect([lockYears("INVOICE"), lockYears("DUNNING"), lockYears("JOURNAL")]).toEqual([8, 6, 10]);
    expect(lockEnd(2026, 8).toISOString()).toBe("2034-12-31T23:00:00.000Z");
    expect(plannedLockEnd("INVOICE", 2026, new Set(), now)).toEqual(lockEnd(2026, 8));
  });
  it("ein angehaltenes Jahr bleibt mindestens bis Ende des naechsten Jahres gesperrt, nie kuerzer", () => {
    expect(plannedLockEnd("INVOICE", 2015, new Set([2015]), now).toISOString()).toBe("2028-12-31T23:00:00.000Z");
    expect(plannedLockEnd("INVOICE", 2026, new Set([2026]), now)).toEqual(lockEnd(2026, 8));
  });
});
