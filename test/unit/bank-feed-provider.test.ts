import { describe, expect, it, vi } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { getBankFeedProvider } from "@/domain/bank-feed/registry";
import type { FintsSession, FintsStep, FintsCamtResult } from "@/lib/fints/client";

function fakeSession(step: FintsStep<FintsCamtResult>): { session: FintsSession; fetchCamt: ReturnType<typeof vi.fn> } {
  const fetchCamt = vi.fn(async () => step);
  const session = { fetchCamt } as unknown as FintsSession;
  return { session, fetchCamt };
}

describe("BankFeedProvider", () => {
  it("liefert nur FINTS, unbekannte Art wirft", () => {
    expect(getBankFeedProvider("FINTS").kind).toBe("FINTS");
    expect(() => getBankFeedProvider("OTHER")).toThrow();
    expect(() => getBankFeedProvider("")).toThrow();
  });

  it("reicht den SCA-Schritt unveraendert durch", async () => {
    const step: FintsStep<FintsCamtResult> = { kind: "sca", challenge: { kind: "decoupled" } as never };
    const { session, fetchCamt } = fakeSession(step);
    const out = await getBankFeedProvider("FINTS").fetch(session, "DE02120300000000202051", "2460-01-01", "2460-01-31");
    expect(out).toBe(step);
    expect(fetchCamt).toHaveBeenCalledWith("DE02120300000000202051", "2460-01-01", "2460-01-31");
  });

  it("reicht fertige Ergebnisse unveraendert durch", async () => {
    const step: FintsStep<FintsCamtResult> = { kind: "done", value: { documents: [new Uint8Array([1])], bytes: 1, from: "2460-01-05" }, scaUsed: true, bankCodes: ["0020"] };
    const { session } = fakeSession(step);
    expect(await getBankFeedProvider("FINTS").fetch(session, "x", "a", "b")).toBe(step);
  });

  it("statisch: genau eine FinTS-Implementierung, run.ts nutzt nur die Registry, importBankDocuments einzige Senke", () => {
    const dir = join(process.cwd(), "src/domain/bank-feed");
    expect(readdirSync(dir).sort()).toEqual(["amount.ts", "fints-provider.ts", "open-banking-io.ts", "paypal-feed.ts", "provider.ts", "registry.ts", "transport.ts"]);
    const impls = readdirSync(dir).filter((f) => /implements BankFeedProvider|: BankFeedProvider =/.test(readFileSync(join(dir, f), "utf8")));
    expect(impls).toEqual(["fints-provider.ts"]);
    for (const f of readdirSync(dir)) {
      const src = readFileSync(join(dir, f), "utf8");
      expect(src).not.toMatch(/\bfetch\(\s*["'`]|node:(https?|net|tls|dns)|dbInternal|\.camt\w*create/);
    }
    const run = readFileSync(join(process.cwd(), "src/domain/bank-fetch/run.ts"), "utf8");
    expect(run).not.toMatch(/\.fetchCamt\(/);
    expect(run).toContain('getBankFeedProvider("FINTS")');
    expect(run).toContain("importBankDocuments");
  });
});
