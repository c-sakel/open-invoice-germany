import { describe, expect, it } from "vitest";
import { FORMULA_START as csvFormulaStart } from "@/domain/export/csv-writer";
import { startsWithFormula as datevStartsWithFormula } from "@/domain/export/datev/format";
import { FORMULA_START, startsWithFormula } from "@/lib/formula-guard";

describe("Formelschutz (neutrales Modul)", () => {
  it("CSV-Schreiber und DATEV-Format nutzen dieselbe Regel", () => {
    expect(csvFormulaStart).toBe(FORMULA_START);
    expect(datevStartsWithFormula).toBe(startsWithFormula);
  });

  it("erkennt Formelzeichen auch nach Abbildung und Leerraum, sonst nicht", () => {
    for (const s of ["=1", " +1", "\u00ad=1", "\u2212 1", "\t-1", "@x"]) expect(startsWithFormula(s), JSON.stringify(s)).toBe(true);
    // Vollbreite-Gleichheitszeichen wird bei der CP1252-Abbildung zu "?" und ist danach kein Formelstart mehr.
    for (const s of ["Muster GmbH", "1=1", "", "'=1", "\uff1d1"]) expect(startsWithFormula(s), JSON.stringify(s)).toBe(false);
  });
});
