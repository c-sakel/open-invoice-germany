import { describe, expect, it } from "vitest";
import { incomingManualSchema } from "@/schemas/incoming";

const base = { supplierName: "Kiosk", issueDate: "2026-05-01", grossCents: 100 };

describe("IBAN der Erfassung von Hand", () => {
  it("gruppierte IBAN mit Leerzeichen (ueber 34 Zeichen roh) wird normalisiert angenommen", () => {
    const raw = "MT84 MALT 0110 0001 2345 MTLC AST0 01S"; // 38 Zeichen roh, 31 normalisiert
    expect(raw.length).toBeGreaterThan(34);
    expect(incomingManualSchema.parse({ ...base, iban: raw }).iban).toBe("MT84MALT011000012345MTLCAST001S");
  });
  it("zu lange oder ungueltige IBAN wird abgelehnt", () => {
    expect(incomingManualSchema.safeParse({ ...base, iban: "DE89370400440532013000".repeat(2) }).success).toBe(false);
    expect(incomingManualSchema.safeParse({ ...base, iban: "x".repeat(200) }).success).toBe(false);
    expect(incomingManualSchema.safeParse({ ...base, iban: "DE00 0000 0000 0000 0000 00" }).success).toBe(false);
  });
});
