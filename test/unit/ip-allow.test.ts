/** Erlaubte Absenderadressen von API-Schluesseln: Schreibweisen, Netze und sicheres Verhalten bei Unbekanntem. */
import { describe, expect, it } from "vitest";
import { isIpAllowed, isIpEntryWithin, normalizeIpEntry, parseIpList } from "@/lib/net/ip-allow";

describe("normalizeIpEntry", () => {
  it.each([
    ["203.0.113.7", "203.0.113.7"],
    [" 203.0.113.0/24 ", "203.0.113.0/24"],
    ["203.0.113.7/32", "203.0.113.7"],
    ["2001:DB8::1", "2001:db8::1"],
    ["2001:db8::/48", "2001:db8::/48"],
    ["::ffff:203.0.113.7", "203.0.113.7"],
  ])("%s -> %s", (input, out) => expect(normalizeIpEntry(input)).toBe(out));

  it.each(["", "beispiel.example", "203.0.113", "203.0.113.256", "203.0.113.07", "0.0.0.0/0", "::/0", "203.0.113.0/33", "203.0.113.0/24/1", "2001:db8::1::2", "1:2:3:4:5:6:7", "fe80::1%eth0", "2001:db8::/129", "203.0.113.0/", "::ffff:1.2.3.256"])("lehnt %j ab", (bad) =>
    expect(normalizeIpEntry(bad)).toBeNull(),
  );
});

describe("isIpAllowed", () => {
  it("ohne Liste von ueberall, mit Liste nie bei unbekannter Adresse", () => {
    expect(isIpAllowed(null, null)).toBe(true);
    expect(isIpAllowed(null, ["203.0.113.7"])).toBe(false);
    expect(isIpAllowed("unsinn", ["203.0.113.7"])).toBe(false);
    expect(isIpAllowed("203.0.113.7", [])).toBe(false);
  });

  it("vergleicht Netze bitgenau", () => {
    expect(isIpAllowed("203.0.113.63", ["203.0.113.0/26"])).toBe(true);
    expect(isIpAllowed("203.0.113.64", ["203.0.113.0/26"])).toBe(false);
    expect(isIpAllowed("2001:db8:0:ffff::1", ["2001:db8::/48"])).toBe(true);
    expect(isIpAllowed("2001:db8:1::1", ["2001:db8::/48"])).toBe(false);
  });

  it("IPv4 in IPv6-Schreibweise ist dieselbe Adresse, ein IPv6-Netz trifft keine IPv4", () => {
    expect(isIpAllowed("::ffff:203.0.113.7", ["203.0.113.7"])).toBe(true);
    expect(isIpAllowed("203.0.113.7", ["2001:db8::/32"])).toBe(false);
  });
});

it("isIpEntryWithin: nur gleich gross oder kleiner", () => {
  expect(isIpEntryWithin("203.0.113.7", ["203.0.113.0/24"])).toBe(true);
  expect(isIpEntryWithin("203.0.113.0/25", ["203.0.113.0/24"])).toBe(true);
  expect(isIpEntryWithin("203.0.112.0/23", ["203.0.113.0/24"])).toBe(false);
  expect(isIpEntryWithin("198.51.100.1", ["203.0.113.0/24"])).toBe(false);
});

it("parseIpList: NULL = keine Sperre, Unlesbares = niemand", () => {
  expect(parseIpList(null)).toBeNull();
  expect(parseIpList("kaputt")).toEqual([]);
  expect(parseIpList('{"a":1}')).toEqual([]);
  expect(parseIpList('["203.0.113.7",5]')).toEqual(["203.0.113.7"]);
});
