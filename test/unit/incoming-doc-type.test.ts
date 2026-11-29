import { describe, expect, it } from "vitest";
import { DOC_TYPES, docTypeFromTypeCode, docTypeLabel } from "@/domain/incoming/doc-type";

describe("Belegtyp", () => {
  it("leitet den Typ aus dem Dokumenttyp-Code ab", () => {
    expect(docTypeFromTypeCode("380")).toBe("INVOICE");
    expect(docTypeFromTypeCode("381")).toBe("CREDIT_NOTE");
    expect(docTypeFromTypeCode(null)).toBe("INVOICE");
  });

  it("hat Bezeichnungen fuer alle fuenf Typen", () => {
    expect(DOC_TYPES).toEqual(["INVOICE", "RECEIPT", "CREDIT_NOTE", "OWN_RECEIPT", "OTHER"]);
    expect(DOC_TYPES.map(docTypeLabel)).toEqual(["Rechnung", "Quittung/Kassenbon", "Gutschrift", "Eigenbeleg", "Sonstiger Beleg"]);
  });
});
