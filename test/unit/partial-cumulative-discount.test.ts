import { describe, it, expect } from "vitest";
import { cumulativeShare } from "@/lib/pricing/allocate";

describe("cumulativeShare", () => {
  it("3 x 1/3 summiert exakt auf den Quellrabatt (krummer Betrag)", () => {
    const total = 1000; // 10,00 EUR
    const qty = 3000;
    let billed = 0;
    let sum = 0;
    for (let i = 0; i < 3; i++) {
      sum += cumulativeShare(total, qty, billed, 1000);
      billed += 1000;
    }
    expect(sum).toBe(total);
  });

  it("zeigt den Drift der Einzelrundung als Gegenprobe", () => {
    const naive = 3 * Math.round((1001 * 1000) / 3000);
    expect(naive).not.toBe(1001);
    let billed = 0;
    let sum = 0;
    for (let i = 0; i < 3; i++) {
      sum += cumulativeShare(1001, 3000, billed, 1000);
      billed += 1000;
    }
    expect(sum).toBe(1001);
  });

  it("ungleiche Teile und Null-Rabatt", () => {
    const a = cumulativeShare(777, 7000, 0, 2500);
    const b = cumulativeShare(777, 7000, 2500, 4500);
    const c = cumulativeShare(777, 7000, 7000 - 0, 0);
    expect(a + b + c).toBe(Math.round((777 * 7000) / 7000));
    expect(cumulativeShare(0, 7000, 0, 1000)).toBe(0);
  });
});
