import { createHash } from "node:crypto";
import { describe, it, expect } from "vitest";
import { computeEntryHash, computeStoredEntryHash, verifyChain, canonicalize, type ChainEntry, type ChangeLogPayload } from "@/domain/changelog";

function buildChain(payloads: ChangeLogPayload[]): ChainEntry[] {
  let prev = "";
  const entries: ChainEntry[] = [];
  for (const payload of payloads) {
    const hash = computeEntryHash(prev, payload);
    entries.push({ prevHash: prev, hash, payload });
    prev = hash;
  }
  return entries;
}

const payloads: ChangeLogPayload[] = [
  { entity: "INVOICE", entityId: "a", action: "CREATE", actor: "system", at: "2026-06-09T00:00:00.000Z", diff: { x: 1 } },
  { entity: "INVOICE", entityId: "a", action: "FINALIZE", actor: "system", at: "2026-06-09T00:00:01.000Z", diff: { number: "RE-2026-0001" } },
];

describe("changelog hash-chain", () => {
  it("kanonisiert schlüssel-stabil", () => {
    expect(canonicalize({ b: 1, a: 2 })).toBe(canonicalize({ a: 2, b: 1 }));
  });

  it("verifiziert eine intakte Kette", () => {
    expect(verifyChain(buildChain(payloads)).valid).toBe(true);
  });

  it("erkennt Manipulation eines Eintrags", () => {
    const entries = buildChain(payloads);
    entries[0] = { ...entries[0], payload: { ...entries[0].payload, diff: { x: 999 } } };
    const res = verifyChain(entries);
    expect(res.valid).toBe(false);
    expect(res.brokenIndex).toBe(0);
  });

  it("erkennt ein entferntes Glied (prevHash-Bruch)", () => {
    const entries = buildChain(payloads);
    expect(verifyChain([entries[1]]).valid).toBe(false);
  });

  // Feste Werte: Aendert sich einer davon, gelten bereits gespeicherte Protokolle als gebrochen.
  const diff = { b: 1, B: 2, a: 3, ä: 4, "a_b": 5, ab: 6, aa: 7, x10: 8, x2: 9, ß: 10, ss: 11, "9": 12, "10": 13 };
  const entry = { entity: "INVOICE", entityId: "x", action: "FINALIZE", actor: 'Jörg "J"', at: "2026-01-01T00:00:00.000Z" };

  it("Reihenfolge und Hash sind festgeschrieben und haengen nicht von der Spracheinstellung ab", () => {
    expect(canonicalize(diff)).toBe('{"10":13,"9":12,"a":3,"ä":4,"a_b":5,"aa":7,"ab":6,"b":1,"B":2,"ss":11,"ß":10,"x10":8,"x2":9}');
    expect(computeEntryHash("ab", { ...entry, diff })).toBe("884f36c6bb4b4cca4c15d1dabdd11e92033451a7fb1074a85caeb2a51205c6f6");
  });

  it("Hash ueber den gespeicherten Text stimmt ueberein und gilt auch bei anderer Sortierung", () => {
    expect(computeStoredEntryHash("ab", { ...entry, diffJson: canonicalize(diff) })).toBe(computeEntryHash("ab", { ...entry, diff }));
    // Daenisch sortiert "aa" hinter "z": der damals gebildete Hash gilt weiter, obwohl der Inhalt heute anders sortiert wuerde.
    const stored = '{"b":1,"aa":2}';
    const then = createHash("sha256").update(`ab\n{"action":"FINALIZE","actor":"Jörg \\"J\\"","at":"2026-01-01T00:00:00.000Z","diff":${stored},"entity":"INVOICE","entityId":"x"}`).digest("hex");
    expect(computeStoredEntryHash("ab", { ...entry, diffJson: stored })).toBe(then);
    expect(computeEntryHash("ab", { ...entry, diff: JSON.parse(stored) })).not.toBe(then);
  });
});
