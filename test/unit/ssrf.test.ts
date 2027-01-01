/**
 * Adressen, zu denen die Anwendung nie eine Verbindung aufbaut: die gemeinsame Sperrliste (src/lib/net/address-guard.ts) und
 * ihre Anwendung auf Webhook-Ziele und Angaben von KI-Programmen (assertPublicHttpsUrl).
 */
import { describe, it, expect } from "vitest";
import { assertPublicHttpsUrl, SsrfBlockedError } from "@/domain/webhook/ssrf";
import { isBlockedAddress } from "@/lib/net/address-guard";

describe("IPv4", () => {
  it("CGNAT 100.64.0.0/10 wird blockiert", () => {
    expect(isBlockedAddress("100.64.0.1")).toBe(true);
    expect(isBlockedAddress("100.100.100.100")).toBe(true); // Mitte des Bereichs
    expect(isBlockedAddress("100.127.255.254")).toBe(true); // oberes Ende
  });

  it("Adressen knapp ausserhalb 100.64.0.0/10 werden NICHT blockiert", () => {
    expect(isBlockedAddress("100.63.255.255")).toBe(false);
    expect(isBlockedAddress("100.128.0.0")).toBe(false);
  });

  it("Benchmarking 198.18.0.0/15 wird blockiert", () => {
    expect(isBlockedAddress("198.18.0.1")).toBe(true);
    expect(isBlockedAddress("198.19.255.254")).toBe(true);
  });

  it("Adressen knapp ausserhalb 198.18.0.0/15 werden NICHT blockiert", () => {
    expect(isBlockedAddress("198.17.255.255")).toBe(false);
    expect(isBlockedAddress("198.20.0.0")).toBe(false);
  });

  it("bekannte oeffentliche Adresse bleibt erlaubt", () => {
    expect(isBlockedAddress("93.184.216.34")).toBe(false);
  });
});

describe("IPv6", () => {
  it(":: (unspezifiziert) wird blockiert", () => {
    expect(isBlockedAddress("::")).toBe(true);
  });

  it("64:ff9b::/96 (NAT64) wird blockiert", () => {
    expect(isBlockedAddress("64:ff9b::c000:0201")).toBe(true);
    expect(isBlockedAddress("64:ff9b::1")).toBe(true);
  });

  it("2002::/16 (6to4) wird blockiert", () => {
    expect(isBlockedAddress("2002:c000:0201::1")).toBe(true);
    expect(isBlockedAddress("2002::1")).toBe(true);
  });

  it("fe80::/10 (Link-Local) wird per Bitbereich blockiert — innerhalb der Grenzen", () => {
    expect(isBlockedAddress("fe80::1")).toBe(true);
    expect(isBlockedAddress("febf::1")).toBe(true); // oberes Ende von fe80::/10
    expect(isBlockedAddress("fe80:0:0:0:0:0:0:1")).toBe(true); // vollstaendig ausgeschrieben
  });

  it("Adressen knapp ausserhalb fe80::/10 werden NICHT blockiert (Bitbereich statt String-Praefix)", () => {
    expect(isBlockedAddress("fe7f::1")).toBe(false);
    expect(isBlockedAddress("fec0::1")).toBe(false);
  });

  it("::1 (Loopback) und fc00::/7 (ULA) bleiben blockiert (Bestandsverhalten)", () => {
    expect(isBlockedAddress("::1")).toBe(true);
    expect(isBlockedAddress("fc00::1")).toBe(true);
    expect(isBlockedAddress("fd12:3456::1")).toBe(true);
  });

  it("IPv4-mapped IPv6 nutzt weiterhin die IPv4-Pruefung (inkl. neuer Bereiche)", () => {
    expect(isBlockedAddress("::ffff:100.64.0.1")).toBe(true);
    expect(isBlockedAddress("::ffff:93.184.216.34")).toBe(false);
  });

  it("bekannte oeffentliche IPv6-Adresse bleibt erlaubt", () => {
    expect(isBlockedAddress("2606:4700:4700::1111")).toBe(false);
  });
});

describe("assertPublicHttpsUrl", () => {
  const check = (address: string) => assertPublicHttpsUrl("https://ziel.example/hook", { lookupImpl: (async () => [{ address, family: address.includes(":") ? 6 : 4 }]) as never });

  it("nutzt dieselbe Sperrliste wie alle anderen ausgehenden Verbindungen", async () => {
    for (const a of ["10.0.0.1", "169.254.169.254", "192.0.0.192", "224.0.0.1", "240.0.0.1", "::1", "ff02::1", "64:ff9b:1::1", "2001::1", "::ffff:7f00:1", "::ffff:10.0.0.1", "fd00::1"]) await expect(check(a), a).rejects.toBeInstanceOf(SsrfBlockedError);
    for (const a of ["93.184.216.34", "2606:4700:4700::1111"]) await expect(check(a), a).resolves.toBeUndefined();
  });
});
