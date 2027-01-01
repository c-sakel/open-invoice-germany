import { describe, expect, it } from "vitest";
import { datevTemplateRows } from "@/domain/export/datev/templates";
import { SYSTEM_KEYS } from "@/domain/accounting/chart/system-keys";
import { TAX_CODE_LIST, TAX_CODES, taxCodeByValue } from "@/domain/accounting/tax-code/codes";
import { outgoingTaxCode } from "@/domain/accounting/tax-code/outgoing";

describe("Steuerschlüssel", () => {
  it("Liste deckt alle Codes genau einmal ab", () => {
    expect(TAX_CODE_LIST.map((t) => t.code).sort()).toEqual([...TAX_CODES].sort());
  });

  it("Steuer- und Gegenkonto existieren in system-keys", () => {
    for (const t of TAX_CODE_LIST) {
      if (t.taxAccountKey) expect(SYSTEM_KEYS).toContain(t.taxAccountKey);
      if (t.counterAccountKey) expect(SYSTEM_KEYS).toContain(t.counterAccountKey);
    }
  });

  it("Kennzahlen sind je Code eindeutig; die Basis-Kennzahl teilen sich nur die OSS-Codes mit „nicht steuerbar“", () => {
    for (const c of ["OSS_LIEFERUNG", "OSS_LEISTUNG"]) expect(taxCodeByValue(c)).toMatchObject({ vatKzBase: 45, vatKzTax: null, vatKzInput: null, rateBasisPoints: 0 });
    const bases = TAX_CODE_LIST.flatMap((t) => (t.vatKzBase === null || t.code.startsWith("OSS_") ? [] : [t.vatKzBase]));
    expect(new Set(bases).size).toBe(bases.length);
    for (const t of TAX_CODE_LIST) {
      const own = [t.vatKzBase, t.vatKzTax, t.vatKzInput].filter((v): v is number => v !== null);
      expect(new Set(own).size, t.code).toBe(own.length);
    }
  });

  it("Kennzahlen laut Brief", () => {
    const kz = (c: string) => {
      const t = taxCodeByValue(c);
      return [t?.vatKzBase, t?.vatKzTax, t?.vatKzInput];
    };
    expect(kz("UST19")).toEqual([81, null, null]);
    expect(kz("UST7")).toEqual([86, null, null]);
    expect(kz("UST0_AUSFUHR")).toEqual([43, null, null]);
    expect(kz("UST0_IGL")).toEqual([41, null, null]);
    expect(kz("UST0_IG_LEISTUNG")).toEqual([21, null, null]);
    expect(kz("UST0_13B")).toEqual([60, null, null]);
    expect(kz("UST0_NICHT_STEUERBAR")).toEqual([45, null, null]);
    expect(kz("UST0_KU")).toEqual([null, null, null]);
    expect(kz("VST19")).toEqual([null, null, 66]);
    expect(kz("VST7")).toEqual([null, null, 66]);
    expect(kz("RC13B_EU")).toEqual([46, 47, 67]);
    expect(kz("RC13B_OTHER")).toEqual([84, 85, 67]);
    expect(kz("IGE19")).toEqual([89, null, 61]);
    expect(kz("IGE7")).toEqual([93, null, 61]);
    expect(kz("EUST")).toEqual([null, null, 62]);
    expect(kz("VST_NICHT_ABZ")).toEqual([null, null, null]);
    expect(kz("VST_NICHT_ABZ7")).toEqual([null, null, null]);
  });

  it("Vorsteuer nicht abziehbar 19 % und 7 %: gleiche Form, kein Vorsteuerkonto", () => {
    const n19 = taxCodeByValue("VST_NICHT_ABZ");
    const n7 = taxCodeByValue("VST_NICHT_ABZ7");
    expect(n19).toMatchObject({ side: "IN", rateBasisPoints: 1900, taxAccountKey: null, counterAccountKey: null, reverseCharge: false, directAmount: false, zm: false });
    expect(n7).toMatchObject({ side: "IN", rateBasisPoints: 700, taxAccountKey: null, counterAccountKey: null, reverseCharge: false, directAmount: false, zm: false });
  });

  it("ZM nur bei ig. Lieferung und ig. Leistung", () => {
    expect(TAX_CODE_LIST.filter((t) => t.zm).map((t) => t.code).sort()).toEqual(["UST0_IGL", "UST0_IG_LEISTUNG"]);
  });

  it("Reverse Charge = Steuerschuld des Empfängers; ig. Erwerb ist kein Reverse Charge", () => {
    expect(TAX_CODE_LIST.filter((t) => t.reverseCharge).map((t) => t.code).sort()).toEqual(
      ["RC13B_EU", "RC13B_OTHER", "UST0_13B", "UST0_IG_LEISTUNG"].sort(),
    );
    expect(taxCodeByValue("IGE19")?.reverseCharge).toBe(false);
  });

  it("Steuer und Vorsteuer gleichzeitig (Gegenkonto) nur bei § 13b und ig. Erwerb, mit eigenen Konten", () => {
    const withCounter = TAX_CODE_LIST.filter((t) => t.counterAccountKey !== null).map((t) => t.code).sort();
    expect(withCounter).toEqual(["IGE19", "IGE7", "RC13B_EU", "RC13B_OTHER"]);
    const general = ["INPUT_VAT_19", "INPUT_VAT_7", "VAT_OUT_19", "VAT_OUT_7"];
    for (const t of TAX_CODE_LIST) {
      if (t.counterAccountKey === null && t.code !== "EUST") continue;
      expect(general, t.code).not.toContain(t.taxAccountKey);
      expect(general, t.code).not.toContain(t.counterAccountKey);
    }
    expect(taxCodeByValue("RC13B_EU")).toMatchObject({ taxAccountKey: "INPUT_VAT_13B_19", counterAccountKey: "VAT_OUT_13B_19" });
    expect(taxCodeByValue("IGE7")).toMatchObject({ taxAccountKey: "INPUT_VAT_IGE_7", counterAccountKey: "VAT_OUT_IGE_7" });
  });

  it("EUST und OSS: Steuerbetrag aus dem Beleg, kein Satz", () => {
    expect(taxCodeByValue("EUST")).toMatchObject({ rateBasisPoints: 0, directAmount: true, taxAccountKey: "INPUT_VAT_EUST", counterAccountKey: null });
    expect(TAX_CODE_LIST.filter((t) => t.directAmount).map((t) => t.code).sort()).toEqual(["EUST", "OSS_LEISTUNG", "OSS_LIEFERUNG"]);
  });

  it("Seite und Satz", () => {
    expect(taxCodeByValue("UST19")).toMatchObject({ side: "OUT", rateBasisPoints: 1900 });
    expect(taxCodeByValue("VST7")).toMatchObject({ side: "IN", rateBasisPoints: 700 });
    expect(taxCodeByValue("gibt-es-nicht")).toBeNull();
  });
});

describe("outgoingTaxCode", () => {
  it("bildet alle Schlüssel der DATEV-Vorlage ab, außer REGULAR Z 0", () => {
    for (const t of datevTemplateRows("SKR03")) {
      if (t.kind !== "REVENUE") continue;
      const [scheme, cat, rate] = t.key.split("|");
      const code = outgoingTaxCode(scheme, cat, Number(rate));
      if (t.key === "REGULAR|Z|0") expect(code).toBeNull();
      else expect(code, t.key).not.toBeNull();
    }
  });

  it("Zuordnung", () => {
    expect(outgoingTaxCode("REGULAR", "S", 19)?.code).toBe("UST19");
    expect(outgoingTaxCode("REGULAR", "S", 7)?.code).toBe("UST7");
    expect(outgoingTaxCode("AUSFUHR", "G", 0)?.code).toBe("UST0_AUSFUHR");
    expect(outgoingTaxCode("IG_LIEFERUNG", "K", 0)?.code).toBe("UST0_IGL");
    expect(outgoingTaxCode("IG_LEISTUNG", "AE", 0)?.code).toBe("UST0_IG_LEISTUNG");
    expect(outgoingTaxCode("REVERSE_CHARGE", "AE", 0)?.code).toBe("UST0_13B");
    expect(outgoingTaxCode("NICHT_STEUERBAR", "O", 0)?.code).toBe("UST0_NICHT_STEUERBAR");
    expect(outgoingTaxCode("KLEINUNTERNEHMER", "E", 0)?.code).toBe("UST0_KU");
  });

  it("nicht automatisch buchbar: Differenzbesteuerung, REGULAR Z 0, unbekannte Sätze", () => {
    expect(outgoingTaxCode("DIFFERENZ", "S", 19)).toBeNull();
    expect(outgoingTaxCode("DIFFERENZ", "S", 0)).toBeNull();
    expect(outgoingTaxCode("REGULAR", "Z", 0)).toBeNull();
    expect(outgoingTaxCode("REGULAR", "S", 5)).toBeNull();
    // Ohne Steuer im Schema REGULAR entscheidet der Schlüssel des zugeordneten Kontos, aber nur ein passender.
    expect(outgoingTaxCode("REGULAR", "G", 0)).toBeNull();
    expect(outgoingTaxCode("REGULAR", "G", 0, "UST0_NICHT_STEUERBAR")?.code).toBe("UST0_NICHT_STEUERBAR");
    expect(outgoingTaxCode("REGULAR", "G", 0, "UST0_IG_LEISTUNG")).toBeNull();
    expect(outgoingTaxCode("REGULAR", "S", 0, "UST0_NICHT_STEUERBAR")).toBeNull();
    expect(outgoingTaxCode("REGULAR", "G", 19, "UST0_AUSFUHR")).toBeNull();
    expect(outgoingTaxCode("REGULAR", "S", 0)).toBeNull();
    expect(outgoingTaxCode("AUSFUHR", "G", 19)).toBeNull();
    expect(outgoingTaxCode("UNBEKANNT", "S", 19)).toBeNull();
  });
});
