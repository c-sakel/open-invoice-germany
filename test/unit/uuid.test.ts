import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { newUuid } from "@/lib/uuid";

describe("newUuid", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("nutzt randomUUID, wenn vorhanden", () => {
    expect(z.uuid().safeParse(newUuid()).success).toBe(true);
  });

  it("baut ohne randomUUID eine gueltige v4-UUID aus getRandomValues", () => {
    const real = globalThis.crypto;
    vi.stubGlobal("crypto", { getRandomValues: (a: Uint8Array) => real.getRandomValues(a) });
    const ids = new Set<string>();
    for (let i = 0; i < 50; i++) {
      const id = newUuid();
      expect(z.uuid().safeParse(id).success).toBe(true);
      expect(id[14]).toBe("4");
      expect("89ab").toContain(id[19]);
      ids.add(id);
    }
    expect(ids.size).toBe(50);
  });
});
