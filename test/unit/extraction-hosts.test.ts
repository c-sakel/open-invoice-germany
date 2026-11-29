import { describe, expect, it } from "vitest";
import { endpointHostLabel, parseExtractionEndpoint, resolveExtractionEndpoint } from "@/lib/extraction/hosts";
import { ExtractionError } from "@/domain/incoming/errors";

const pub = { EXTRACTION_HOSTS: "api.dienst.example, Andere.Example:8443" };
const local = { EXTRACTION_LOCAL_HOSTS: "localhost:11434,127.0.0.1:8080,[::1]:8080,modell.lan" };

const codeOf = (fn: () => unknown): string | null => {
  try {
    fn();
    return null;
  } catch (e) {
    return e instanceof ExtractionError ? e.code : "OTHER";
  }
};
const asyncCode = async (fn: () => Promise<unknown>): Promise<string | null> => {
  try {
    await fn();
    return null;
  } catch (e) {
    return e instanceof ExtractionError ? e.code : "OTHER";
  }
};
const lookupTo = (address: string, family = 4) => async () => [{ address, family }];

describe("Auslese-Host: Freigabe", () => {
  it("leere oder fehlende Listen erlauben nichts", () => {
    expect(codeOf(() => parseExtractionEndpoint("https://api.dienst.example/v1", {}))).toBe("HOST_NOT_ALLOWED");
    expect(codeOf(() => parseExtractionEndpoint("https://api.dienst.example/v1", { EXTRACTION_HOSTS: "", EXTRACTION_LOCAL_HOSTS: " " }))).toBe("HOST_NOT_ALLOWED");
  });

  it("https-Host aus der oeffentlichen Liste ist erlaubt", () => {
    const p = parseExtractionEndpoint("https://api.dienst.example/v1/", pub);
    expect(p).toMatchObject({ protocol: "https", hostname: "api.dienst.example", port: 443, local: false, basePath: "/v1" });
  });

  it("http nur aus der LOCAL-Liste; oeffentliche Liste gilt nur fuer https", () => {
    expect(codeOf(() => parseExtractionEndpoint("http://api.dienst.example/v1", pub))).toBe("HOST_NOT_ALLOWED");
    expect(parseExtractionEndpoint("http://modell.lan/v1", local)).toMatchObject({ protocol: "http", port: 80, local: true });
  });

  it("Port muss exakt passen (Eintrag ohne Port = Standardport)", () => {
    expect(codeOf(() => parseExtractionEndpoint("https://api.dienst.example:8443/v1", pub))).toBe("HOST_NOT_ALLOWED");
    expect(codeOf(() => parseExtractionEndpoint("https://andere.example/v1", pub))).toBe("HOST_NOT_ALLOWED");
    expect(parseExtractionEndpoint("https://andere.example:8443/v1", pub).port).toBe(8443);
    expect(codeOf(() => parseExtractionEndpoint("http://localhost:11435/v1", local))).toBe("HOST_NOT_ALLOWED");
    expect(parseExtractionEndpoint("http://localhost:11434/v1", local).hostname).toBe("localhost");
  });

  it("Benutzerinfo, Query, Fragment, fremdes Schema und Steuerzeichen werden abgelehnt", () => {
    for (const u of [
      "https://user:pw@api.dienst.example/v1",
      "https://api.dienst.example/v1?x=1",
      "https://api.dienst.example/v1#f",
      "https://api.dienst.example/v1?",
      "ftp://api.dienst.example/v1",
      "https://api.dienst.example/v1 x",
      "https://api.dienst.example/%76%31",
      "nicht-eine-url",
    ]) {
      expect(codeOf(() => parseExtractionEndpoint(u, pub)), u).toBe("HOST_NOT_ALLOWED");
    }
  });

  it("Grossschreibung und Punkt am Ende werden normalisiert", () => {
    expect(parseExtractionEndpoint("https://API.Dienst.Example./v1", pub).hostname).toBe("api.dienst.example");
    expect(parseExtractionEndpoint("https://andere.example.:8443/v1", pub).port).toBe(8443);
  });

  it("Hostanzeige mit Port nur bei Nicht-Standardport", () => {
    expect(endpointHostLabel({ protocol: "https", hostname: "a.example", port: 443 })).toBe("a.example");
    expect(endpointHostLabel({ protocol: "http", hostname: "::1", port: 8080 })).toBe("[::1]:8080");
  });
});

describe("Auslese-Host: Aufloesung und Sperrliste", () => {
  it("oeffentlicher Eintrag, der auf 10.0.0.5 aufloest, ist verboten", async () => {
    expect(await asyncCode(() => resolveExtractionEndpoint("https://api.dienst.example/v1", { env: pub, lookup: lookupTo("10.0.0.5") }))).toBe("HOST_NOT_ALLOWED");
  });

  it("oeffentlicher Eintrag mit oeffentlicher Adresse ist erlaubt und liefert die geprueften Adresse", async () => {
    const r = await resolveExtractionEndpoint("https://api.dienst.example/v1", { env: pub, lookup: lookupTo("93.184.216.34") });
    expect(r).toMatchObject({ address: "93.184.216.34", family: 4, local: false });
  });

  it("eine gesperrte Adresse unter mehreren verbietet den Host", async () => {
    const lookup = async () => [
      { address: "93.184.216.34", family: 4 },
      { address: "169.254.169.254", family: 4 },
    ];
    expect(await asyncCode(() => resolveExtractionEndpoint("https://api.dienst.example/v1", { env: pub, lookup }))).toBe("HOST_NOT_ALLOWED");
  });

  it("oeffentlicher Eintrag, der auf Loopback (v4 oder v6) aufloest, ist verboten", async () => {
    expect(await asyncCode(() => resolveExtractionEndpoint("https://api.dienst.example/v1", { env: pub, lookup: lookupTo("127.0.0.1") }))).toBe("HOST_NOT_ALLOWED");
    expect(await asyncCode(() => resolveExtractionEndpoint("https://api.dienst.example/v1", { env: pub, lookup: lookupTo("::1", 6) }))).toBe("HOST_NOT_ALLOWED");
  });

  it("LOCAL-Eintrag mit 127.0.0.1, IPv6-Loopback und privater Adresse ist erlaubt", async () => {
    const a = await resolveExtractionEndpoint("http://127.0.0.1:8080/v1", { env: local });
    expect(a).toMatchObject({ address: "127.0.0.1", local: true });
    const b = await resolveExtractionEndpoint("http://[::1]:8080/v1", { env: local });
    expect(b).toMatchObject({ address: "::1", family: 6, local: true });
    const c = await resolveExtractionEndpoint("http://localhost:11434/v1", { env: local, lookup: lookupTo("127.0.0.1") });
    expect(c.address).toBe("127.0.0.1");
    const d = await resolveExtractionEndpoint("http://modell.lan/v1", { env: local, lookup: lookupTo("192.168.1.20") });
    expect(d.address).toBe("192.168.1.20");
  });

  it("http (LOCAL-Eintrag), der auf eine oeffentliche Adresse aufloest, ist verboten; privat/Loopback erlaubt", async () => {
    expect(await asyncCode(() => resolveExtractionEndpoint("http://modell.lan/v1", { env: local, lookup: lookupTo("93.184.216.34") }))).toBe("HOST_NOT_ALLOWED");
    const mixed = async () => [
      { address: "192.168.1.20", family: 4 },
      { address: "93.184.216.34", family: 4 },
    ];
    expect(await asyncCode(() => resolveExtractionEndpoint("http://modell.lan/v1", { env: local, lookup: mixed }))).toBe("HOST_NOT_ALLOWED");
    expect(await asyncCode(() => resolveExtractionEndpoint("http://modell.lan/v1", { env: local, lookup: lookupTo("10.1.2.3") }))).toBeNull();
    // https zu einem LOCAL-Eintrag mit oeffentlicher Adresse bleibt moeglich (verschluesselt).
    const https = { EXTRACTION_LOCAL_HOSTS: "modell.example" };
    expect(await asyncCode(() => resolveExtractionEndpoint("https://modell.example/v1", { env: https, lookup: lookupTo("93.184.216.34") }))).toBeNull();
  });

  it("auch LOCAL sperrt Link-Local/Metadaten und Multicast", async () => {
    expect(await asyncCode(() => resolveExtractionEndpoint("http://modell.lan/v1", { env: local, lookup: lookupTo("169.254.169.254") }))).toBe("HOST_NOT_ALLOWED");
    expect(await asyncCode(() => resolveExtractionEndpoint("http://modell.lan/v1", { env: local, lookup: lookupTo("224.0.0.1") }))).toBe("HOST_NOT_ALLOWED");
  });

  it("DNS-Fehler oder -Zeitueberschreitung verbieten den Host", async () => {
    const failing = async () => {
      throw new Error("ENOTFOUND");
    };
    expect(await asyncCode(() => resolveExtractionEndpoint("https://api.dienst.example/v1", { env: pub, lookup: failing }))).toBe("HOST_NOT_ALLOWED");
    const hanging = () => new Promise<never>(() => undefined);
    expect(await asyncCode(() => resolveExtractionEndpoint("https://api.dienst.example/v1", { env: pub, lookup: hanging, dnsTimeoutMs: 20 }))).toBe("HOST_NOT_ALLOWED");
  });
});
