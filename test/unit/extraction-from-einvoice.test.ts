import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { parseIncomingXml } from "@/domain/incoming/parse";
import { suggestionFromEInvoice } from "@/domain/incoming/extract/from-einvoice";
import { checkSuggestion } from "@/domain/incoming/extract/plausibility";
import { extractionSuggestionSchema } from "@/schemas/extraction";

const fx = (n: string) => fs.readFileSync(path.resolve(__dirname, "../fixtures/incoming", n), "utf8");

describe("suggestionFromEInvoice", () => {
  it("uebernimmt Kopf, Summen, Steuer je Satz und IBAN aus der Datei", () => {
    const parsed = parseIncomingXml(fx("gen-doc-discount-two-rates-cii.xml"));
    const s = suggestionFromEInvoice(parsed);
    expect(extractionSuggestionSchema.safeParse(s).success).toBe(true);
    expect(s.number).toBe(parsed.number);
    expect(s.grossCents).toBe(parsed.totals.grossCents);
    expect(s.netCents).toBe(parsed.totals.netCents);
    expect(s.taxes.length).toBe(parsed.taxes.length);
    expect(s.taxes.length).toBeGreaterThanOrEqual(2);
    expect(s.taxes.map((t) => t.rateBasisPoints).sort((a, b) => a - b)).toEqual([700, 1900]);
    expect(s.supplierName).toBe(parsed.seller.name);
    expect(s.docType).toBe("INVOICE");
    const iban = parsed.payment.means.find((m) => m.iban)?.iban;
    expect(s.iban).toBe(iban ? iban.replace(/\s+/g, "").toUpperCase() : null);
  });

  it("Gutschrift ergibt CREDIT_NOTE und besteht die Plausibilitaet", () => {
    const parsed = parseIncomingXml(fx("ubl-creditnote.xml"));
    const s = suggestionFromEInvoice(parsed);
    expect(s.docType).toBe("CREDIT_NOTE");
    const r = checkSuggestion(s, { receivedAt: new Date("2030-01-01T00:00:00Z"), ownIbans: [], ownVatIds: [] });
    expect(r.suggestion.grossCents).toBe(s.grossCents);
  });
});
